/**
 * editor store — 标签页状态唯一持有者
 *
 * tab 数据结构：
 *   { id, path, name, untitled, content, encoding, hasBom,
 *     eol, mixed, mtimeMs, size, dirty, backupId, docRev,
 *     language, cursorLine, cursorCol, scrollTop }
 *   - content 始终为 \n 归一文本；eol ∈ 'crlf'|'lf'|'cr'
 *   - docRev 递增触发 CodeEditor 外部内容替换（重载/恢复）
 *
 * 注意：Pinia action 运行在组件上下文之外，不能调用 useI18n()（需 getCurrentInstance），
 * 统一使用 i18n.global.t 取文案。
 */
import { defineStore } from 'pinia';
import i18n from '@/i18n';
import { ElMessage } from 'element-plus';
import { confirmBox } from '@/utils/messageBox';

let _tabSeq = 0;
let _backupTimer = null;
const _backupPending = new Set(); // 待备份 tabId
const MAX_WORKSPACE_CONTEXTS = 20; // 工作区上下文会话上限（默认上下文不参与淘汰）

// 旧会话兼容：缺 workspace 字段时按旧 root 字段或 ws:<root> key 补齐
function normalizeContextSnapshot(key, snapshot) {
    const next = { ...snapshot };
    if (!next.workspace && typeof key === 'string' && key.startsWith('ws:')) {
        const id = typeof snapshot.root === 'string' && snapshot.root ? snapshot.root : key.slice(3);
        const segments = id.split(/[\\/]/).filter(Boolean);
        next.workspace = {
            id,
            name: segments.length > 0 ? segments[segments.length - 1] : id,
            projectId: null,
            roots: [id]
        };
    }
    delete next.root;
    return next;
}

