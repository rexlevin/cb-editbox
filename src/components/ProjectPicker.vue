<template>
    <div v-if="visible" class="qp-mask" @mousedown.self="close">
        <div class="qp-panel">
            <div class="qp-search">
                <el-icon><Search /></el-icon>
                <input ref="inputRef" v-model="query" class="qp-input"
                       :placeholder="commandMode ? $t('project.commandPlaceholder') : $t('project.filterPlaceholder')"
                       @keydown="onKeydown" />
            </div>
            <ul v-if="rows.length > 0" class="qp-list">
                <template v-for="(row, idx) in rows" :key="row.key">
                    <li v-if="row.type === 'group'" class="qp-group">{{ row.label }}</li>
                    <li v-else
                        class="qp-item" :class="{ active: idx === activeIndex, missing: !row.item.exists }"
                        @mouseenter="activeIndex = idx" @click="choose(row.item)">
                        <div v-if="row.item.command" class="pp-main">
                            <span class="pp-cmd-icon">{{ row.item.icon }}</span>
                            <span class="pp-name">{{ row.item.name }}</span>
                        </div>
                        <div v-else class="pp-main">
                            <span class="pp-name">{{ row.item.name }}</span>
                            <span v-if="row.item.recent" class="pp-tag">{{ $t('project.recentTag') }}</span>
                            <span v-if="!row.item.exists" class="pp-missing">{{ $t('project.missing') }}</span>
                            <span v-else-if="row.item.partial" class="pp-missing">{{ $t('workspace.partialMissing') }}</span>
                        </div>
                        <span v-if="!row.item.command" class="pp-path" :title="pathLabel(row.item)">{{ pathLabel(row.item) }}</span>
                    </li>
                </template>
            </ul>
            <div v-else class="qp-empty">{{ commandMode ? $t('project.noCommands') : $t('project.noProjects') }}</div>
            <footer class="qp-foot">{{ $t('project.pickerHint') }}</footer>
        </div>
    </div>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { Search } from '@element-plus/icons-vue';
import i18n from '@/i18n';
import { useWorkspaceStore } from '@/stores/workspace';

const props = defineProps({
    visible: { type: Boolean, default: false },
    // project=项目/最近工作区列表；command=命令列表（查询框以 > 开头时同样进入命令模式）
    mode: { type: String, default: 'project' }
});
const emit = defineEmits(['close', 'run']);

const workspace = useWorkspaceStore();
const inputRef = ref(null);
const query = ref('');
const activeIndex = ref(0);

// 内置命令：与原生菜单动作一一对应，统一由 EditorView 的 onMenuAction 执行
const COMMANDS = [
    { action: 'file.new', labelKey: 'act.new', icon: '+' },
    { action: 'file.open', labelKey: 'act.openFile', icon: 'O' },
    { action: 'workspace.openFolder', labelKey: 'act.openFolder', icon: 'D' },
    { action: 'workspace.addFolder', labelKey: 'act.addFolder', icon: 'A' },
    { action: 'file.save', labelKey: 'act.save', icon: 'S' },
    { action: 'workspace.saveProject', labelKey: 'act.saveProject', icon: 'P' },
    { action: 'workspace.openProject', labelKey: 'act.openProject', icon: 'R' },
    { action: 'workspace.close', labelKey: 'act.closeWorkspace', icon: 'X' },
    { action: 'view.sidebar', labelKey: 'act.toggleSidebar', icon: 'B', payload: true },
    { action: 'view.explorer', labelKey: 'act.showExplorer', icon: 'E' },
    { action: 'search.find', labelKey: 'act.find', icon: 'F' },
    { action: 'search.replace', labelKey: 'act.replace', icon: 'H' },
    { action: 'options.settings', labelKey: 'act.settings', icon: 'G' }
];

// 命令模式完全由查询前缀决定：输入 > 进入命令列表，删掉 > 回到项目/最近工作区
const commandMode = computed(() => query.value.trimStart().startsWith('>'));

function rootsKeyOf(roots) {
    return (roots || []).slice().sort().join('\n');
}

const projectEntries = computed(() => {
    const saved = workspace.projects;
    const savedKeys = new Set(saved.map((item) => rootsKeyOf(item.roots)));
    const recents = workspace.recents
        .filter((entry) => !savedKeys.has(rootsKeyOf(entry.roots)))
        .map((entry) => {
            const missing = entry.missingRoots || [];
            return {
                id: null,
                recentId: entry.id,
                name: entry.name || i18n.global.t('workspace.untitled'),
                roots: entry.roots || [],
                root: (entry.roots || [])[0] || '',
                exists: missing.length === 0,
                partial: missing.length > 0,
                recent: true
            };
        });
    return [...saved, ...recents];
});

function pathLabel(item) {
    const roots = item.roots || (item.root ? [item.root] : []);
    if (roots.length > 1) {
        return `${roots[0]}  ·  ${i18n.global.t('workspace.folders', { count: roots.length })}`;
    }
    return roots[0] || '';
}

