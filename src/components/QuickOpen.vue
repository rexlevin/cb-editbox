<template>
    <div v-if="visible" class="qp-mask" @mousedown.self="close">
        <div class="qp-panel qo-panel">
            <div class="qp-search">
                <span class="qo-badge">{{ modeBadge }}</span>
                <el-icon><Search /></el-icon>
                <input
                    ref="inputRef"
                    v-model="query"
                    class="qp-input"
                    role="combobox"
                    aria-controls="qo-list"
                    :aria-expanded="true"
                    :aria-activedescendant="activeDescendant"
                    :placeholder="placeholder"
                    spellcheck="false"
                    autocomplete="off"
                    @keydown="onKeydown"
                    @compositionstart="composing = true"
                    @compositionend="composing = false"
                />
                <span class="qo-esc">Esc</span>
            </div>
            <ul v-if="rows.length > 0" id="qo-list" ref="listRef" class="qp-list" role="listbox">
                <template v-for="(row, idx) in rows" :key="row.key">
                    <li v-if="row.type === 'group'" class="qo-group">{{ row.label }}</li>
                    <li
                        v-else
                        :id="'qo-opt-' + idx"
                        class="qp-item qo-item"
                        :class="{ active: idx === activeIndex }"
                        role="option"
                        :aria-selected="idx === activeIndex"
                        @mouseenter="activeIndex = idx"
                        @mousedown.prevent="chooseRow(idx)"
                    >
                        <div class="qo-line1">
                            <span class="qo-name">{{ row.item.name }}</span>
                            <span v-if="row.item.dirty" class="qo-tag">{{ $t('quickOpen.badgeDirty') }}</span>
                            <span v-if="row.item.current" class="qo-current">{{ $t('quickOpen.badgeCurrent') }}</span>
                        </div>
                        <span class="qo-path" :title="row.item.detail">{{ row.item.detail }}</span>
                    </li>
                </template>
            </ul>
            <div v-else class="qp-empty">{{ emptyText }}</div>
            <div v-if="note" class="qo-note">{{ note }}</div>
            <footer class="qp-foot">{{ footerHint }}</footer>
        </div>
    </div>
</template>

