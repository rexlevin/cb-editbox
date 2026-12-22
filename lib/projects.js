/**
 * cb-editbox/lib/projects.js — 项目（保存的工作区根集合）存储
 *
 * 项目 = 用户显式保存的根目录集合（单根或多根），不记录打开的文件、标签顺序或窗口布局。
 * 持久化：canbox-core store 名为 projects，键为 items（Project[]，上限 200）。
 * workspaceId 记录该项目上次打开的工作区 id，用于重开项目时复用编辑上下文。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PROJECT_LIMIT = 200;
const NAME_MAX = 60;

function toPosix(value) {
    return String(value).replace(/\\/g, '/');
}

function normalizeName(name, fallback) {
    const raw = name === undefined || name === null ? '' : String(name);
    const value = raw.trim();
    return (value || String(fallback || '')).slice(0, NAME_MAX);
}

function normalizeRoots(value) {
    const list = Array.isArray(value) ? value : (typeof value === 'string' && value ? [value] : []);
    const roots = [];
    for (const item of list) {
        if (typeof item !== 'string' || !item.trim()) continue;
        const normalized = toPosix(path.resolve(item));
        if (!roots.includes(normalized)) roots.push(normalized);
    }
    return roots;
}

function rootsOf(project) {
    return normalizeRoots(project.roots && project.roots.length ? project.roots : project.root);
}

// 去重与判重统一按「排序后的根集合」
function rootsKey(roots) {
    return roots.slice().sort().join('\n');
}

function isDirectory(root) {
    try {
        return fs.statSync(root).isDirectory();
    } catch (err) {
        return false;
    }
}

function createProjects(getStore) {
    function read() {
        const items = getStore().get('items');
        return Array.isArray(items) ? items : [];
    }

    function write(items) {
        getStore().set('items', items);
    }

    function sortItems(items) {
        return items.slice().sort((a, b) => {
            const lastA = Number(a.lastOpenedAt) || 0;
            const lastB = Number(b.lastOpenedAt) || 0;
            if (lastA !== lastB) return lastB - lastA;
            return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
        });
    }

    function toPublic(project) {
        const roots = rootsOf(project);
        const missingRoots = roots.filter((root) => !isDirectory(root));
        const available = roots.length - missingRoots.length;
        return {
            id: project.id,
            name: project.name,
            roots,
            root: roots[0] || '',
            workspaceId: project.workspaceId || null,
            createdAt: project.createdAt,
            lastOpenedAt: project.lastOpenedAt || null,
            exists: roots.length > 0 && available === roots.length,
            partial: available > 0 && available < roots.length,
            missingRoots
        };
    }

    function list() {
        const items = sortItems(read()).map((project) => toPublic(project));
        return { ok: true, items };
    }

    function save({ roots, name, workspaceId } = {}) {
        const normalized = normalizeRoots(roots);
        if (normalized.length === 0) return { ok: false, error: 'INVALID_ROOT' };
        for (const root of normalized) {
            let stat = null;
            try {
                stat = fs.statSync(root);
            } catch (err) {
                return { ok: false, error: 'NOT_FOUND', root };
            }
            if (!stat.isDirectory()) return { ok: false, error: 'NOT_DIRECTORY', root };
        }

        const items = read();
        const key = rootsKey(normalized);
        const existing = items.find((project) => rootsKey(rootsOf(project)) === key);
        if (existing) {
            if (workspaceId && !existing.workspaceId) {
                existing.workspaceId = workspaceId;
                write(items);
            }
            return { ok: true, project: toPublic(existing), created: false };
        }
        if (items.length >= PROJECT_LIMIT) return { ok: false, limit: true };

        const project = {
            id: crypto.randomUUID(),
            name: normalizeName(name, path.basename(normalized[0])),
            roots: normalized,
            root: normalized[0],
            workspaceId: workspaceId || null,
            createdAt: Date.now(),
            lastOpenedAt: null
        };
        items.push(project);
        write(items);
        return { ok: true, project: toPublic(project), created: true };
    }

    function open(id) {
        const items = read();
        const project = items.find((item) => item.id === id);
        if (!project) return { ok: false, error: 'NOT_FOUND' };
        const detail = toPublic(project);
        if (!detail.exists && !detail.partial) {
            return { ok: false, missing: true, project: detail };
        }
        project.lastOpenedAt = Date.now();
        write(items);
        return {
            ok: true,
            roots: detail.roots,
            missingRoots: detail.missingRoots,
            workspaceId: detail.workspaceId,
            project: { ...detail, lastOpenedAt: project.lastOpenedAt }
        };
    }

    function remove(id) {
        const items = read();
        const next = items.filter((item) => item.id !== id);
        if (next.length === items.length) return { ok: false, error: 'NOT_FOUND' };
        write(next);
        return { ok: true };
    }

    function rename(id, name) {
        const nextName = normalizeName(name, '');
        if (!nextName) return { ok: false, error: 'INVALID_NAME' };
        const items = read();
        const project = items.find((item) => item.id === id);
        if (!project) return { ok: false, error: 'NOT_FOUND' };
        project.name = nextName;
        write(items);
        return { ok: true, project: toPublic(project) };
    }

    function setWorkspaceId(id, workspaceId) {
        const items = read();
        const project = items.find((item) => item.id === id);
        if (!project) return { ok: false, error: 'NOT_FOUND' };
        project.workspaceId = workspaceId || null;
        write(items);
        return { ok: true, project: toPublic(project) };
    }

    // 按「排序后的根集合」找项目；用于判断当前工作区是否仍与关联项目一致
    function matchProject(roots) {
        const key = rootsKey(normalizeRoots(roots));
        const project = read().find((item) => rootsKey(rootsOf(item)) === key);
        if (!project) return null;
        return { id: project.id, name: project.name };
    }

    return { list, save, open, remove, rename, setWorkspaceId, matchProject };
}

module.exports = { createProjects, PROJECT_LIMIT, NAME_MAX };
