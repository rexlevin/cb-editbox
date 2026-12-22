<template>
    <aside class="file-tree">
        <header class="ft-head">
            <span class="ft-name" :title="headerTitle">{{ headerLabel }}</span>
            <span class="ft-actions">
                <el-button link :title="$t('workspace.refresh')" @click="onRefresh">
                    <el-icon><Refresh /></el-icon>
                </el-button>
            </span>
        </header>

        <div v-if="!workspace.meta" class="ft-state">
            <p>{{ $t('workspace.noWorkspace') }}</p>
            <el-button size="small" type="primary" @click="openFolder">{{ $t('workspace.openFolder') }}</el-button>
        </div>
        <div v-else-if="workspace.error" class="ft-state">
            <p>{{ $t('workspace.error') }}</p>
            <div class="ft-state-actions">
                <el-button size="small" @click="reselect">{{ $t('workspace.reselect') }}</el-button>
                <el-button size="small" @click="closeWorkspace">{{ $t('workspace.closeWorkspace') }}</el-button>
            </div>
        </div>
        <div v-else-if="workspace.index.scanning && workspace.files.length === 0" class="ft-state">
            <p>{{ $t('workspace.scanning') }}</p>
        </div>
        <div v-else-if="workspace.files.length === 0" class="ft-state">
            <p>{{ $t('workspace.empty') }}</p>
        </div>
        <div v-else class="ft-rows" :style="{ fontSize: workspace.explorerFontSize + 'px' }">
            <div v-for="row in rows" :key="row.key" class="ft-row"
                 :class="{ active: row.type === 'file' && row.path === activePath, root: row.type === 'root' }"
                 :style="{ paddingLeft: (10 + row.depth * 14) + 'px' }"
                 @click="onRowClick(row)">
                <span v-if="row.type === 'root'" class="ft-caret" :class="{ open: row.expanded }">▸</span>
                <img v-if="row.type === 'root' || row.type === 'dir'" class="ft-icon" :src="row.icon.url"
                     alt="" draggable="false" />
                <img v-else class="ft-file-icon" :src="row.icon.url" alt="" draggable="false" />
                <span class="ft-label" :title="row.path">{{ row.name }}</span>
                <span v-if="row.type === 'root' && row.error" class="ft-badge error">{{ $t('workspace.error') }}</span>
                <span v-else-if="row.type === 'root' && row.scanning" class="ft-badge">{{ $t('workspace.scanning') }}</span>
                <span v-else-if="row.type === 'root' && row.truncated" class="ft-badge">
                    {{ $t('workspace.truncated', { count: row.fileCount }) }}
                </span>
                <span v-if="row.type === 'file' && row.opened" class="ft-dot" :class="{ dirty: row.dirty }"></span>
                <el-button v-if="row.type === 'root' && multiRoot" link class="ft-remove"
                           :title="$t('workspace.removeRoot')" @click.stop="onRemoveRoot(row.root)">
                    <el-icon><Close /></el-icon>
                </el-button>
            </div>
        </div>

        <footer class="ft-foot">
            <span v-if="workspace.index.scanning">{{ $t('workspace.scanning') }}</span>
            <span v-else-if="workspace.index.truncated">
                {{ $t('workspace.truncated', { count: workspace.index.fileCount }) }}
            </span>
            <span v-else>{{ $t('workspace.fileCount', { count: workspace.index.fileCount }) }}</span>
        </footer>
    </aside>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Close, Refresh } from '@element-plus/icons-vue';
import { useEditorStore } from '@/stores/editor';
import { useWorkspaceStore } from '@/stores/workspace';
import { resolveFileIcon, resolveFolderIcon } from '@/utils/fileIcons';

const emit = defineEmits(['open']);
const { t } = useI18n();
const editor = useEditorStore();
const workspace = useWorkspaceStore();

const expanded = ref(new Set());

const multiRoot = computed(() => Boolean(workspace.meta && (workspace.meta.roots || []).length > 1));
const headerLabel = computed(() => {
    if (!workspace.meta) return '';
    return workspace.meta.name || t('workspace.untitled');
});
const headerTitle = computed(() => {
    const roots = (workspace.meta && workspace.meta.roots) || [];
    return roots.map((item) => item.root).join('\n');
});
const activePath = computed(() => editor.activeTab?.path || null);
const openedPaths = computed(() => new Set(editor.tabs.filter(t => t.path).map(t => t.path)));
const dirtyPaths = computed(() => new Set(editor.tabs.filter(t => t.path && t.dirty).map(t => t.path)));

const rootStates = computed(() => {
    if (workspace.roots && workspace.roots.length > 0) return workspace.roots;
    const meta = workspace.meta;
    if (!meta) return [];
    return (meta.roots || []).map((item) => ({
        root: item.root,
        name: item.name,
        scanning: false,
        truncated: false,
        fileCount: 0,
        dirCount: 0,
        error: null
    }));
});

const filesByRoot = computed(() => {
    const map = new Map();
    for (const file of workspace.files) {
        const list = map.get(file.root) || [];
        list.push(file);
        map.set(file.root, list);
    }
    return map;
});

watch(() => (workspace.meta ? workspace.meta.id : null), () => {
    expanded.value = new Set();
});

function sortNodes(a, b) {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
}