<script setup>
/**
 * 快速打开（Ctrl+P）：文件模式 + 行号模式（`:行号` / `:行号:列号`）
 *
 * - 文件模式：有工作区时取工作区索引快照（不访问磁盘），无工作区时用
 *   标签页 + 最近文件 + 当前文件所在目录（listDir，只列一层）。
 * - 行号模式：输入以 `:` 开头，解析结果交给 EditorView 调用 CodeEditor.jumpToLine。
 * - 命令模式（`>`）与符号模式（`@`）本版本未实现，输入按普通文件查询处理。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Search } from '@element-plus/icons-vue';
import { useEditorStore } from '@/stores/editor';
import { useWorkspaceStore } from '@/stores/workspace';

const props = defineProps({
    visible: { type: Boolean, default: false },
    // 预留：file=文件模式；line=行号模式（当前由输入前缀决定，菜单只打开文件模式）
    mode: { type: String, default: 'file' },
    // 读取当前编辑器的行列信息（由 EditorView 注入，避免组件直接依赖 CodeEditor）
    getDocMeta: { type: Function, default: null }
});
const emit = defineEmits(['close', 'jump']);

const { t } = useI18n();
const store = useEditorStore();
const workspace = useWorkspaceStore();

// 单次最多渲染/可选的候选数：工作区索引上限 2 万，空查询全量渲染会卡顿
const MAX_RESULTS = 300;

const query = ref('');
const activeIndex = ref(0);
const composing = ref(false);
const inputRef = ref(null);
const listRef = ref(null);
const docMeta = ref(null);

// 候选快照：打开面板时一次性构建，输入过程中只做内存过滤
const openedEntries = shallowRef([]);
const workspaceEntries = shallowRef([]);
const recentEntries = shallowRef([]);
const dirEntries = shallowRef([]);
const dirTruncated = ref(false);

function slash(value) {
    return String(value || '').replace(/\\/g, '/');
}

function baseName(value) {
    const text = slash(value);
    const index = text.lastIndexOf('/');
    return index >= 0 ? text.slice(index + 1) : text;
}

function dirName(value) {
    const text = slash(value);
    const index = text.lastIndexOf('/');
    return index > 0 ? text.slice(0, index) : text;
}

function samePath(a, b) {
    return slash(a) === slash(b);
}

function makeEntry(origin, filePath, extra) {
    const key = slash(filePath);
    return Object.assign({
        key: origin + ':' + key,
        path: filePath,
        name: baseName(filePath),
        nameLower: baseName(filePath).toLowerCase(),
        pathLower: key.toLowerCase(),
        detail: filePath,
        origin,
        dirty: false,
        current: false
    }, extra || {});
}

async function readRecent() {
    try {
        const list = await window.editbox.recentGet();
        return Array.isArray(list) ? list : [];
    } catch (error) {
        return [];
    }
}

// 有工作区时：已打开（当前上下文）→ 工作区文件 → 工作区外最近文件
// 无工作区时：已打开 → 最近文件 → 当前文件所在目录
async function loadSources() {
    const used = new Set();
    const roots = workspace.meta ? (workspace.meta.roots || []) : [];
    const multiRoot = roots.length > 1;
    const rootNames = new Map(roots.map((item) => [slash(item.root), item.name]));

    function displayPath(filePath) {
        const target = slash(filePath);
        let matched = null;
        for (const item of roots) {
            const root = slash(item.root);
            if (target === root || target.startsWith(root.endsWith('/') ? root : root + '/')) {
                if (!matched || root.length > slash(matched.root).length) matched = { root, name: item.name };
            }
        }
        if (!matched) return filePath;
        const rel = target.slice(matched.root.length + 1);
        return multiRoot ? `${matched.name || ''}/${rel}` : rel;
    }

    const tabs = store.tabs.filter((tab) => tab.path);
    openedEntries.value = tabs.map((tab) => {
        const key = slash(tab.path);
        used.add(key);
        return makeEntry('opened', tab.path, {
            detail: displayPath(tab.path),
            dirty: Boolean(tab.dirty),
            current: tab.id === store.activeId
        });
    });

    if (workspace.meta) {
        const files = [];
        for (const file of workspace.files) {
            const key = slash(file.path);
            if (used.has(key)) continue;
            used.add(key);
            const rootName = rootNames.get(slash(file.root)) || '';
            files.push(makeEntry('workspace', file.path, {
                detail: multiRoot ? `${rootName}/${file.rel}` : file.rel
            }));
        }
        workspaceEntries.value = files;
        dirEntries.value = [];
        dirTruncated.value = false;

        const recents = await readRecent();
        const inRoot = (key) => roots.some((item) => {
            const root = slash(item.root);
            return key === root || key.startsWith(root.endsWith('/') ? root : root + '/');
        });
        recentEntries.value = recents
            .filter((filePath) => {
                const key = slash(filePath);
                if (used.has(key)) return false;
                if (files.length > 0 && inRoot(key)) return false;
                used.add(key);
                return true;
            })
            .map((filePath) => makeEntry('recent', filePath));
        return;
    }

    workspaceEntries.value = [];
    const recents = await readRecent();
    recentEntries.value = recents
        .filter((filePath) => {
            const key = slash(filePath);
            if (used.has(key)) return false;
            used.add(key);
            return true;
        })
        .map((filePath) => makeEntry('recent', filePath));

    const activeTab = store.activeTab;
    const dir = activeTab && activeTab.path ? dirName(activeTab.path) : '';
    const result = dir
        ? await window.editbox.listDir(dir).catch(() => ({ ok: false, entries: [], truncated: false }))
        : { ok: false, entries: [], truncated: false };
    dirTruncated.value = Boolean(result && result.truncated);
    const entries = result && result.ok && Array.isArray(result.entries) ? result.entries : [];
    dirEntries.value = entries
        .filter((entry) => {
            const key = slash(entry.path);
            if (used.has(key)) return false;
            used.add(key);
            return true;
        })
        .map((entry) => makeEntry('dir', entry.path, { detail: entry.path }));
}

// ---------------------------------------------------------------------------
// 模式解析
// ---------------------------------------------------------------------------
const isLineMode = computed(() => query.value.startsWith(':'));
const lineQuery = computed(() => query.value.slice(1).trim());

const parsedLine = computed(() => {
    const matched = /^(\d+)(?::(\d+))?$/.exec(lineQuery.value);
    if (!matched) return null;
    const line = Number(matched[1]);
    if (!Number.isInteger(line) || line < 1) return null;
    const col = matched[2] === undefined ? 1 : Math.max(1, Number(matched[2]) || 0);
    return { line, col };
});

const modeBadge = computed(() => (isLineMode.value ? ':' : t('quickOpen.modeFile')));
const placeholder = computed(() => (
    isLineMode.value ? t('quickOpen.placeholderLine') : t('quickOpen.placeholderFile')
));
const footerHint = computed(() => (
    isLineMode.value ? t('quickOpen.hintJump') : t('quickOpen.hintFile')
));

// ---------------------------------------------------------------------------
// 文件模式：过滤、排序、分组
// ---------------------------------------------------------------------------
const tokens = computed(() => query.value.trim().toLowerCase().split(/\s+/).filter(Boolean));

function subsequenceScore(text, token) {
    let from = 0;
    let score = 0;
    let streak = 0;
    for (const ch of token) {
        const index = text.indexOf(ch, from);
        if (index === -1) return null;
        if (index === from) {
            streak += 1;
            score += 10 + streak * 5;
        } else {
            streak = 0;
            score += Math.max(1, 6 - (index - from));
        }
        from = index + 1;
    }
    return Math.min(40, score);
}

function scoreEntry(entry, token) {
    if (entry.nameLower.startsWith(token)) return 100;
    if (entry.nameLower.includes(token)) return 75;
    if (entry.pathLower.includes(token)) return 55;
    return subsequenceScore(entry.nameLower, token);
}

function filterEntries(entries) {
    if (tokens.value.length === 0) return { items: entries, matched: entries.length };
    const matched = [];
    for (const entry of entries) {
        let total = 0;
        let hit = true;
        for (const token of tokens.value) {
            const score = scoreEntry(entry, token);
            if (score === null) {
                hit = false;
                break;
            }
            total += score;
        }
        if (hit) matched.push({ entry, score: total });
    }
    matched.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));
    return { items: matched.map((item) => item.entry), matched: matched.length };
}

const groups = computed(() => {
    if (isLineMode.value) return [];
    const source = [
        { key: 'opened', label: t('quickOpen.groupOpened'), entries: openedEntries.value },
        { key: 'workspace', label: t('quickOpen.groupWorkspace'), entries: workspaceEntries.value },
        { key: 'recent', label: t('quickOpen.groupRecent'), entries: recentEntries.value },
        { key: 'dir', label: t('quickOpen.groupDir'), entries: dirEntries.value }
    ];
    const result = [];
    for (const item of source) {
        if (item.entries.length === 0) continue;
        const filtered = filterEntries(item.entries);
        if (filtered.items.length > 0) {
            result.push({ key: item.key, label: item.label, items: filtered.items, matched: filtered.matched });
        }
    }
    return result;
});

const totalMatched = computed(() => groups.value.reduce((sum, group) => sum + group.matched, 0));

// 模板与键盘导航共用的扁平行：分组标题不可选中
const rows = computed(() => {
    if (isLineMode.value) return [];
    const out = [];
    let budget = MAX_RESULTS;
    for (const group of groups.value) {
        if (budget <= 0) break;
        const take = group.items.slice(0, budget);
        if (take.length === 0) continue;
        out.push({ type: 'group', key: 'group:' + group.key, label: group.label });
        for (const entry of take) out.push({ type: 'item', key: entry.key, item: entry });
        budget -= take.length;
    }
    return out;
});

const shownCount = computed(() => rows.value.reduce((sum, row) => sum + (row.type === 'item' ? 1 : 0), 0));

const note = computed(() => {
    if (isLineMode.value) return '';
    if (totalMatched.value > shownCount.value) {
        return t('quickOpen.truncated', { count: shownCount.value });
    }
    if (workspace.meta && workspace.index.scanning) return t('quickOpen.scanning');
    if (workspace.meta && workspace.index.truncated) return t('quickOpen.indexTruncated');
    if (dirTruncated.value) return t('quickOpen.dirTruncated', { count: MAX_RESULTS });
    return '';
});

const emptyText = computed(() => {
    if (isLineMode.value) {
        if (!store.activeId) return t('quickOpen.needTab');
        if (!lineQuery.value) {
            const meta = docMeta.value;
            return meta
                ? t('quickOpen.lineHint', { line: meta.line, lines: meta.lines })
                : t('quickOpen.needTab');
        }
        if (!parsedLine.value) return t('quickOpen.lineInvalid');
        return t('quickOpen.lineTarget', { line: parsedLine.value.line, col: parsedLine.value.col });
    }
    const hasSource = openedEntries.value.length + workspaceEntries.value.length
        + recentEntries.value.length + dirEntries.value.length > 0;
    return hasSource ? t('quickOpen.noMatch') : t('quickOpen.emptyHint');
});

const activeDescendant = computed(() => {
    const row = rows.value[activeIndex.value];
    return row && row.type === 'item' ? 'qo-opt-' + activeIndex.value : undefined;
});

// ---------------------------------------------------------------------------
// 选择与执行
// ---------------------------------------------------------------------------
function isSelectable(index) {
    const row = rows.value[index];
    return Boolean(row && row.type === 'item');
}

function firstSelectable() {
    const index = rows.value.findIndex((row) => row.type === 'item');
    return index < 0 ? 0 : index;
}

function ensureActive() {
    if (isSelectable(activeIndex.value)) return;
    activeIndex.value = firstSelectable();
}

function selectableIndexes() {
    const result = [];
    rows.value.forEach((row, index) => {
        if (row.type === 'item') result.push(index);
    });
    return result;
}

function move(delta) {
    const indexes = selectableIndexes();
    if (indexes.length === 0) return;
    const current = indexes.indexOf(activeIndex.value);
    if (current === -1) {
        activeIndex.value = delta > 0 ? indexes[0] : indexes[indexes.length - 1];
        return;
    }
    activeIndex.value = indexes[(current + delta + indexes.length) % indexes.length];
}

function moveEdge(last) {
    const indexes = selectableIndexes();
    if (indexes.length === 0) return;
    activeIndex.value = last ? indexes[indexes.length - 1] : indexes[0];
}

async function chooseRow(index) {
    if (isLineMode.value) return;
    const row = rows.value[index];
    if (!row || row.type !== 'item') return;
    const entry = row.item;
    if (entry.origin === 'opened') {
        const tab = store.tabs.find((item) => item.path && samePath(item.path, entry.path));
        if (tab) {
            store.activeId = tab.id;
            close();
        }
        return;
    }
    const opened = await store.openPaths([entry.path]);
    if ((opened || []).some((filePath) => samePath(filePath, entry.path))) close();
}

function runLine() {
    if (!store.activeId || !parsedLine.value) return;
    emit('jump', parsedLine.value);
}

function close() {
    emit('close');
}

function focusInput() {
    nextTick(() => {
        if (inputRef.value) inputRef.value.focus();
    });
}

// ---------------------------------------------------------------------------
// 键盘 / IME / 焦点
// ---------------------------------------------------------------------------
function onKeydown(event) {
    if (event.isComposing || composing.value) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
    }
    if (isLineMode.value) {
        if (event.key === 'Enter') {
            event.preventDefault();
            runLine();
        }
        return;
    }
    if (event.key === 'ArrowDown') {
        event.preventDefault();
        move(1);
    } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        move(-1);
    } else if (event.key === 'PageDown') {
        event.preventDefault();
        move(5);
    } else if (event.key === 'PageUp') {
        event.preventDefault();
        move(-5);
    } else if (event.key === 'Home') {
        event.preventDefault();
        moveEdge(false);
    } else if (event.key === 'End') {
        event.preventDefault();
        moveEdge(true);
    } else if (event.key === 'Enter') {
        event.preventDefault();
        chooseRow(activeIndex.value);
    }
}

watch(rows, ensureActive);

watch(activeIndex, () => {
    nextTick(() => {
        const el = listRef.value && listRef.value.children[activeIndex.value];
        if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
    });
});

watch(query, () => {
    activeIndex.value = 0;
    ensureActive();
});

watch(isLineMode, (lineMode) => {
    if (lineMode && props.getDocMeta) docMeta.value = props.getDocMeta();
});

watch(() => props.visible, async (visible) => {
    if (!visible) return;
    query.value = props.mode === 'line' ? ':' : '';
    activeIndex.value = 0;
    composing.value = false;
    docMeta.value = props.getDocMeta ? props.getDocMeta() : null;
    await loadSources();
    await nextTick();
    ensureActive();
    focusInput();
});

function onWindowBlur() {
    if (props.visible) close();
}

onMounted(() => window.addEventListener('blur', onWindowBlur));
onBeforeUnmount(() => window.removeEventListener('blur', onWindowBlur));

defineExpose({ focusInput });
</script>

<style scoped>
.qo-panel {
    width: 620px;
}
.qo-badge {
    flex: none;
    min-width: 34px;
    padding: 1px 6px;
    border-radius: 4px;
    font-size: 12px;
    line-height: 18px;
    text-align: center;
    color: var(--el-color-primary);
    background: var(--el-color-primary-light-9);
}
.qo-esc {
    flex: none;
    font-size: 12px;
    color: var(--el-text-color-secondary);
}
.qo-group {
    padding: 8px 12px 2px;
    font-size: 12px;
    color: var(--el-text-color-secondary);
    user-select: none;
}
.qo-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
}
.qo-line1 {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}
.qo-name {
    font-size: 15px;
    color: var(--el-text-color-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.qo-tag {
    flex: none;
    padding: 0 5px;
    border-radius: 3px;
    font-size: 11px;
    line-height: 18px;
    color: var(--el-color-warning-dark-2);
    background: var(--el-color-warning-light-9);
}
.qo-current {
    flex: none;
    font-size: 11px;
    line-height: 18px;
    color: var(--el-color-primary);
}
.qo-path {
    font-size: 12px;
    color: var(--el-text-color-regular);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.qo-note {
    flex: none;
    padding: 6px 14px;
    border-top: 1px solid var(--el-border-color-lighter);
    font-size: 12px;
    color: var(--el-text-color-secondary);
}
</style>