const commandEntries = computed(() => COMMANDS.map((command) => ({
    key: command.action,
    command: true,
    action: command.action,
    payload: command.payload,
    icon: command.icon,
    name: i18n.global.t(command.labelKey)
})));

const filtered = computed(() => {
    const keyword = query.value.trim().toLowerCase();
    if (commandMode.value) {
        const commandKeyword = keyword.replace(/^>\s*/, '');
        if (!commandKeyword) return commandEntries.value;
        return commandEntries.value.filter((item) => item.name.toLowerCase().includes(commandKeyword));
    }
    if (!keyword) return projectEntries.value;
    return projectEntries.value.filter((item) => {
        if (String(item.name || '').toLowerCase().includes(keyword)) return true;
        return (item.roots || []).some((root) => String(root).toLowerCase().includes(keyword));
    });
});

const projectGroups = computed(() => {
    const saved = filtered.value.filter((item) => !item.recent);
    const recents = filtered.value.filter((item) => item.recent);
    const groups = [];
    if (saved.length > 0) {
        groups.push({ key: 'saved', label: i18n.global.t('project.groupSaved'), items: saved });
    }
    if (recents.length > 0) {
        groups.push({ key: 'recent', label: i18n.global.t('project.groupRecent'), items: recents });
    }
    return groups;
});

// 模板与键盘导航共用的扁平行：命令模式无分组标题，项目模式在每组前插入不可选中的标题行
const rows = computed(() => {
    if (commandMode.value) {
        return filtered.value.map((item) => ({ type: 'item', key: item.action, item }));
    }
    const out = [];
    for (const group of projectGroups.value) {
        out.push({ type: 'group', key: 'group:' + group.key, label: group.label });
        for (const item of group.items) {
            out.push({ type: 'item', key: item.recentId || item.id, item });
        }
    }
    return out;
});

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

watch(rows, ensureActive);

watch(() => props.visible, async (visible) => {
    if (!visible) return;
    query.value = props.mode === 'command' ? '>' : '';
    activeIndex.value = 0;
    await workspace.loadProjects();
    ensureActive();
    await nextTick();
    if (inputRef.value) inputRef.value.focus();
});

function close() {
    emit('close');
}

function move(delta) {
    const total = rows.value.length;
    if (total === 0) return;
    let index = activeIndex.value;
    for (let step = 0; step < total; step += 1) {
        index = (index + delta + total) % total;
        if (isSelectable(index)) {
            activeIndex.value = index;
            return;
        }
    }
}

async function choose(item) {
    if (item.command) {
        close();
        emit('run', item.action, item.payload);
        return;
    }
    let ret = null;
    try {
        ret = item.recent
            ? await workspace.openRecent(item.recentId)
            : await workspace.openProject(item);
    } finally {
        // 工作区确实打开时立即关闭浮层，避免打开成功但切换上下文异常导致浮层残留
        if (ret && ret.ok) close();
    }
}

async function onKeydown(event) {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
    }
    if (event.key === 'ArrowDown') {
        event.preventDefault();
        move(1);
        return;
    }
    if (event.key === 'ArrowUp') {
        event.preventDefault();
        move(-1);
        return;
    }
    if (event.key === 'Enter') {
        event.preventDefault();
        const row = rows.value[activeIndex.value];
        if (!row || row.type !== 'item') return;
        await choose(row.item);
        return;
    }
    if (event.key === 'Delete') {
        event.preventDefault();
        if (commandMode.value) return;
        const row = rows.value[activeIndex.value];
        if (!row || row.type !== 'item') return;
        const item = row.item;
        if (item.recent) await workspace.removeRecent(item.recentId);
        else await workspace.removeProject(item.id);
        return;
    }
    if (event.key === 'F2') {
        event.preventDefault();
        if (commandMode.value) return;
        const row = rows.value[activeIndex.value];
        if (!row || row.type !== 'item') return;
        const item = row.item;
        if (item && item.id) await workspace.renameProject(item.id);
    }
}
</script>

<style scoped>
.qp-group {
    padding: 8px 12px 2px;
    font-size: 12px;
    color: var(--el-text-color-secondary);
    user-select: none;
}
.pp-item.missing {
    opacity: 0.6;
}
.pp-cmd-icon {
    flex: none;
    width: 20px;
    height: 20px;
    border-radius: 3px;
    text-align: center;
    font-size: 12px;
    line-height: 20px;
    font-weight: 700;
    color: var(--el-color-primary);
    background: var(--el-color-primary-light-9);
}
.pp-main {
    display: flex;
    align-items: center;
    gap: 8px;
}
.pp-name {
    font-size: 15px;
    color: var(--el-text-color-primary);
}
.pp-tag {
    flex: none;
    padding: 0 5px;
    border-radius: 3px;
    font-size: 11px;
    line-height: 18px;
    color: var(--el-color-warning-dark-2);
    background: var(--el-color-warning-light-9);
}
.pp-missing {
    font-size: 12px;
    color: var(--el-color-danger);
}
.pp-path {
    display: block;
    margin-top: 3px;
    font-size: 13px;
    color: var(--el-text-color-regular);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
</style>