function buildTree(files) {
    const root = new Map();
    for (const file of files) {
        const parts = String(file.rel || '').split('/').filter(Boolean);
        if (parts.length === 0) continue;
        let level = root;
        for (let i = 0; i < parts.length - 1; i += 1) {
            const rel = parts.slice(0, i + 1).join('/');
            if (!level.has(rel)) {
                level.set(rel, { rel, name: parts[i], type: 'dir', children: new Map() });
            }
            level = level.get(rel).children;
        }
        level.set(file.rel, {
            rel: file.rel,
            name: parts[parts.length - 1],
            type: 'file',
            path: file.path,
            children: null
        });
    }
    const toArray = (map) => {
        const nodes = [];
        for (const node of map.values()) {
            if (node.type === 'dir') node.children = toArray(node.children);
            nodes.push(node);
        }
        return nodes.sort(sortNodes);
    };
    return toArray(root);
}

const treeByRoot = computed(() => {
    const map = new Map();
    for (const state of rootStates.value) {
        map.set(state.root, buildTree(filesByRoot.value.get(state.root) || []));
    }
    return map;
});

const rows = computed(() => {
    const out = [];
    const multi = multiRoot.value;
    const walk = (nodes, depth, rootPath) => {
        for (const node of nodes) {
            const open = node.type === 'dir' && expanded.value.has('dir:' + rootPath + '|' + node.rel);
            out.push({
                key: node.type + ':' + rootPath + '|' + node.rel,
                rel: node.rel,
                name: node.name,
                type: node.type,
                path: node.path,
                root: rootPath,
                depth,
                expanded: open,
                opened: node.type === 'file' && openedPaths.value.has(node.path),
                dirty: node.type === 'file' && dirtyPaths.value.has(node.path),
                icon: node.type === 'file' ? resolveFileIcon(node.name) : resolveFolderIcon(node.name, open)
            });
            if (open) walk(node.children, depth + 1, rootPath);
        }
    };
    for (const state of rootStates.value) {
        const rootKey = 'root:' + state.root;
        const rootOpen = multi ? expanded.value.has(rootKey) : true;
        if (multi) {
            out.push({
                key: rootKey,
                rel: '',
                name: state.name,
                type: 'root',
                path: state.root,
                root: state.root,
                depth: 0,
                expanded: rootOpen,
                error: state.error,
                scanning: state.scanning,
                truncated: state.truncated,
                fileCount: state.fileCount,
                icon: resolveFolderIcon(state.name, rootOpen)
            });
        }
        if (rootOpen) walk(treeByRoot.value.get(state.root) || [], multi ? 1 : 0, state.root);
    }
    return out;
});

function onRowClick(row) {
    if (row.type === 'root' || row.type === 'dir') {
        const key = row.type === 'root' ? ('root:' + row.root) : ('dir:' + row.root + '|' + row.rel);
        const next = new Set(expanded.value);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        expanded.value = next;
        return;
    }
    emit('open', row.path);
}

async function onRemoveRoot(root) {
    await workspace.removeFolder(root);
}

async function onRefresh() {
    workspace.refresh();
}

async function openFolder() {
    await workspace.openDialog();
}

async function reselect() {
    await workspace.openDialog();
}

async function closeWorkspace() {
    await workspace.close();
}
</script>

<style scoped>
.file-tree {
    flex: 1 1 auto;
    width: 100%;
    min-width: 0;
    display: flex;
    flex-direction: column;
    border-right: 1px solid var(--el-border-color);
    background: var(--el-fill-color-light);
    overflow: hidden;
}
.ft-row.root {
    font-weight: 600;
}
.ft-caret {
    flex: none;
    width: 12px;
    font-size: 12px;
    line-height: 1;
    color: var(--el-text-color-secondary);
    transition: transform 0.12s ease;
}
.ft-caret.open {
    transform: rotate(90deg);
}
.ft-badge {
    flex: none;
    font-size: 11px;
    font-weight: 400;
    color: var(--el-text-color-secondary);
}
.ft-badge.error {
    color: var(--el-color-danger);
}
.ft-remove {
    flex: none;
    margin-left: 2px;
    padding: 0 2px;
    font-size: 13px;
    opacity: 0;
}
.ft-row.root:hover .ft-remove {
    opacity: 1;
}
.ft-head {
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 8px 0 12px;
    border-bottom: 1px solid var(--el-border-color-lighter);
    font-size: 17.28px;
    font-weight: 600;
    color: var(--el-text-color-primary);
}
.ft-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.ft-actions {
    flex: none;
    display: flex;
    align-items: center;
}
.ft-actions .el-button {
    margin-left: 2px;
    padding: 2px;
    /* 顶栏图标随文字一起再放大 20%（14px 基数 → 20.16px） */
    font-size: 20.16px;
}
.ft-rows {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 4px 0;
}
.ft-row {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 2em;
    padding-right: 8px;
    font-size: inherit;
    color: var(--el-text-color-regular);
    cursor: pointer;
    user-select: none;
}
.ft-row:hover {
    background: var(--el-fill-color);
}
.ft-row.active {
    background: var(--el-color-primary-light-9);
    color: var(--el-color-primary);
}
.ft-icon,
.ft-file-icon {
    flex: none;
    width: 1.15em;
    height: 1.15em;
    object-fit: contain;
    user-select: none;
    -webkit-user-drag: none;
}
.ft-label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.ft-dot {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    border: 1px solid var(--el-color-primary);
}
.ft-dot.dirty {
    background: var(--el-color-warning);
    border-color: var(--el-color-warning);
}
.ft-state {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 16px;
    font-size: 12px;
    color: var(--el-text-color-secondary);
    text-align: center;
}
.ft-state-actions {
    display: flex;
    gap: 8px;
}
.ft-foot {
    flex: none;
    height: 24px;
    line-height: 24px;
    padding: 0 12px;
    border-top: 1px solid var(--el-border-color-lighter);
    font-size: 11px;
    color: var(--el-text-color-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}
</style>