export const useEditorStore = defineStore('editor', {
    state: () => ({
        tabs: [],
        activeId: null,
        zoomFactor: 1, // 界面缩放比例（唯一来源，状态栏据此显示）
        tabSize: 4, // Tab 宽度（全局设置，状态栏显示与缩进换算共用）
        defaultIndentStyle: 'spaces', // 全局默认缩进方式：'spaces' | 'tabs'
        contextKey: 'default', // 当前编辑上下文：'default' | `ws:<workspace.id>`
        workspace: null,       // 活动工作区快照：{ id, name, projectId, roots } | null
        contexts: {} // 非活动上下文会话快照：key → ContextSession
    }),

    getters: {
        activeTab(state) {
            return state.tabs.find(t => t.id === state.activeId) || null;
        },
        dirtyCount(state) {
            return state.tabs.filter(t => t.dirty).length;
        },
        // 当前标签页实际生效的缩进方式：单文件覆盖优先，否则跟随全局默认
        activeIndentStyle(state) {
            const tab = state.tabs.find(t => t.id === state.activeId);
            if (!tab) return state.defaultIndentStyle;
            return tab.indentStyle || state.defaultIndentStyle;
        }
    },

    actions: {
        // ---------- 会话恢复（仅恢复活动上下文） ----------
        async restoreSession() {
            let session = null;
            try {
                session = await window.editbox.sessionGet();
            } catch (error) {
                session = null;
            }
            if (!session) return;
            const raw = session.contexts && typeof session.contexts === 'object' ? session.contexts : {};
            const contexts = {};
            for (const key of Object.keys(raw)) {
                const snapshot = raw[key];
                if (!snapshot || !Array.isArray(snapshot.tabs)) continue;
                contexts[key] = normalizeContextSnapshot(key, snapshot);
            }
            const activeKey = typeof session.activeContext === 'string' && session.activeContext
                && contexts[session.activeContext]
                ? session.activeContext
                : 'default';
            this.contextKey = activeKey;
            this.contexts = {};
            for (const key of Object.keys(contexts)) {
                if (key === activeKey) continue;
                this.contexts[key] = contexts[key];
            }
            const activeSnapshot = contexts[activeKey];
            this.workspace = activeSnapshot && activeSnapshot.workspace ? activeSnapshot.workspace : null;
            if (activeSnapshot) await this.loadSnapshot(activeSnapshot);
            this.persistSession();
        },

        // ---------- 编辑上下文 ----------
        contextWorkspace(key) {
            const value = typeof key === 'string' ? key : this.contextKey;
            if (value === 'default') return null;
            if (value === this.contextKey) return this.workspace;
            const snapshot = this.contexts[value];
            return snapshot && snapshot.workspace ? snapshot.workspace : null;
        },

        setActiveWorkspace(workspace) {
            this.workspace = workspace && typeof workspace === 'object'
                ? {
                    id: workspace.id,
                    name: workspace.name || null,
                    projectId: workspace.projectId || null,
                    roots: Array.isArray(workspace.roots) ? workspace.roots.slice() : []
                }
                : null;
            this.persistSession();
        },

        snapshotCurrent() {
            return {
                key: this.contextKey,
                workspace: this.workspace
                    ? { ...this.workspace, roots: this.workspace.roots.slice() }
                    : null,
                tabs: this.tabs.map(t => ({
                    path: t.path,
                    name: t.name,
                    untitled: t.untitled,
                    encoding: t.encoding,
                    hasBom: t.hasBom,
                    eol: t.eol,
                    mixed: t.mixed,
                    dirty: t.dirty,
                    backupId: t.backupId,
                    language: t.language,
                    indentStyle: t.indentStyle || null,
                    cursorLine: t.cursorLine,
                    cursorCol: t.cursorCol,
                    scrollTop: t.scrollTop
                })),
                activeIndex: this.tabs.findIndex(t => t.id === this.activeId),
                updatedAt: Date.now()
            };
        },

        async flushDirtyBackups() {
            for (const tab of this.tabs) {
                if (!tab.dirty) continue;
                const ret = await window.editbox.saveBackup({ path: tab.path, content: tab.content });
                if (ret && ret.ok) tab.backupId = ret.backupId;
            }
        },

        pruneContexts() {
            const keyed = Object.keys(this.contexts)
                .filter(key => key.startsWith('ws:'))
                .map(key => ({
                    key,
                    // 持久化恢复的上下文可能缺失 tabs 字段，做防御避免切换流程中断
                    tabs: Array.isArray(this.contexts[key] && this.contexts[key].tabs)
                        ? this.contexts[key].tabs
                        : [],
                    updatedAt: (this.contexts[key] && this.contexts[key].updatedAt) || 0
                }));
            const clean = keyed
                .filter(item => !item.tabs.some(tab => tab.dirty))
                .sort((a, b) => b.updatedAt - a.updatedAt);
            const keep = new Set(clean.slice(0, MAX_WORKSPACE_CONTEXTS).map(item => item.key));
            for (const item of keyed) {
                if (item.tabs.some(tab => tab.dirty)) continue;
                if (!keep.has(item.key)) delete this.contexts[item.key];
            }
        },

        async unloadAllTabs() {
            for (const tab of this.tabs) {
                if (tab.path) await window.editbox.watchUnregister(tab.path);
            }
            this.tabs = [];
            this.activeId = null;
        },

        async loadSnapshot(snapshot) {
            const tabs = Array.isArray(snapshot && snapshot.tabs) ? snapshot.tabs : [];
            this.tabs = [];
            this.activeId = null;
            for (const saved of tabs) {
                if (saved.backupId) {
                    const ret = await window.editbox.readFileBackup(saved.backupId);
                    if (ret.ok) {
                        this.pushTab({
                            path: saved.path,
                            name: saved.untitled ? saved.name : saved.path.split(/[\\/]/).pop(),
                            untitled: Boolean(saved.untitled),
                            content: ret.content,
                            encoding: saved.encoding || 'utf-8',
                            hasBom: Boolean(saved.hasBom),
                            eol: saved.eol || 'lf',
                            mixed: Boolean(saved.mixed),
                            mtimeMs: saved.path ? 0 : null,
                            size: null,
                            dirty: true,
                            backupId: saved.backupId,
                            language: saved.language || null,
                            indentStyle: saved.indentStyle === 'tabs' || saved.indentStyle === 'spaces'
                                ? saved.indentStyle
                                : null,
                            cursorLine: saved.cursorLine || 1,
                            cursorCol: saved.cursorCol || 1,
                            scrollTop: saved.scrollTop || 0
                        });
                        continue;
                    }
                }
                if (!saved.path) continue;
                const ret = await window.editbox.readFile(saved.path);
                if (!ret.ok) continue;
                this.pushTab({
                    path: saved.path,
                    name: saved.path.split(/[\\/]/).pop(),
                    untitled: false,
                    content: ret.content,
                    encoding: ret.encoding,
                    hasBom: ret.hasBom,
                    eol: ret.eol.dominant,
                    mixed: ret.eol.mixed,
                    mtimeMs: ret.mtimeMs,
                    size: ret.size,
                    dirty: false,
                    backupId: null,
                    language: saved.language || null,
                    indentStyle: saved.indentStyle === 'tabs' || saved.indentStyle === 'spaces'
                        ? saved.indentStyle
                        : null,
                    cursorLine: saved.cursorLine || 1,
                    cursorCol: saved.cursorCol || 1,
                    scrollTop: saved.scrollTop || 0
                });
                await window.editbox.watchRegister(saved.path, ret.mtimeMs, ret.size);
            }
            if (this.tabs.length > 0) {
                const index = Math.min(Math.max(Number(snapshot.activeIndex) || 0, 0), this.tabs.length - 1);
                this.activeId = this.tabs[index].id;
            }
        },

        // 保存当前上下文快照并恢复目标上下文；返回切换前的脏标签数量
        async switchContext(nextKey) {
            const key = typeof nextKey === 'string' && nextKey ? nextKey : 'default';
            if (key === this.contextKey) return { switched: false, dirtyCount: this.dirtyCount };
            const dirtyCount = this.dirtyCount;
            await this.flushDirtyBackups();
            this.contexts[this.contextKey] = this.snapshotCurrent();
            await this.unloadAllTabs();
            this.contextKey = key;
            const snapshot = this.contexts[key];
            this.workspace = snapshot && snapshot.workspace ? snapshot.workspace : null;
            if (snapshot) {
                delete this.contexts[key];
                await this.loadSnapshot(snapshot);
            }
            this.pruneContexts();
            this.persistSession();
            return { switched: true, dirtyCount };
        },

        // ---------- 打开 / 新建 ----------
        async openPaths(paths) {
            const opened = [];
            for (const p of paths || []) {
                const existing = this.tabs.find(t => t.path === p);
                if (existing) {
                    this.activeId = existing.id;
                    opened.push(p);
                    continue;
                }
                const ret = await window.editbox.readFile(p);
                if (!ret.ok) {
                    ElMessage.error(ret.tooLarge
                        ? i18n.global.t('msg.tooLarge')
                        : i18n.global.t('msg.openFailed'));
                    continue;
                }
                const tab = this.pushTab({
                    path: p,
                    name: p.split(/[\\/]/).pop(),
                    untitled: false,
                    content: ret.content,
                    encoding: ret.encoding,
                    hasBom: ret.hasBom,
                    eol: ret.eol.dominant,
                    mixed: ret.eol.mixed,
                    mtimeMs: ret.mtimeMs,
                    size: ret.size,
                    dirty: false,
                    backupId: null,
                    cursorLine: 1,
                    cursorCol: 1,
                    scrollTop: 0
                });
                await window.editbox.watchRegister(p, ret.mtimeMs, ret.size);
                await window.editbox.recentAdd(p);
                this.activeId = tab.id;
                opened.push(p);
            }
            this.persistSession();
            return opened;
        },

        newTab() {
            const n = this.tabs.filter(t => t.untitled).length + 1;
            const tab = this.pushTab({
                path: null,
                name: 'Untitled-' + n,
                untitled: true,
                content: '',
                encoding: 'utf-8',
                hasBom: false,
                eol: 'lf',
                mixed: false,
                mtimeMs: null,
                size: null,
                dirty: false,
                backupId: null,
                cursorLine: 1,
                cursorCol: 1,
                scrollTop: 0
            });
            this.activeId = tab.id;
            this.persistSession();
            return tab;
        },

        pushTab(fields) {
            _tabSeq += 1;
            // indentStyle 为单文件缩进覆盖；overwrite 为单文件改写模式状态
            const tab = { id: _tabSeq, docRev: 0, indentStyle: null, overwrite: false, ...fields };
            this.tabs.push(tab);
            return tab;
        },

        // ---------- 编辑回写（CodeEditor 调用） ----------
        markDirty(tabId, { content, cursorLine, cursorCol, scrollTop }) {
            const tab = this.tabs.find(t => t.id === tabId);
            if (!tab) return;
            tab.content = content;
            tab.dirty = true;
            if (cursorLine !== undefined) tab.cursorLine = cursorLine;
            if (cursorCol !== undefined) tab.cursorCol = cursorCol;
            if (scrollTop !== undefined) tab.scrollTop = scrollTop;
            this.scheduleBackup(tab.id);
            this.persistSession();
        },

        updateCursor(tabId, cursorLine, cursorCol) {
            const tab = this.tabs.find(t => t.id === tabId);
            if (!tab) return;
            tab.cursorLine = cursorLine;
            tab.cursorCol = cursorCol;
        },

        updateScroll(tabId, scrollTop) {
            const tab = this.tabs.find(t => t.id === tabId);
            if (!tab) return;
            tab.scrollTop = scrollTop;
        },

        // 备份去抖：2s 内多次修改合并，同 tab 只保留最新一次
        scheduleBackup(tabId) {
            _backupPending.add(tabId);
            if (_backupTimer) return;
            _backupTimer = setTimeout(async () => {
                _backupTimer = null;
                const ids = [..._backupPending];
                _backupPending.clear();
                for (const id of ids) {
                    const tab = this.tabs.find(t => t.id === id);
                    if (!tab || !tab.dirty) continue;
                    const ret = await window.editbox.saveBackup({
                        path: tab.path,
                        content: tab.content
                    });
                    if (ret.ok) {
                        const t = this.tabs.find(t2 => t2.id === id);
                        if (t) t.backupId = ret.backupId;
                    }
                }
                this.persistSession();
            }, 2000);
        },

        // ---------- 保存 ----------
        async saveTab(tabId) {
            const tab = this.tabs.find(t => t.id === tabId);
            if (!tab) return { ok: false };
            if (tab.untitled || !tab.path) return this.saveTabAs(tabId);
            const ret = await window.editbox.writeFile({
                path: tab.path,
                content: tab.content,
                encoding: tab.encoding,
                hasBom: tab.hasBom,
                eol: tab.eol
            });
            if (ret.ok) {
                tab.dirty = false;
                tab.mtimeMs = ret.mtimeMs;
                tab.size = ret.size;
                this.persistSession();
                return { ok: true };
            }
            if (ret.lossy) {
                const t = i18n.global.t;
                const answer = await confirmBox(t('msg.lossyBody'), t('msg.lossyTitle'), {
                    confirmButtonText: t('btn.utf8Save'),
                    cancelButtonText: t('btn.cancel'),
                    type: 'warning'
                }).catch(() => null);
                if (!answer) return { ok: false, canceled: true };
                return this.forceUtf8Save(tabId);
            }
            ElMessage.error(i18n.global.t('msg.saveFailed'));
            return { ok: false };
        },

        async forceUtf8Save(tabId) {
            const tab = this.tabs.find(t => t.id === tabId);
            if (!tab) return { ok: false };
            const ret = await window.editbox.writeFileForceUtf8({
                path: tab.path,
                content: tab.content,
                eol: tab.eol
            });
            if (ret.ok) {
                tab.encoding = 'utf-8';
                tab.hasBom = false;
                tab.dirty = false;
                tab.mtimeMs = ret.mtimeMs;
                tab.size = ret.size;
                this.persistSession();
                return { ok: true };
            }
            ElMessage.error(i18n.global.t('msg.saveFailed'));
            return { ok: false };
        },

        async saveTabAs(tabId) {
            const t = i18n.global.t;
            const tab = this.tabs.find(t2 => t2.id === tabId);
            if (!tab) return { ok: false };
            const target = await window.editbox.saveDialog(tab.path || tab.name);
            if (!target) return { ok: false, canceled: true };
            tab.path = target;
            tab.name = target.split(/[\\/]/).pop();
            tab.untitled = false;
            const ret = await window.editbox.writeFile({
                path: target,
                content: tab.content,
                encoding: tab.encoding,
                hasBom: tab.hasBom,
                eol: tab.eol
            });
            if (ret.ok) {
                tab.dirty = false;
                tab.mtimeMs = ret.mtimeMs;
                tab.size = ret.size;
                await window.editbox.watchRegister(target, ret.mtimeMs, ret.size);
                await window.editbox.recentAdd(target);
                this.persistSession();
                return { ok: true };
            }
            if (ret.lossy) {
                const answer = await confirmBox(t('msg.lossyBody'), t('msg.lossyTitle'), {
                    confirmButtonText: t('btn.utf8Save'),
                    cancelButtonText: t('btn.cancel'),
                    type: 'warning'
                }).catch(() => null);
                if (!answer) return { ok: false, canceled: true };
                const ret2 = await window.editbox.writeFileForceUtf8({
                    path: target, content: tab.content, eol: tab.eol
                });
                if (ret2.ok) {
                    tab.encoding = 'utf-8';
                    tab.hasBom = false;
                    tab.dirty = false;
                    tab.mtimeMs = ret2.mtimeMs;
                    tab.size = ret2.size;
                    await window.editbox.watchRegister(target, ret2.mtimeMs, ret2.size);
                    await window.editbox.recentAdd(target);
                    this.persistSession();
                    return { ok: true };
                }
            }
            ElMessage.error(t('msg.saveFailed'));
            return { ok: false };
        },

        // ---------- 重载 ----------
        async reloadTab(tabId, { skipConfirm = false } = {}) {
            const t = i18n.global.t;
            const tab = this.tabs.find(t2 => t2.id === tabId);
            if (!tab || !tab.path) return;
            if (!skipConfirm && tab.dirty) {
                const answer = await confirmBox(
                    t('msg.reloadBody'), t('msg.reloadTitle'),
                    { confirmButtonText: t('btn.reload'), cancelButtonText: t('btn.cancel'), type: 'warning' }
                ).catch(() => null);
                if (!answer) return;
            }
            const ret = await window.editbox.readFile(tab.path);
            if (!ret.ok) {
                ElMessage.error(t('msg.openFailed'));
                return;
            }
            tab.content = ret.content;
            tab.encoding = ret.encoding;
            tab.hasBom = ret.hasBom;
            tab.eol = ret.eol.dominant;
            tab.mixed = ret.eol.mixed;
            tab.mtimeMs = ret.mtimeMs;
            tab.size = ret.size;
            tab.dirty = false;
            tab.backupId = null;
            tab.docRev += 1; // 触发 CodeEditor 内容替换
            this.persistSession();
        },

        // ---------- 缩进方式（单文件覆盖，仅影响新输入） ----------
        setTabIndentStyle(tabId, style) {
            const tab = this.tabs.find(t => t.id === tabId);
            if (!tab) return;
            const next = style === 'tabs' || style === 'spaces' ? style : null;
            // 与全局默认一致时回到「跟随默认」，避免后续默认变更被单文件锁定
            const value = next === this.defaultIndentStyle ? null : next;
            if (tab.indentStyle === value) return;
            tab.indentStyle = value;
            this.persistSession();
        },

        // ---------- 改写模式（仅当前会话内按标签保持，不随会话持久化） ----------
        toggleTabOverwrite(tabId) {
            const tab = this.tabs.find(t => t.id === tabId);
            if (!tab) return false;
            tab.overwrite = !tab.overwrite;
            return tab.overwrite;
        },

        // ---------- EOL 转换 ----------
        setTabEol(tabId, eol) {
            const tab = this.tabs.find(t => t.id === tabId);
            if (!tab || tab.eol === eol) return;
            tab.eol = eol;
            tab.mixed = false;
            tab.dirty = true;
            this.scheduleBackup(tab.id);
            this.persistSession();
        },

        // ---------- 编码转换 ----------
        // 已保存文件：用新编码立即重写（内容取当前缓冲区）；未命名文档仅记录保存时使用的编码
        async setTabEncoding(tabId, encoding, hasBom) {
            const tab = this.tabs.find(t => t.id === tabId);
            if (!tab || !encoding) return;
            const nextBom = Boolean(hasBom);
            if (tab.encoding === encoding && Boolean(tab.hasBom) === nextBom) return;
            if (tab.untitled || !tab.path) {
                tab.encoding = encoding;
                tab.hasBom = nextBom;
                tab.dirty = true;
                this.scheduleBackup(tab.id);
                this.persistSession();
                return;
            }
            const ret = await window.editbox.writeFile({
                path: tab.path,
                content: tab.content,
                encoding,
                hasBom: nextBom,
                eol: tab.eol
            });
            if (!ret.ok) {
                ElMessage.error(ret.lossy
                    ? i18n.global.t('msg.lossyEncoding', { encoding: encoding.toUpperCase() })
                    : i18n.global.t('msg.saveFailed'));
                return;
            }
            tab.encoding = encoding;
            tab.hasBom = nextBom;
            tab.dirty = false;
            tab.backupId = null;
            tab.mtimeMs = ret.mtimeMs;
            tab.size = ret.size;
            this.persistSession();
        },

        // ---------- 关闭 ----------
        async closeTab(tabId, { skipConfirm = false } = {}) {
            const t = i18n.global.t;
            const tab = this.tabs.find(t2 => t2.id === tabId);
            if (!tab) return false;
            // 未命名脏文档：不提示，静默保留备份（下次启动恢复）
            if (tab.dirty && !skipConfirm && tab.path) {
                const answer = await confirmBox(
                    t('msg.closeTabBody', { name: tab.name }), t('msg.closeTabTitle'),
                    {
                        confirmButtonText: t('btn.save'),
                        cancelButtonText: t('btn.dontSave'),
                        distinguishCancelAndClose: true,
                        type: 'warning'
                    }
                ).catch((action) => (action === 'cancel' ? 'dontSave' : null));
                // confirm=保存并关闭 / cancel=不保存 / close(右上角X)=取消
                if (answer !== 'confirm' && answer !== 'dontSave') return false;
                if (answer === 'confirm') {
                    const saved = await this.saveTab(tabId);
                    if (!saved.ok) return false; // 保存失败（含用户取消另存为）→ 不关闭
                } else {
                    tab.backupId = null; // 不保存 → 丢弃备份
                }
            }
            if (tab.path) await window.editbox.watchUnregister(tab.path);
            const closedIdx = this.tabs.findIndex(t2 => t2.id === tabId);
            this.tabs = this.tabs.filter(t2 => t2.id !== tabId);
            if (this.activeId === tabId) {
                // 关闭后激活左侧标签页（无左侧则取原位置右侧）
                const fallback = this.tabs[Math.min(Math.max(closedIdx - 1, 0), this.tabs.length - 1)];
                this.activeId = fallback ? fallback.id : null;
            }
            this.persistSession();
            return true;
        },

        async closeOthers(tabId) {
            for (const tab of [...this.tabs]) {
                if (tab.id !== tabId) {
                    const done = await this.closeTab(tab.id);
                    if (!done) return; // 用户取消 → 中止
                }
            }
        },

        // 移动标签页（Ctrl+Shift+PageUp/PageDown）：前移/后移一位
        moveTab(tabId, dir) {
            const idx = this.tabs.findIndex(t2 => t2.id === tabId);
            if (idx === -1) return;
            const target = idx + dir;
            if (target < 0 || target >= this.tabs.length) return; // 已在边界
            const [tab] = this.tabs.splice(idx, 1);
            this.tabs.splice(target, 0, tab);
            this.persistSession();
        },

        // 拖动标签页到指定位置（鼠标拖动排序）
        moveTabTo(tabId, targetIndex) {
            const idx = this.tabs.findIndex(t2 => t2.id === tabId);
            if (idx === -1) return;
            const target = Math.min(Math.max(0, targetIndex), this.tabs.length - 1);
            if (target === idx) return;
            const [tab] = this.tabs.splice(idx, 1);
            this.tabs.splice(target, 0, tab);
            this.persistSession();
        },

        closeAll() {
            return this.confirmClose({ fromRequestClose: false });
        },

        // 窗口关闭协议（requestClose 推送 / 菜单全部关闭 共用）
        async confirmClose({ fromRequestClose }) {
            const t = i18n.global.t;
            // 仅对已保存到磁盘的脏文档提示；未命名脏文档静默保留备份，下次自动恢复
            const dirtyDiskTabs = this.tabs.filter(t2 => t2.dirty && t2.path);
            try {
                if (dirtyDiskTabs.length > 0) {
                    const answer = await confirmBox(
                        t('msg.closeWindowBody', { count: dirtyDiskTabs.length }), t('msg.closeWindowTitle'),
                        {
                            confirmButtonText: t('btn.saveAll'),
                            cancelButtonText: t('btn.dontSave'),
                            distinguishCancelAndClose: true,
                            type: 'warning'
                        }
                    ).catch((action) => (action === 'cancel' ? 'dontSave' : null));
                    if (answer !== 'confirm' && answer !== 'dontSave') return false;
                    if (answer === 'confirm') {
                        for (const tab of dirtyDiskTabs) {
                            const saved = await this.saveTab(tab.id);
                            if (!saved.ok) return false;
                        }
                    } else {
                        // 不保存：丢弃这些磁盘文件的备份
                        for (const tab of dirtyDiskTabs) tab.backupId = null;
                    }
                }
                // 未命名脏文档保持 dirty + backupId，随会话持久化，下次恢复
                try {
                    // 关闭窗口前必须等会话写盘完成，否则最后一次状态变更（如改写模式）会随 IPC 丢失
                    await this.persistSession();
                } catch (persistError) {
                    // 会话持久化失败不应阻塞窗口关闭
                    console.error('[cb-editbox] 会话持久化失败:', persistError.message);
                }
                if (fromRequestClose) {
                    await window.editbox.performClose();
                } else {
                    for (const tab of [...this.tabs]) {
                        if (tab.path) await window.editbox.watchUnregister(tab.path);
                    }
                    this.tabs = [];
                    this.activeId = null;
                    this.persistSession();
                }
                return true;
            } catch (error) {
                console.error('[cb-editbox] 关闭流程失败:', error.message);
                if (fromRequestClose) {
                    // 窗口关闭请求不能被吞掉，否则窗口无法关闭
                    await window.editbox.performClose();
                    return true;
                }
                return false;
            }
        },

        // ---------- 外部修改推送 ----------
        bindExternalChanged() {
            window.editbox.onFileExternalChanged(async ({ path: p }) => {
                const tab = this.tabs.find(t2 => t2.path === p);
                if (!tab) return;
                const ret = await window.editbox.readFile(p);
                if (!ret.ok) return;
                if (!tab.dirty) {
                    // 干净文档：自动重载 + 轻提示
                    tab.content = ret.content;
                    tab.encoding = ret.encoding;
                    tab.hasBom = ret.hasBom;
                    tab.eol = ret.eol.dominant;
                    tab.mixed = ret.eol.mixed;
                    tab.mtimeMs = ret.mtimeMs;
                    tab.size = ret.size;
                    tab.docRev += 1;
                    ElMessage.info(i18n.global.t('msg.externalReloaded', { name: tab.name }));
                    this.persistSession();
                } else {
                    // 脏文档：置冲突标记，由 EditorView 提示条处理
                    tab.externalConflict = { mtimeMs: ret.mtimeMs, size: ret.size };
                }
            });
        },

        // ---------- 外部删除推送 ----------
        bindFileDeleted() {
            window.editbox.onFileDeleted(async ({ path: p }) => {
                const tab = this.tabs.find(t2 => t2.path === p);
                if (!tab) return;
                const t = i18n.global.t;
                const answer = await confirmBox(
                    t('msg.fileDeletedBody', { name: tab.name }), t('msg.fileDeletedTitle'),
                    {
                        confirmButtonText: t('btn.keepBuffer'),
                        cancelButtonText: t('btn.closeTab'),
                        distinguishCancelAndClose: true,
                        type: 'warning'
                    }
                ).catch((action) => action);
                // 确认 / 右上角关闭 = 保留缓冲区；取消 = 关闭标签页
                if (answer === 'cancel') await this.closeTab(tab.id, { skipConfirm: true });
            });
        },

        resolveExternalConflict(tabId, mode) {
            const tab = this.tabs.find(t2 => t2.id === tabId);
            if (!tab) return;
            if (mode === 'reload') {
                this.reloadTab(tabId, { skipConfirm: true });
            }
            delete tab.externalConflict;
        },

        // ---------- 缩放 ----------
        async initZoom() {
            try {
                this.zoomFactor = (await window.editbox.zoomGet()) || 1;
            } catch (error) {
                this.zoomFactor = 1;
            }
        },

        async setZoom(factor) {
            const clamped = Math.max(0.5, Math.min(2.0, Math.round(factor * 10) / 10));
            this.zoomFactor = clamped; // 先本地更新，避免连续滚轮事件丢步
            this.zoomFactor = await window.editbox.zoomSet(clamped);
        },

        bindZoomChanged() {
            // 设置窗口滑杆等其它来源的缩放变更 → 主窗口状态栏实时跟随
            window.editbox.onZoomChanged((factor) => {
                this.zoomFactor = factor;
            });
        },

        // ---------- 文档语言（由 CodeEditor 上报实际生效的语言） ----------
        setTabLanguage(tabId, language) {
            const tab = this.tabs.find(t => t.id === tabId);
            if (!tab) return;
            const next = language || null;
            if (tab.language === next) return;
            tab.language = next;
            this.persistSession();
        },

        // ---------- 会话持久化（轻量，每次状态变化全量写） ----------
        persistSession() {
            const contexts = { ...this.contexts };
            contexts[this.contextKey] = this.snapshotCurrent();
            // IPC 使用结构化克隆，Vue 响应式 Proxy 不能被克隆，先转成纯 JSON 数据再发送
            const payload = JSON.parse(JSON.stringify({
                activeContext: this.contextKey,
                workspace: this.workspace,
                workspaceRoot: this.workspace && this.workspace.roots.length === 1 ? this.workspace.roots[0] : null,
                contexts
            }));
            return window.editbox.sessionUpdate(payload).catch(() => { /* 持久化失败不阻塞编辑 */ });
        }
    }
});
