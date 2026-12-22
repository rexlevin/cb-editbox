/**
 * workspace store — 工作区状态与项目列表
 *
 * 数据来源：主进程 lib/workspace.js（索引）与 lib/projects.js（项目）。
 * 编辑上下文切换由 editor store 负责；本 store 只负责工作区元信息与索引。
 */
import { defineStore } from 'pinia';
import { ElMessage } from 'element-plus';
import { confirmBox, promptBox } from '@/utils/messageBox';
import i18n from '@/i18n';
import { useEditorStore } from '@/stores/editor';

const EMPTY_INDEX = {
    revision: 0,
    scanning: false,
    truncated: false,
    fileCount: 0,
    dirCount: 0,
    error: null,
    roots: []
};

export const useWorkspaceStore = defineStore('workspace', {
    state: () => ({
        meta: null,            // WorkspaceState | null（含 id / name / roots / projectId）
        roots: [],             // RootState[]（侧栏按根分组、逐根错误与截断）
        files: [],             // FileEntry[]（全部根合并索引，path 唯一）
        index: { ...EMPTY_INDEX },
        error: null,           // 全部根不可访问时的汇总错误
        // 同步读取 localStorage 镜像作为首帧状态，避免启动时主侧栏先以默认显示再被隐藏造成闪烁
        sidebarVisible: localStorage.getItem('editbox-show-sidebar') !== 'false',
        explorerFontSize: 13,   // 文件浏览器（主侧栏文件树）字号
        sidebarWidth: 260,      // 主侧栏宽度（px）
        projects: [],           // Project[]（含 exists / partial / missingRoots）
        recents: []             // RecentWorkspace[]（{ id, name, roots, kind, openedAt, missingRoots }）
    }),

    actions: {
        // ---------- 初始化 ----------
        async hydrate() {
            try {
                const settings = await window.editbox.settingsGetAll();
                this.sidebarVisible = settings.showSidebar !== false;
                localStorage.setItem('editbox-show-sidebar', String(this.sidebarVisible));
                this.explorerFontSize = parseInt(settings.explorerFontSize) || 13;
                this.sidebarWidth = Math.min(600, Math.max(180, parseInt(settings.sidebarWidth) || 260));
            } catch (error) {
                // 读取失败时保留 localStorage 镜像中的状态
            }
            await this.loadProjects();
        },

        bindEvents() {
            window.editbox.onWorkspaceChanged((meta) => {
                this.meta = meta || null;
                if (!meta) {
                    this.files = [];
                    this.roots = [];
                    this.index = { ...EMPTY_INDEX };
                    this.error = null;
                }
            });
            window.editbox.onWorkspaceIndexUpdated((snapshot) => {
                this.applyIndex(snapshot);
            });
        },

        applyIndex(snapshot) {
            if (!snapshot || typeof snapshot !== 'object') return;
            this.files = Array.isArray(snapshot.files) ? snapshot.files : [];
            this.roots = Array.isArray(snapshot.roots) ? snapshot.roots : [];
            this.index = {
                revision: Number(snapshot.revision) || 0,
                scanning: Boolean(snapshot.scanning),
                truncated: Boolean(snapshot.truncated),
                fileCount: Number(snapshot.fileCount) || this.files.length,
                dirCount: Number(snapshot.dirCount) || 0,
                error: snapshot.error || null,
                roots: this.roots
            };
            this.error = snapshot.error || null;
        },

        // 把当前主进程工作区状态同步给 editor store（活动上下文快照）
        syncActiveWorkspace() {
            const editor = useEditorStore();
            editor.setActiveWorkspace(this.meta ? {
                id: this.meta.id,
                name: this.meta.name,
                projectId: this.meta.projectId || null,
                roots: (this.meta.roots || []).map((item) => item.root)
            } : null);
        },

        // ---------- 打开 / 关闭 / 刷新 ----------
        async afterOpen(meta) {
            const editor = useEditorStore();
            let result = { switched: false, dirtyCount: 0 };
            try {
                result = await editor.switchContext('ws:' + meta.id);
            } catch (error) {
                // 上下文切换失败不应中断工作区打开
                console.error('[cb-editbox] 编辑上下文切换失败:', error.message);
            }
            this.meta = meta;
            this.files = [];
            this.roots = [];
            this.index = { ...EMPTY_INDEX, scanning: true };
            this.error = null;
            this.syncActiveWorkspace();
            const snapshot = await window.editbox.getWorkspaceIndex();
            if (snapshot) this.applyIndex(snapshot);
            if (result.dirtyCount > 0) {
                ElMessage.info(i18n.global.t('msg.contextSwitched', { count: result.dirtyCount }));
            }
        },

        async open(root) {
            const ret = await window.editbox.openWorkspace(root);
            if (!ret.ok) {
                ElMessage.error(i18n.global.t('msg.workspaceOpenFailed'));
                return ret;
            }
            await this.afterOpen(ret.meta);
            return ret;
        },

        async openRoots(roots, options = {}) {
            // IPC 使用结构化克隆，Vue 响应式 Proxy 不能被克隆：先把根集合转成纯字符串数组
            const ret = await window.editbox.openWorkspaceRoots({
                roots: Array.isArray(roots) ? roots.map((root) => String(root)) : [],
                ...options
            });
            if (!ret.ok) {
                ElMessage.error(i18n.global.t('msg.workspaceOpenFailed'));
                return ret;
            }
            await this.afterOpen(ret.meta);
            return ret;
        },

        async openRecent(id) {
            const entry = this.recents.find((item) => item.id === id);
            if (!entry) return { ok: false };
            const missing = entry.missingRoots || [];
            const roots = entry.roots.filter((root) => !missing.includes(root));
            if (roots.length === 0) {
                ElMessage.error(i18n.global.t('msg.workspaceOpenFailed'));
                return { ok: false };
            }
            return this.openRoots(roots, { id: entry.id, name: entry.name || null });
        },

        async openDialog() {
            const ret = await window.editbox.openWorkspaceDialog();
            if (!ret.ok) {
                if (!ret.canceled) ElMessage.error(i18n.global.t('msg.workspaceOpenFailed'));
                return ret;
            }
            await this.afterOpen(ret.meta);
            return ret;
        },

        async addFolderDialog() {
            const t = i18n.global.t;
            const ret = await window.editbox.addFolderToWorkspaceDialog();
            if (!ret.ok) {
                if (ret.canceled) return ret;
                if (ret.error === 'DUPLICATE_ROOT') ElMessage.info(t('msg.duplicateRoot'));
                else ElMessage.error(t('msg.addFolderFailed'));
                return ret;
            }
            this.meta = ret.meta;
            this.syncActiveWorkspace();
            await this.loadProjects();
            if (ret.nested) ElMessage.info(t('msg.nestedRoot'));
            return ret;
        },

        async removeFolder(root) {
            const t = i18n.global.t;
            if (!this.meta) return { ok: false };
            const target = (this.meta.roots || []).find((item) => item.root === root);
            const name = target ? target.name : root;
            const single = (this.meta.roots || []).length === 1;
            if (single) {
                const answer = await confirmBox(
                    t('msg.closeWorkspaceHint', { name }),
                    t('msg.closeWorkspaceTitle'),
                    {
                        confirmButtonText: t('btn.ok'),
                        cancelButtonText: t('btn.cancel'),
                        type: 'warning'
                    }
                ).catch(() => null);
                if (!answer) return { ok: false, canceled: true };
                return this.close();
            }
            const answer = await confirmBox(
                t('msg.removeRootHint', { name }),
                t('msg.removeRootTitle'),
                {
                    confirmButtonText: t('btn.ok'),
                    cancelButtonText: t('btn.cancel'),
                    type: 'warning'
                }
            ).catch(() => null);
            if (!answer) return { ok: false, canceled: true };
            const ret = await window.editbox.removeFolderFromWorkspace(root);
            if (!ret || !ret.ok) {
                ElMessage.error(t('msg.removeRootFailed'));
                return ret || { ok: false };
            }
            this.meta = ret.meta;
            this.syncActiveWorkspace();
            await this.loadProjects();
            return ret;
        },

        async close() {
            // 先清空工作区界面状态，确保无论上下文切换是否成功，侧栏都不会残留旧目录索引
            this.meta = null;
            this.files = [];
            this.roots = [];
            this.index = { ...EMPTY_INDEX };
            this.error = null;
            const editor = useEditorStore();
            let result = { switched: false, dirtyCount: 0 };
            try {
                result = await editor.switchContext('default');
            } finally {
                editor.setActiveWorkspace(null);
                await window.editbox.closeWorkspace();
            }
            if (result.dirtyCount > 0) {
                ElMessage.info(i18n.global.t('msg.contextSwitched', { count: result.dirtyCount }));
            }
            return { ok: true };
        },

        async refresh(root) {
            if (!this.meta) return { ok: false };
            return window.editbox.refreshWorkspace(root ? { root } : {});
        },

        async restoreWorkspace() {
            const editor = useEditorStore();
            const workspace = editor.contextWorkspace();
            if (!workspace || !Array.isArray(workspace.roots) || workspace.roots.length === 0) return;
            const ret = await window.editbox.openWorkspaceRoots({
                // IPC 使用结构化克隆，Vue 响应式 Proxy 不能被克隆：先转成纯字符串数组
                roots: workspace.roots.map((root) => String(root)),
                id: workspace.id,
                name: workspace.name,
                projectId: workspace.projectId
            });
            if (!ret.ok) {
                await editor.switchContext('default');
                editor.setActiveWorkspace(null);
                this.meta = null;
                this.files = [];
                this.roots = [];
                this.index = { ...EMPTY_INDEX };
                this.error = null;
                return;
            }
            this.meta = ret.meta;
            this.syncActiveWorkspace();
            const snapshot = await window.editbox.getWorkspaceIndex();
            if (snapshot) this.applyIndex(snapshot);
        },

        async setSidebarVisible(visible) {
            this.sidebarVisible = Boolean(visible);
            localStorage.setItem('editbox-show-sidebar', String(this.sidebarVisible));
            await window.editbox.settingsSet('showSidebar', this.sidebarVisible);
        },

        // ---------- 项目 ----------
        async loadProjects() {
            try {
                const ret = await window.editbox.projectList();
                this.projects = ret && Array.isArray(ret.items) ? ret.items : [];
            } catch (error) {
                this.projects = [];
            }
            try {
                const ret = await window.editbox.workspaceRecentGet();
                this.recents = Array.isArray(ret) ? ret : [];
            } catch (error) {
                this.recents = [];
            }
            return this.projects;
        },

        async saveCurrentAsProject() {
            const t = i18n.global.t;
            if (!this.meta) {
                ElMessage.warning(t('msg.projectNeedWorkspace'));
                return { ok: false };
            }
            const result = await promptBox(t('project.namePlaceholder'), t('project.saveTitle'), {
                confirmButtonText: t('btn.ok'),
                cancelButtonText: t('btn.cancel'),
                inputValue: this.meta.name || t('workspace.untitled'),
                inputValidator: (value) => {
                    const name = String(value || '').trim();
                    return name.length >= 1 && name.length <= 60;
                }
            }).catch(() => null);
            if (!result) return { ok: false, canceled: true };

            const ret = await window.editbox.projectSave({
                roots: (this.meta.roots || []).map((item) => item.root),
                name: String(result.value || '').trim()
            });
            if (!ret || !ret.ok) {
                ElMessage.warning(ret && ret.limit ? t('project.limit') : t('msg.projectSaveFailed'));
                return ret || { ok: false };
            }
            const state = await window.editbox.getWorkspaceState();
            this.meta = state && state.meta ? state.meta : this.meta;
            this.syncActiveWorkspace();
            await this.loadProjects();
            if (ret.created) ElMessage.success(t('project.saved', { name: ret.project.name }));
            else ElMessage.info(t('project.alreadySaved', { name: ret.project.name }));
            return ret;
        },

        async openProject(project) {
            const t = i18n.global.t;
            const ret = await window.editbox.projectOpen({ id: project.id });
            if (!ret || !ret.ok) {
                if (ret && ret.missing) {
                    const missingPath = (project.roots && project.roots[0]) || project.root || '';
                    const answer = await confirmBox(
                        t('project.missingHint', { path: missingPath }),
                        t('project.missing'),
                        {
                            confirmButtonText: t('btn.ok'),
                            cancelButtonText: t('btn.cancel'),
                            type: 'warning'
                        }
                    ).catch(() => null);
                    if (answer) await this.removeProject(project.id, { skipConfirm: true });
                }
                return ret || { ok: false };
            }
            const missing = ret.missingRoots || [];
            const roots = (ret.roots || []).filter((root) => !missing.includes(root));
            if (roots.length === 0) {
                ElMessage.error(t('msg.workspaceOpenFailed'));
                return { ok: false };
            }
            if (missing.length > 0) ElMessage.info(t('msg.projectPartialRoots', { count: missing.length }));
            const opened = await this.openRoots(roots, {
                id: ret.workspaceId || undefined,
                name: ret.project.name,
                projectId: ret.project.id
            });
            await this.loadProjects();
            return opened;
        },

        async removeRecent(id) {
            await window.editbox.workspaceRecentRemove(id);
            await this.loadProjects();
            return { ok: true };
        },

        async removeProject(id, { skipConfirm = false } = {}) {
            const t = i18n.global.t;
            const project = this.projects.find((item) => item.id === id);
            if (!project) return { ok: false };
            if (!skipConfirm) {
                const answer = await confirmBox(
                    t('project.removeHint'),
                    t('project.removeTitle', { name: project.name }),
                    {
                        confirmButtonText: t('btn.ok'),
                        cancelButtonText: t('btn.cancel'),
                        type: 'warning'
                    }
                ).catch(() => null);
                if (!answer) return { ok: false, canceled: true };
            }
            const ret = await window.editbox.projectRemove({ id });
            await this.loadProjects();
            return ret || { ok: false };
        },

        async renameProject(id) {
            const t = i18n.global.t;
            const project = this.projects.find((item) => item.id === id);
            if (!project) return { ok: false };
            const result = await promptBox(t('project.nameLabel'), t('project.renameTitle'), {
                confirmButtonText: t('btn.ok'),
                cancelButtonText: t('btn.cancel'),
                inputValue: project.name,
                inputValidator: (value) => {
                    const name = String(value || '').trim();
                    return name.length >= 1 && name.length <= 60;
                }
            }).catch(() => null);
            if (!result) return { ok: false, canceled: true };
            const ret = await window.editbox.projectRename({
                id,
                name: String(result.value || '').trim()
            });
            await this.loadProjects();
            return ret || { ok: false };
        }
    }
});
