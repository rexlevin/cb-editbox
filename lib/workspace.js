/**
 * cb-editbox/lib/workspace.js — 工作区索引管理器（多根）
 *
 * 职责：
 *   - 打开 / 追加 / 移除一个或多个本地目录作为工作区根；
 *   - 逐根异步建立文件索引（相对所属根的路径、文件名、小写扩展名），不读取文件内容；
 *   - 多根共享总量预算，逐根截断并给出截断提示；
 *   - 扫描完成后通过 onIndexUpdated 广播快照，通过 onChanged 广播元信息变化。
 *
 * 说明：
 *   - 路径统一以 / 分隔存储，展示与读取时由 Node path API 处理；
 *   - 单窗口应用只持有一个实例，因此管理器只维护一份活动工作区状态；
 *   - 根集合变化（addRoot / removeRoot）不改变工作区 id，保证渲染进程的编辑上下文 key 稳定。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_FILES = 20000;
const MAX_DIRS = 5000;
const MAX_DEPTH = 20;
const MAX_DURATION_MS = 5000;
const SCAN_YIELD_EVERY = 500;

const IGNORED_DIRS = new Set([
    '.git', '.svn', '.hg', 'node_modules', 'bower_components',
    'dist', 'build', 'out', 'target', 'coverage',
    '.cache', '.next', '.nuxt', '.parcel-cache',
    '__pycache__', '.venv', 'venv', '.tox',
    'vendor', 'pods', 'deriveddata'
].map((name) => name.toLowerCase()));

const BINARY_EXTENSIONS = new Set([
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico',
    '.zip', '.gz', '.bz2', '.xz', '.7z', '.rar', '.tar',
    '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
    '.exe', '.dll', '.so', '.dylib', '.bin', '.class', '.jar', '.war',
    '.mp3', '.mp4', '.wav', '.flac', '.avi', '.mkv', '.mov', '.webm',
    '.ttf', '.otf', '.woff', '.woff2',
    '.db', '.sqlite', '.sqlite3'
]);

function toPosix(value) {
    return String(value).replace(/\\/g, '/');
}

function normalizeRoot(root) {
    return toPosix(path.resolve(String(root)));
}

function relOf(root, full) {
    return toPosix(path.relative(root, full));
}

// full 是否等于 root 或位于 root 之内
function isSameOrInside(root, full) {
    if (root === full) return true;
    const rel = path.relative(root, full);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function validateRoot(root) {
    if (typeof root !== 'string' || !root.trim()) return { ok: false, error: 'INVALID_ROOT', root: null };
    const normalized = normalizeRoot(root);
    let stat = null;
    try {
        stat = fs.statSync(normalized);
    } catch (err) {
        return { ok: false, error: 'NOT_FOUND', root: normalized };
    }
    if (!stat.isDirectory()) return { ok: false, error: 'NOT_DIRECTORY', root: normalized };
    try {
        fs.accessSync(normalized, fs.constants.R_OK);
    } catch (err) {
        return { ok: false, error: 'NOT_READABLE', root: normalized };
    }
    return { ok: true, root: normalized };
}

function createWorkspaceManager({ onChanged, onIndexUpdated } = {}) {
    let meta = null;              // { id, name, roots: [{root,name}], projectId, openedAt }
    let rootStates = [];          // RootState[]，与 meta.roots 同序
    const rootFiles = new Map();  // root -> FileEntry[]
    const rootGens = new Map();   // root -> 该根当前扫描代数
    let files = [];               // 全部根的合并索引（path 唯一，归属最深根）
    let revision = 0;
    let scanning = false;
    let truncated = false;
    let error = null;
    let projectName = null;       // 关联项目名：多根工作区的显示名来源

    function cloneMeta() {
        if (!meta) return null;
        return {
            id: meta.id,
            name: meta.name,
            roots: meta.roots.map((item) => ({ root: item.root, name: item.name })),
            projectId: meta.projectId,
            openedAt: meta.openedAt
        };
    }

    function lightIndex() {
        return {
            revision,
            scanning,
            truncated,
            fileCount: files.length,
            dirCount: rootStates.reduce((sum, item) => sum + item.dirCount, 0),
            error,
            roots: rootStates.map((item) => ({ ...item }))
        };
    }

    function fullIndex() {
        return { ...lightIndex(), files: files.slice() };
    }

    function emitChanged() {
        try {
            if (onChanged) onChanged(cloneMeta());
        } catch (err) { /* 广播失败不影响主流程 */ }
    }

    function emitIndex() {
        try {
            if (onIndexUpdated) onIndexUpdated(fullIndex());
        } catch (err) { /* 广播失败不影响主流程 */ }
    }

    // 显示名：单根 = 目录名；多根 = 关联项目名，无关联时为 null（由渲染层显示「未命名工作区」）
    function refreshName() {
        if (!meta) return;
        if (meta.roots.length === 1) {
            meta.name = meta.roots[0].name;
            return;
        }
        meta.name = projectName || null;
    }

    // 包含该路径的最深根；不在任何根内返回 null
    function deepestRootFor(fullPath) {
        let best = null;
        if (!meta) return null;
        for (const item of meta.roots) {
            if (!isSameOrInside(item.root, fullPath)) continue;
            if (!best || item.root.length > best.length) best = item.root;
        }
        return best;
    }

    function rebuildMergedFiles() {
        const byPath = new Map();
        for (const item of meta ? meta.roots : []) {
            const list = rootFiles.get(item.root) || [];
            for (const entry of list) {
                const current = byPath.get(entry.path);
                if (!current || entry.root.length > current.root.length) byPath.set(entry.path, entry);
            }
        }
        files = Array.from(byPath.values());
    }

    function recomputeTotals() {
        scanning = rootStates.some((item) => item.scanning);
        truncated = rootStates.some((item) => item.truncated);
        const readable = rootStates.filter((item) => !item.error);
        error = rootStates.length > 0 && readable.length === 0 ? 'ROOT_UNREADABLE' : null;
    }

    function afterRootScan() {
        rebuildMergedFiles();
        recomputeTotals();
        revision += 1;
        emitIndex();
    }

    async function scanRoot(rootPath, generation) {
        const state = rootStates.find((item) => item.root === rootPath);
        if (!state) return;
        const startedAt = Date.now();
        const nextFiles = [];
        let nextDirs = 0;
        let nextTruncated = false;
        const queue = [{ dir: rootPath, depth: 0 }];
        let processed = 0;
        let failure = null;

        outer:
        while (queue.length > 0) {
            if (rootGens.get(rootPath) !== generation) return;
            if (Date.now() - startedAt > MAX_DURATION_MS) {
                nextTruncated = true;
                break;
            }
            const current = queue.shift();
            let entries = [];
            try {
                entries = await fs.promises.readdir(current.dir, { withFileTypes: true });
            } catch (err) {
                if (current.depth === 0) {
                    failure = 'ROOT_UNREADABLE';
                    break;
                }
                continue;
            }
            entries.sort((a, b) => a.name.localeCompare(b.name));
            for (const entry of entries) {
                if (rootGens.get(rootPath) !== generation) return;
                processed += 1;
                if (processed % SCAN_YIELD_EVERY === 0) {
                    await new Promise((resolve) => setImmediate(resolve));
                    if (rootGens.get(rootPath) !== generation) return;
                }
                if (entry.isSymbolicLink()) continue;
                const full = path.join(current.dir, entry.name);
                if (entry.isDirectory()) {
                    if (IGNORED_DIRS.has(entry.name.toLowerCase())) continue;
                    if (current.depth + 1 > MAX_DEPTH) continue;
                    nextDirs += 1;
                    if (nextDirs >= MAX_DIRS) {
                        nextTruncated = true;
                        break outer;
                    }
                    queue.push({ dir: full, depth: current.depth + 1 });
                    continue;
                }
                if (!entry.isFile()) continue;
                const ext = path.extname(entry.name).toLowerCase();
                if (BINARY_EXTENSIONS.has(ext)) continue;
                nextFiles.push({
                    path: toPosix(full),
                    root: rootPath,
                    rel: relOf(rootPath, full),
                    name: entry.name,
                    ext
                });
                if (nextFiles.length >= MAX_FILES) {
                    nextTruncated = true;
                    break outer;
                }
            }
        }

        if (rootGens.get(rootPath) !== generation) return;
        if (failure) {
            rootFiles.delete(rootPath);
            state.scanning = false;
            state.error = failure;
            state.truncated = false;
            state.fileCount = 0;
            state.dirCount = 0;
        } else {
            rootFiles.set(rootPath, nextFiles);
            state.scanning = false;
            state.error = null;
            state.truncated = nextTruncated;
            state.fileCount = nextFiles.length;
            state.dirCount = nextDirs;
        }
        afterRootScan();
    }

    async function startRootScan(rootPath) {
        const gen = (rootGens.get(rootPath) || 0) + 1;
        rootGens.set(rootPath, gen);
        const state = rootStates.find((item) => item.root === rootPath);
        if (!state) return;
        state.scanning = true;
        state.error = null;
        recomputeTotals();
        revision += 1;
        emitIndex();
        await scanRoot(rootPath, gen);
    }

    // 逐根顺序扫描：不传 root 时扫全部根，单根失败不影响其他根
    async function startScan(rootPath) {
        if (!meta) return;
        const targets = rootPath
            ? meta.roots.filter((item) => item.root === rootPath)
            : meta.roots.slice();
        for (const item of targets) {
            if (!meta) return;
            if (rootPath && !meta.roots.some((entry) => entry.root === item.root)) continue;
            await startRootScan(item.root);
        }
    }

    function openRoots(roots, options = {}) {
        const input = Array.isArray(roots) ? roots : [];
        const normalized = [];
        const rootErrors = [];
        for (const value of input) {
            const check = validateRoot(value);
            if (!check.root) continue;
            if (normalized.includes(check.root)) continue;
            normalized.push(check.root);
            if (!check.ok) rootErrors.push({ root: check.root, error: check.error });
        }
        if (normalized.length === 0) return { ok: false, error: 'INVALID_ROOT' };
        const valid = normalized.filter((root) => !rootErrors.some((item) => item.root === root));
        if (valid.length === 0) {
            return { ok: false, error: rootErrors[0].error, root: rootErrors[0].root };
        }

        rootGens.clear();
        rootFiles.clear();
        const id = typeof options.id === 'string' && options.id
            ? options.id
            : (normalized.length === 1 ? normalized[0] : crypto.randomUUID());
        projectName = typeof options.name === 'string' && options.name ? options.name : null;
        meta = {
            id,
            name: null,
            roots: normalized.map((root) => ({ root, name: path.basename(root) })),
            projectId: typeof options.projectId === 'string' && options.projectId ? options.projectId : null,
            openedAt: Date.now()
        };
        refreshName();
        rootStates = normalized.map((root) => {
            const failure = rootErrors.find((item) => item.root === root);
            return {
                root,
                name: path.basename(root),
                scanning: !failure,
                truncated: false,
                fileCount: 0,
                dirCount: 0,
                error: failure ? failure.error : null
            };
        });
        recomputeTotals();
        revision += 1;
        emitChanged();
        emitIndex();
        startScan();
        return {
            ok: true,
            meta: cloneMeta(),
            missingRoots: rootErrors.map((item) => item.root)
        };
    }

    function addRoot(root) {
        if (!meta) return openRoots([root], {});
        const check = validateRoot(root);
        if (!check.ok) return { ok: false, error: check.error, root: check.root };
        if (meta.roots.some((item) => item.root === check.root)) {
            return { ok: false, error: 'DUPLICATE_ROOT', root: check.root };
        }
        const nested = meta.roots.some((item) => (
            isSameOrInside(item.root, check.root) || isSameOrInside(check.root, item.root)
        ));
        meta.roots.push({ root: check.root, name: path.basename(check.root) });
        rootStates.push({
            root: check.root,
            name: path.basename(check.root),
            scanning: true,
            truncated: false,
            fileCount: 0,
            dirCount: 0,
            error: null
        });
        refreshName();
        recomputeTotals();
        revision += 1;
        emitChanged();
        emitIndex();
        startScan(check.root); // 只扫新根，其余根索引与进行中的扫描不受影响
        return { ok: true, meta: cloneMeta(), nested };
    }

    function removeRoot(root) {
        if (!meta) return { ok: false, error: 'NO_WORKSPACE' };
        const normalized = normalizeRoot(root);
        const index = meta.roots.findIndex((item) => item.root === normalized);
        if (index < 0) return { ok: false, error: 'NOT_IN_WORKSPACE', root: normalized };
        const removed = meta.roots[index];
        // 包含被移除根的祖先根：需要重扫，把原先归到最深根的文件收回来
        const ancestors = meta.roots
            .filter((item) => item !== removed && isSameOrInside(item.root, removed.root))
            .map((item) => item.root);

        meta.roots.splice(index, 1);
        rootStates = rootStates.filter((item) => item.root !== normalized);
        rootFiles.delete(normalized);
        rootGens.delete(normalized);

        if (meta.roots.length === 0) return close();

        refreshName();
        rebuildMergedFiles();
        recomputeTotals();
        revision += 1;
        emitChanged();
        emitIndex();
        for (const ancestor of ancestors) startScan(ancestor);
        return { ok: true, meta: cloneMeta() };
    }

    function close() {
        rootGens.clear();
        meta = null;
        projectName = null;
        rootStates = [];
        rootFiles.clear();
        files = [];
        scanning = false;
        truncated = false;
        error = null;
        revision += 1;
        emitChanged();
        emitIndex();
        return { ok: true };
    }

    function setProject({ projectId, name } = {}) {
        if (!meta) return { ok: false, error: 'NO_WORKSPACE' };
        meta.projectId = projectId || null;
        projectName = name || null;
        refreshName();
        emitChanged();
        return { ok: true, meta: cloneMeta() };
    }

    function refresh(root) {
        if (!meta) return { ok: false, error: 'NO_WORKSPACE' };
        const target = typeof root === 'string' && root ? normalizeRoot(root) : null;
        if (target && !meta.roots.some((item) => item.root === target)) {
            return { ok: false, error: 'NOT_IN_WORKSPACE', root: target };
        }
        startScan(target);
        return { ok: true };
    }

    function upsert(filePath) {
        if (!meta || typeof filePath !== 'string') return false;
        const normalized = toPosix(path.resolve(filePath));
        const root = deepestRootFor(normalized);
        if (!root) return false;
        if (files.some((item) => item.path === normalized)) return false;
        const ext = path.extname(normalized).toLowerCase();
        if (BINARY_EXTENSIONS.has(ext)) return false;
        const rel = relOf(root, normalized);
        const parts = rel.split('/').slice(0, -1);
        if (parts.some((seg) => IGNORED_DIRS.has(seg.toLowerCase()))) return false;
        const list = rootFiles.get(root) || [];
        list.push({ path: normalized, root, rel, name: path.basename(normalized), ext });
        rootFiles.set(root, list);
        const state = rootStates.find((item) => item.root === root);
        if (state) state.fileCount = list.length;
        rebuildMergedFiles();
        recomputeTotals();
        revision += 1;
        emitIndex();
        return true;
    }

    function getState() {
        return { meta: cloneMeta(), index: lightIndex() };
    }

    function getIndex() {
        return fullIndex();
    }

    function getMeta() {
        return cloneMeta();
    }

    return {
        openRoots,
        addRoot,
        removeRoot,
        setProject,
        close,
        refresh,
        upsert,
        getState,
        getIndex,
        getMeta
    };
}

module.exports = {
    createWorkspaceManager,
    MAX_FILES,
    MAX_DIRS,
    MAX_DEPTH,
    MAX_DURATION_MS,
    SCAN_YIELD_EVERY,
    IGNORED_DIRS,
    BINARY_EXTENSIONS
};
