/**
 * cb-editbox — 主进程入口
 *
 * 标准 Electron APP，通过 canbox-core 注入启动：
 *   electron -r canbox-core/injection.js cb-editbox/
 *
 * 职责：窗口与缩放、文件读写（编码探测/EOL 统计/有损检测）、外部修改监视、
 * 未保存备份与会话持久化、脏文档关闭拦截协议。
 */
const { app, BrowserWindow, Menu, ipcMain, dialog, shell, net, protocol } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { detectEncoding, decode, encodeWithLossyCheck, bomBuffer } = require('./lib/encoding');
const { analyzeEol, convertEol, normalizeLf } = require('./lib/eol');
const watcher = require('./lib/watcher');
const { listFonts } = require('./lib/fonts');
const { createWorkspaceManager } = require('./lib/workspace');
const { createProjects } = require('./lib/projects');
const taskbar = require('./lib/taskbar');

// 在窗口创建前设置 AppUserModelID，保证任务栏分组与固定项能关联到本 APP。
// 该 API 仅 Windows 有效（canbox-core/env.js 已按 appId 设置过，这里用于不经 injection 直接启动的场景），
// 非 Windows 平台显式跳过，避免依赖“其它平台为 no-op”这一实现细节。
if (process.platform === 'win32') {
    app.setAppUserModelId(taskbar.appUserModelId());
}

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const EOL_KEYS = ['crlf', 'lf', 'cr'];

// 本地图片协议：渲染进程把 Markdown 中的相对路径解析为绝对路径后，
// 通过 editbox-media://local/?p=<encodeURIComponent(path)> 交给主进程读取。
// （http://localhost:5181 页面无法直接加载 file:// 资源）
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico', '.avif']);
protocol.registerSchemesAsPrivileged([{
    scheme: 'editbox-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true }
}]);

let mainWindow = null;
let forceClose = false;
// 退出可靠性：前端是否已注册关闭确认监听
let rendererExitReady = false;

// ---------------------------------------------------------------------------
// core 辅助
// ---------------------------------------------------------------------------
function corePath() {
    return global.__CANBOX_CORE_PATH__;
}

function usersDataPath() {
    return path.join(global.__CANBOX_ENV__.usersPath, 'data');
}

function getStore(name) {
    const store = require(path.join(corePath(), 'lib', 'store'));
    return store.getStore(global.__CANBOX_ENV__.appId, name, usersDataPath());
}

function backupDir() {
    return path.join(usersDataPath(), global.__CANBOX_ENV__.appId, 'backup');
}

// 向主窗口广播事件（统一入口；窗口未就绪或已销毁时静默丢弃）
function sendToMain(channel, payload) {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(channel, payload);
    }
}

const projects = createProjects(() => getStore('projects'));

const workspaceManager = createWorkspaceManager({
    onChanged: () => {
        rebuildMenu();
        sendToMain('editbox.workspaceChanged', workspaceManager.getMeta());
    },
    onIndexUpdated: (snapshot) => {
        sendToMain('editbox.workspaceIndexUpdated', snapshot);
    }
});

// ---------------------------------------------------------------------------
// 最近打开文件（canbox-core store，上限 10 条）
// ---------------------------------------------------------------------------
const RECENT_LIMIT = 10;

// 读取时过滤已从磁盘移除的文件并去重
function readRecentFiles() {
    try {
        const list = getStore('recent').get('files');
        if (!Array.isArray(list)) return [];
        const seen = new Set();
        const valid = list.filter((p) => {
            if (typeof p !== 'string' || seen.has(p) || !fs.existsSync(p)) return false;
            seen.add(p);
            return true;
        }).slice(0, RECENT_LIMIT);
        // 已从磁盘移除的条目从存储中一并清理
        if (valid.length !== list.length) writeRecentFiles(valid);
        return valid;
    } catch (error) {
        return [];
    }
}

function writeRecentFiles(list) {
    try {
        getStore('recent').set('files', list.slice(0, RECENT_LIMIT));
    } catch (error) { /* ignore */ }
}

function addRecentFile(filePath) {
    if (typeof filePath !== 'string' || !fs.existsSync(filePath)) return;
    const list = readRecentFiles().filter(p => p !== filePath);
    list.unshift(filePath);
    writeRecentFiles(list);
    rebuildMenu();
}

function removeRecentFile(filePath) {
    writeRecentFiles(readRecentFiles().filter(p => p !== filePath));
    rebuildMenu();
}

function clearRecentFiles() {
    writeRecentFiles([]);
    rebuildMenu();
}

// ---------------------------------------------------------------------------
// 最近工作区（canbox-core store workspace，上限 10）
// ---------------------------------------------------------------------------
const WORKSPACE_RECENT_LIMIT = 10;

function normalizeWorkspaceRoot(root) {
    return String(root).replace(/\\/g, '/');
}

// 读取时过滤已失效目录并去重；失效条目从存储中一并清理
function readRecentWorkspaces() {
    try {
        const list = getStore('workspace').get('recent');
        if (!Array.isArray(list)) return [];
        const seen = new Set();
        const valid = list.filter((root) => {
            if (typeof root !== 'string' || seen.has(root)) return false;
            try {
                if (!fs.statSync(root).isDirectory()) return false;
            } catch (error) {
                return false;
            }
            seen.add(root);
            return true;
        }).slice(0, WORKSPACE_RECENT_LIMIT);
        if (valid.length !== list.length) writeRecentWorkspaces(valid);
        return valid;
    } catch (error) {
        return [];
    }
}

function writeRecentWorkspaces(list) {
    try {
        getStore('workspace').set('recent', list.slice(0, WORKSPACE_RECENT_LIMIT));
    } catch (error) { /* ignore */ }
}

function addRecentWorkspace(root) {
    const normalized = normalizeWorkspaceRoot(root);
    const list = readRecentWorkspaces().filter(item => item !== normalized);
    list.unshift(normalized);
    writeRecentWorkspaces(list);
    rebuildMenu();
}

function removeRecentWorkspace(root) {
    const normalized = normalizeWorkspaceRoot(root);
    writeRecentWorkspaces(readRecentWorkspaces().filter(item => item !== normalized));
    rebuildMenu();
}

function clearRecentWorkspaces() {
    writeRecentWorkspaces([]);
    rebuildMenu();
}

// ---------------------------------------------------------------------------
// IPC: 文件
// ---------------------------------------------------------------------------
ipcMain.handle('editbox.openFileDialog', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
        properties: ['openFile', 'multiSelections']
    });
    return result.canceled ? [] : result.filePaths;
});

ipcMain.handle('editbox.saveFileDialog', async (_e, defaultPath) => {
    const result = await dialog.showSaveDialog(mainWindow, {
        defaultPath: defaultPath || undefined
    });
    return result.canceled ? null : result.filePath;
});

/**
 * 读文件：探测编码、统计 EOL、归一为 \n 返回
 * @returns {object} { ok, content, encoding, hasBom, eol:{dominant,mixed,counts},
 *                     mtimeMs, size, error?, tooLarge? }
 */
ipcMain.handle('editbox.readFile', (_e, filePath) => {
    try {
        const stat = fs.statSync(filePath);
        if (stat.size > MAX_FILE_SIZE) {
            return { ok: false, tooLarge: true, error: 'FILE_TOO_LARGE' };
        }
        const buf = fs.readFileSync(filePath);
        const { encoding, hasBom } = detectEncoding(buf);
        const rawText = decode(buf, encoding);
        const eolInfo = analyzeEol(rawText);
        workspaceManager.upsert(filePath);
        return {
            ok: true,
            content: normalizeLf(rawText),
            encoding,
            hasBom,
            eol: {
                dominant: eolInfo.dominant || 'lf',
                mixed: eolInfo.mixed,
                counts: eolInfo.counts
            },
            mtimeMs: stat.mtimeMs,
            size: stat.size
        };
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

ipcMain.handle('editbox.readFileBackup', (_e, backupId) => {
    try {
        const p = path.join(backupDir(), backupId + '.txt');
        return { ok: true, content: normalizeLf(fs.readFileSync(p, 'utf-8')) };
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

// 写入流程（writeFile 与 writeFileForceUtf8 共用）
// steps: 校验 eol 白名单 → 有损检测 → 写盘 → 刷新 watcher 基线
function doWriteFile(filePath, content, encoding, hasBom, eol) {
    const targetEol = EOL_KEYS.includes(eol) ? eol : 'lf';
    const outText = convertEol(content, targetEol);
    const { buffer, lossy } = encodeWithLossyCheck(outText, encoding);
    if (lossy) return { ok: false, lossy: true };
    const bom = bomBuffer(encoding, hasBom);
    const finalBuf = bom ? Buffer.concat([bom, buffer]) : buffer;
    fs.writeFileSync(filePath, finalBuf);
    const stat = fs.statSync(filePath);
    watcher.updateBaseline(filePath, { mtimeMs: stat.mtimeMs, size: stat.size });
    workspaceManager.upsert(filePath);
    return { ok: true, mtimeMs: stat.mtimeMs, size: stat.size };
}

ipcMain.handle('editbox.writeFile', (_e, payload) => {
    const { path: filePath, content, encoding, hasBom, eol } = payload;
    try {
        return doWriteFile(filePath, content, encoding, Boolean(hasBom), eol);
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

ipcMain.handle('editbox.writeFileForceUtf8', (_e, payload) => {
    const { path: filePath, content, eol } = payload;
    try {
        return doWriteFile(filePath, content, 'utf-8', false, eol);
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

ipcMain.handle('editbox.revealFile', (_e, filePath) => {
    shell.showItemInFolder(filePath);
    return { success: true };
});

// Markdown 链接：Ctrl+Click 在系统浏览器中打开（仅放行 http/https/mailto）
ipcMain.handle('editbox.openExternal', (_e, url) => {
    try {
        const parsed = new URL(String(url));
        if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return { ok: false };
        shell.openExternal(parsed.toString());
        return { ok: true };
    } catch (error) {
        return { ok: false };
    }
});

// ---------------------------------------------------------------------------
// IPC: 最近打开文件
// ---------------------------------------------------------------------------
ipcMain.handle('editbox.recentGet', () => readRecentFiles());

ipcMain.handle('editbox.recentAdd', (_e, filePath) => {
    addRecentFile(filePath);
    return { ok: true };
});

ipcMain.handle('editbox.recentRemove', (_e, filePath) => {
    removeRecentFile(filePath);
    return { ok: true };
});

ipcMain.handle('editbox.watchRegister', (_e, filePath, mtimeMs, size) => {
    const send = (channel, payload) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(channel, payload);
        }
    };
    try {
        watcher.watchFile(filePath, { mtimeMs, size }, (changedPath, stat) => {
            send('editbox.fileExternalChanged', { path: changedPath, stat });
        }, (deletedPath) => {
            send('editbox.fileDeleted', { path: deletedPath });
        });
    } catch (error) {
        // 监视不可用（如 inotify 名额耗尽）不应中断渲染进程的打开/恢复流程
        console.warn('watchRegister failed:', filePath, error && error.message);
        return { ok: false };
    }
    return { ok: true };
});

ipcMain.handle('editbox.watchUnregister', (_e, filePath) => {
    watcher.unwatchFile(filePath);
    return { ok: true };
});

// ---------------------------------------------------------------------------
// IPC: 备份
// ---------------------------------------------------------------------------
ipcMain.handle('editbox.saveBackup', (_e, payload) => {
    const { path: filePath, content } = payload;
    try {
        const dir = backupDir();
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const backupId = crypto.randomUUID();
        fs.writeFileSync(path.join(dir, backupId + '.txt'), normalizeLf(content), 'utf-8');
        // 清理同名文件的旧备份（path 为 null 的未命名文档按 content 无旧档，不清理）
        if (filePath) {
            for (const name of fs.readdirSync(dir)) {
                if (!name.endsWith('.txt')) continue;
                const metaPath = path.join(dir, name + '.meta');
                if (!fs.existsSync(metaPath)) continue;
                if (fs.readFileSync(metaPath, 'utf-8') === filePath && name !== backupId + '.txt') {
                    fs.unlinkSync(path.join(dir, name));
                    fs.unlinkSync(metaPath);
                }
            }
        }
        if (filePath) {
            fs.writeFileSync(path.join(dir, backupId + '.txt.meta'), filePath, 'utf-8');
        }
        return { ok: true, backupId };
    } catch (error) {
        return { ok: false, error: error.message };
    }
});

// ---------------------------------------------------------------------------
// IPC: 会话
// ---------------------------------------------------------------------------
ipcMain.handle('editbox.sessionGet', () => {
    const sessionStore = getStore('session');
    let contexts = sessionStore.get('contexts');
    if (!contexts || typeof contexts !== 'object') {
        // 旧版会话迁移：tabs / activeIndex → contexts.default
        const legacyTabs = sessionStore.get('tabs');
        const legacyActiveIndex = sessionStore.get('activeIndex') || 0;
        contexts = {
            default: {
                key: 'default',
                root: null,
                tabs: Array.isArray(legacyTabs) ? legacyTabs : [],
                activeIndex: Number(legacyActiveIndex) || 0,
                updatedAt: Date.now()
            }
        };
        sessionStore.set('contexts', contexts);
        sessionStore.set('activeContext', 'default');
        sessionStore.delete('tabs');
        sessionStore.delete('activeIndex');
    }
    return {
        cleanShutdown: sessionStore.get('cleanShutdown'),
        activeContext: sessionStore.get('activeContext') || 'default',
        workspaceRoot: sessionStore.get('workspaceRoot') || null,
        contexts
    };
});

ipcMain.handle('editbox.sessionUpdate', (_e, payload) => {
    const sessionStore = getStore('session');
    const data = payload && typeof payload === 'object' ? payload : {};
    const contexts = data.contexts && typeof data.contexts === 'object' ? data.contexts : {};
    sessionStore.set('contexts', contexts);
    sessionStore.set('activeContext',
        typeof data.activeContext === 'string' && data.activeContext ? data.activeContext : 'default');
    sessionStore.set('workspaceRoot',
        typeof data.workspaceRoot === 'string' && data.workspaceRoot ? data.workspaceRoot : null);
    return { ok: true };
});

// ---------------------------------------------------------------------------
// IPC: 工作区
// ---------------------------------------------------------------------------
function openWorkspaceRoot(root) {
    const ret = workspaceManager.open(root);
    if (!ret.ok) return ret;
    addRecentWorkspace(ret.meta.root);
    return ret;
}

ipcMain.handle('editbox.workspaceOpenDialog', async () => {
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
    return openWorkspaceRoot(result.filePaths[0]);
});

ipcMain.handle('editbox.workspaceOpen', (_e, root) => openWorkspaceRoot(root));

ipcMain.handle('editbox.workspaceClose', () => {
    workspaceManager.close();
    return { ok: true };
});

ipcMain.handle('editbox.workspaceState', () => workspaceManager.getState());

ipcMain.handle('editbox.workspaceIndex', () => workspaceManager.getIndex());

ipcMain.handle('editbox.workspaceRefresh', () => {
    workspaceManager.refresh();
    return { ok: true };
});

ipcMain.handle('editbox.workspaceRecentGet', () => readRecentWorkspaces());

ipcMain.handle('editbox.workspaceRecentRemove', (_e, root) => {
    removeRecentWorkspace(root);
    return { ok: true };
});

ipcMain.handle('editbox.workspaceRecentClear', () => {
    clearRecentWorkspaces();
    return { ok: true };
});

// ---------------------------------------------------------------------------
// IPC: 项目
// ---------------------------------------------------------------------------
ipcMain.handle('editbox.projectList', () => projects.list());

ipcMain.handle('editbox.projectSave', (_e, payload) => {
    const data = payload && typeof payload === 'object' ? payload : {};
    const meta = workspaceManager.getMeta();
    const root = data.root || (meta ? meta.root : null);
    return projects.save({ root, name: data.name });
});

ipcMain.handle('editbox.projectOpen', (_e, payload) => {
    const data = payload && typeof payload === 'object' ? payload : {};
    return projects.open(data.id);
});

ipcMain.handle('editbox.projectRemove', (_e, payload) => {
    const data = payload && typeof payload === 'object' ? payload : {};
    return projects.remove(data.id);
});

ipcMain.handle('editbox.projectRename', (_e, payload) => {
    const data = payload && typeof payload === 'object' ? payload : {};
    return projects.rename(data.id, data.name);
});

// ---------------------------------------------------------------------------
// IPC: 缩放 / 关闭
// ---------------------------------------------------------------------------
ipcMain.handle('editbox.zoomGet', () => {
    try {
        const level = getStore('settings').get('zoomLevel');
        return level !== undefined ? parseFloat(level) : 1;
    } catch (error) {
        return 1;
    }
});

ipcMain.handle('editbox.zoomSet', (_e, factor) => {
    const clamped = Math.max(0.5, Math.min(2.0, Number(factor) || 1));
    if (mainWindow) mainWindow.webContents.setZoomFactor(clamped);
    try {
        getStore('settings').set('zoomLevel', clamped);
    } catch (error) { /* 持久化失败不阻断缩放 */ }
    // 通知主窗口状态栏实时跟随（含设置窗口滑杆等其它来源）
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('editbox.zoomChanged', clamped);
    }
    return clamped;
});

ipcMain.on('editbox.closeHandlerReady', (event) => {
    if (mainWindow && event.sender === mainWindow.webContents) rendererExitReady = true;
});

ipcMain.handle('editbox.performClose', (event) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
        return { ok: false };
    }
    // 正常关闭：保留会话中仍引用的备份（未命名脏文档下次恢复），清理孤儿备份，写 cleanShutdown
    try {
        const sessionStore = getStore('session');
        const contexts = sessionStore.get('contexts');
        const keep = new Set();
        if (contexts && typeof contexts === 'object') {
            for (const key of Object.keys(contexts)) {
                const snapshot = contexts[key];
                const tabs = snapshot && Array.isArray(snapshot.tabs) ? snapshot.tabs : [];
                for (const tab of tabs) {
                    if (tab && tab.backupId) keep.add(tab.backupId);
                }
            }
        }
        const dir = backupDir();
        if (fs.existsSync(dir)) {
            for (const name of fs.readdirSync(dir)) {
                if (!name.endsWith('.txt')) continue;
                const id = name.slice(0, -4);
                if (!keep.has(id)) {
                    fs.unlinkSync(path.join(dir, name));
                    const meta = path.join(dir, name + '.meta');
                    if (fs.existsSync(meta)) fs.unlinkSync(meta);
                }
            }
        }
        sessionStore.set('cleanShutdown', true);
    } catch (error) {
        console.error('[cb-editbox] 退出清理失败:', error.message);
    }
    forceClose = true;
    if (mainWindow) mainWindow.close();
    return { ok: true };
});

// ---------------------------------------------------------------------------
// IPC: 设置（独立窗口 + 通用键值）
// ---------------------------------------------------------------------------
ipcMain.handle('editbox.settingsGetAll', () => {
    try {
        return getStore('settings').store || {};
    } catch (error) {
        return {};
    }
});

ipcMain.handle('editbox.settingsSet', (_e, key, value) => {
    try {
        getStore('settings').set(key, value);
        // 语言变更与侧栏显隐：即时重建原生菜单（无需重启）
        if (key === 'localeMode' || key === 'showSidebar') rebuildMenu();
        // 通知主窗口应用设置（字体/换行/行号/主题等）
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('editbox.settingApplied', key, value);
        }
    } catch (error) { /* ignore */ }
    return { ok: true };
});

let settingsWindow = null;

function createSettingsWindow() {
    if (settingsWindow && !settingsWindow.isDestroyed()) {
        settingsWindow.focus();
        return;
    }
    settingsWindow = new BrowserWindow({
        width: 720,
        height: 520,
        minWidth: 560,
        minHeight: 420,
        title: `EditBox - ${resolveLocale() === 'zh-CN' ? '设置' : 'Settings'}`,
        icon: path.join(__dirname, 'public', 'logo.png'),
        parent: mainWindow || undefined,
        autoHideMenuBar: true,
        // 首帧渲染完成后再显示，避免先闪出英文标题/空白内容
        show: false,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false
        }
    });
    // 设置窗口无原生菜单（见 rebuildMenu，每次重建菜单后都要重新移除）
    settingsWindow.removeMenu();
    settingsWindow.setMenuBarVisibility(false);
    const isDev = process.env.NODE_ENV === 'development';
    if (isDev) {
        settingsWindow.loadURL('http://localhost:5181/#/settings');
    } else {
        settingsWindow.loadFile(path.join(__dirname, 'build', 'index.html'), { hash: '/settings' });
    }
    settingsWindow.once('ready-to-show', () => {
        if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.show();
    });
    // 兜底：加载失败时也要显示窗口，避免设置入口点了没反应
    settingsWindow.webContents.on('did-fail-load', (_event, _code, _desc, _url, isMainFrame) => {
        if (isMainFrame && settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.show();
    });
    settingsWindow.on('closed', () => { settingsWindow = null; });
}

ipcMain.handle('editbox.openSettings', () => {
    createSettingsWindow();
    return { ok: true };
});

ipcMain.handle('editbox.closeSettings', () => {
    if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close();
    return { ok: true };
});

ipcMain.handle('editbox.listFonts', async () => {
    try {
        return await listFonts();
    } catch (error) {
        console.error('[cb-editbox] 字体枚举失败:', error.message);
        return [];
    }
});

// ---------------------------------------------------------------------------
// 窗口
// ---------------------------------------------------------------------------
function isBoundsOnScreen(bounds) {
    const { screen } = require('electron');
    const displays = screen.getAllDisplays();
    return displays.some(display => {
        const wa = display.workArea;
        const overlapX = Math.min(bounds.x + bounds.width, wa.x + wa.width) - Math.max(bounds.x, wa.x);
        const overlapY = Math.min(bounds.y + bounds.height, wa.y + wa.height) - Math.max(bounds.y, wa.y);
        return overlapX > 0 && overlapY > 0;
    });
}

// 启动时应用已保存的缩放比例（需在内容加载后应用，否则可能被导航重置）
function applySavedZoom() {
    try {
        const level = parseFloat(getStore('settings').get('zoomLevel'));
        if (!Number.isNaN(level) && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.setZoomFactor(Math.max(0.5, Math.min(2.0, level)));
        }
    } catch (error) { /* 读取失败保持默认缩放 */ }
}

function createWindow() {
    const winStateStore = getStore('winState');
    const savedBounds = winStateStore.get('bounds');
    const valid = savedBounds && isBoundsOnScreen(savedBounds);

    mainWindow = new BrowserWindow({
        width: valid ? savedBounds.width : 1100,
        height: valid ? savedBounds.height : 750,
        x: valid ? savedBounds.x : undefined,
        y: valid ? savedBounds.y : undefined,
        minWidth: 760,
        minHeight: 540,
        resizable: true,
        // 首帧渲染完成后再显示窗口，避免窗口已出现但内容区白屏
        show: false,
        title: 'EditBox',
        icon: path.join(__dirname, 'public', 'logo.png'),
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false
        }
    });

    const isDev = process.env.NODE_ENV === 'development';
    if (isDev) {
        mainWindow.loadURL('http://localhost:5181');
        mainWindow.webContents.on('did-finish-load', () => {
            mainWindow.webContents.openDevTools({ mode: 'detach' });
        });
    } else {
        mainWindow.loadFile(path.join(__dirname, 'build', 'index.html'));
    }
    mainWindow.webContents.on('did-finish-load', applySavedZoom);

    // 首帧渲染完成后再显示窗口，避免窗口已出现但内容区白屏
    mainWindow.once('ready-to-show', () => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
    });

    // 兜底：页面加载失败（开发服务器未启动/构建产物缺失）时 ready-to-show 可能不触发，
    // 也要把窗口显示出来，避免应用看起来没有启动
    mainWindow.webContents.on('did-fail-load', (_event, _code, _desc, _url, isMainFrame) => {
        if (isMainFrame && mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
    });

    // 退出可靠性：每次建窗都视为前端尚未就绪
    rendererExitReady = false;
    forceClose = false;
    mainWindow.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) rendererExitReady = false;
    });
    mainWindow.webContents.on('did-fail-load', (_event, _code, _desc, _url, isMainFrame) => {
        if (isMainFrame) rendererExitReady = false;
    });
    mainWindow.webContents.on('render-process-gone', () => {
        rendererExitReady = false;
    });

    // 启动即标记"非正常关闭"：本进程内未走到 performClose 就消失 = 崩溃/被杀
    const sessionStore = getStore('session');
    sessionStore.set('cleanShutdown', false);

    // 关闭拦截协议：前端就绪时由渲染进程确认，确认后调 performClose；
    // 前端不可用（白屏 / 加载失败 / 崩溃）时直接放行，避免窗口无法关闭。
    mainWindow.on('close', (event) => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        winStateStore.set('bounds', mainWindow.getBounds());
        if (forceClose) return;
        if (!rendererExitReady || mainWindow.webContents.isCrashed()) {
            forceClose = true;
            return;
        }
        event.preventDefault();
        mainWindow.webContents.send('editbox.requestClose');
    });

    // 缩放快捷键已由原生菜单 accelerator（CmdOrCtrl+=/-/0）接管
}

// ---------------------------------------------------------------------------
// 原生菜单（File/Edit/Search/View/Language/Options/Help）
// ---------------------------------------------------------------------------
const LANGUAGES = [
    'Plain Text', 'JavaScript', 'TypeScript', 'HTML', 'CSS', 'JSON', 'Markdown',
    'Python', 'Go', 'Rust', 'Java', 'C', 'C++', 'C#', 'Shell', 'SQL',
    'YAML', 'XML', 'Vue', 'JSX', 'TSX', 'PHP', 'Ruby', 'Perl', 'Lua', 'R',
    'Dart', 'Kotlin', 'Swift', 'Dockerfile', 'Properties files', 'TOML'
];

function sendAction(action, payload) {
    return () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('editbox.menuAction', action, payload || null);
        }
    };
}

// Markdown 实时渲染开关：菜单点击与渲染进程快捷键共用
function setMarkdownPreview(enabled, syncMenu) {
    const value = !!enabled;
    try {
        getStore('settings').set('markdownLivePreview', value);
    } catch (error) { /* 持久化失败不阻断切换 */ }
    sendAction('view.markdownPreview', value)();
    if (syncMenu) rebuildMenu();
}

ipcMain.handle('editbox.toggleMarkdownPreview', () => {
    const current = getStore('settings').get('markdownLivePreview') !== false; // 默认开
    setMarkdownPreview(!current, true);
    return { ok: true, enabled: !current };
});

// 原生菜单文案（主进程独立维护，含 Alt 助记符 &；& 前字符显示为下划线，括号为字面量）
const MENU_I18N = {
    'zh-CN': {
        file: '文件(&F)(F)', edit: '编辑(&E)(E)', search: '搜索(&S)(S)', view: '视图(&V)(V)',
        language: '语言(&L)(L)', options: '选项(&O)(O)', help: '帮助(&H)(H)',
        new: '新建(&N)', open: '打开...(&O)', save: '保存(&S)', saveAs: '另存为...(&A)',
        recent: '最近打开(&E)', noRecent: '（无最近文件）', clearRecent: '清除最近记录',
        openFolder: '打开文件夹...(&D)', recentWorkspaces: '最近工作区(&W)',
        noRecentWorkspaces: '（无最近工作区）', clearRecentWorkspaces: '清除最近工作区',
        saveProject: '保存项目...(&P)', openProject: '打开项目...(&J)',
        closeWorkspace: '关闭工作区(&K)', sidebar: '主侧栏(&B)', explorer: '文件浏览器(&E)',
        reload: '重新载入(&R)', close: '关闭(&C)', closeOthers: '关闭其他(&T)', closeAll: '全部关闭(&L)',
        exit: '退出(&X)',
        undo: '撤销(&U)', redo: '重做(&R)', cut: '剪切(&T)', copy: '复制(&C)', paste: '粘贴(&P)',
        selectAll: '全选(&A)', spacesToTabs: '空格转 Tab', tabsToSpaces: 'Tab 转空格',
        lineOps: '行操作(&L)', duplicateLine: '复制行', joinLines: '合并行', splitLine: '拆分行',
        toUpperCase: '转为大写', toLowerCase: '转为小写', titleCase: '首字母大写',
        trimTrailingWhitespace: '去尾随空白', removeBlankLines: '整理空行',
        insertDateTime: '插入日期时间', overwriteMode: '切换改写模式(&I)',
        find: '查找...(&F)', replace: '替换...(&R)',
        zoomIn: '放大(&I)', zoomOut: '缩小(&O)', zoomReset: '重置缩放(&R)',
        wordWrap: '自动换行(&W)', lineNumbers: '显示行号(&L)',
        showWhitespace: '显示空白符(&P)', showEol: '显示换行符(&E)',
        showMinimap: '显示缩略图(&M)',
        markdownPreview: 'Markdown 实时渲染(&M)',
        settings: '设置...(&S)', about: '关于 EditBox(&A)'
    },
    'en-US': {
        file: 'File(&F)(F)', edit: 'Edit(&E)(E)', search: 'Search(&S)(S)', view: 'View(&V)(V)',
        language: 'Language(&L)(L)', options: 'Options(&O)(O)', help: 'Help(&H)(H)',
        new: 'New(&N)', open: 'Open...(&O)', save: 'Save(&S)', saveAs: 'Save As...(&A)',
        recent: 'Recent Files(&E)', noRecent: '(No Recent Files)', clearRecent: 'Clear Recent Files',
        openFolder: 'Open Folder...(&D)', recentWorkspaces: 'Recent Workspaces(&W)',
        noRecentWorkspaces: '(No Recent Workspaces)', clearRecentWorkspaces: 'Clear Recent Workspaces',
        saveProject: 'Save Project...(&P)', openProject: 'Open Project...(&J)',
        closeWorkspace: 'Close Workspace(&K)', sidebar: 'Primary Sidebar(&B)', explorer: 'Explorer(&E)',
        reload: 'Reload(&R)', close: 'Close(&C)', closeOthers: 'Close Others(&T)', closeAll: 'Close All(&L)',
        exit: 'Exit(&X)',
        undo: 'Undo(&U)', redo: 'Redo(&R)', cut: 'Cut(&T)', copy: 'Copy(&C)', paste: 'Paste(&P)',
        selectAll: 'Select All(&A)', spacesToTabs: 'Spaces to Tabs', tabsToSpaces: 'Tabs to Spaces',
        lineOps: 'Line Operations(&L)', duplicateLine: 'Duplicate Line', joinLines: 'Join Lines',
        splitLine: 'Split Line', toUpperCase: 'To Uppercase', toLowerCase: 'To Lowercase',
        titleCase: 'Title Case', trimTrailingWhitespace: 'Trim Trailing Whitespace',
        removeBlankLines: 'Compact Blank Lines', insertDateTime: 'Insert Date and Time',
        overwriteMode: 'Toggle Overwrite Mode(&I)',
        find: 'Find...(&F)', replace: 'Replace...(&R)',
        zoomIn: 'Zoom In(&I)', zoomOut: 'Zoom Out(&O)', zoomReset: 'Reset Zoom(&R)',
        wordWrap: 'Word Wrap(&W)', lineNumbers: 'Show Line Numbers(&L)',
        showWhitespace: 'Show Whitespace(&P)', showEol: 'Show Line Endings(&E)',
        showMinimap: 'Show Minimap(&M)',
        markdownPreview: 'Markdown Live Preview(&M)',
        settings: 'Settings...(&S)', about: 'About EditBox(&A)'
    }
};

// 解析当前界面语言：显式设置优先，system 跟随 app 语言
function resolveLocale() {
    let mode = 'system';
    try {
        mode = getStore('settings').get('localeMode') || 'system';
    } catch (error) { /* ignore */ }
    if (mode === 'zh-CN' || mode === 'en-US') return mode;
    return String(app.getLocale() || '').toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
}

// 语言分组（与 NotepadNext 一致）：先按名称（忽略大小写）排序，
// 再把首字母相同的连续项合并——仅一项时平铺，≥2 项时收入以该首字母命名的子菜单
function buildLanguageItems() {
    const names = [...LANGUAGES].sort((a, b) => {
        const x = a.toLowerCase();
        const y = b.toLowerCase();
        return x < y ? -1 : x > y ? 1 : 0;
    });
    const toItem = (name) => ({ label: name, click: sendAction('language.set', name) });
    const items = [];
    let i = 0;
    while (i < names.length) {
        const letter = names[i][0].toUpperCase();
        let j = i;
        while (j < names.length && names[j][0].toUpperCase() === letter) j += 1;
        const group = names.slice(i, j);
        if (group.length === 1) {
            items.push(toItem(group[0]));
        } else {
            items.push({ label: letter, submenu: group.map(toItem) });
        }
        i = j;
    }
    return items;
}

function buildRecentItems(M) {
    const files = readRecentFiles();
    if (files.length === 0) {
        return [{ label: M.noRecent, enabled: false }];
    }
    const items = files.map((filePath) => ({
        label: `${path.basename(filePath)}  —  ${filePath}`.replace(/&/g, '&&'),
        click: sendAction('file.openRecent', filePath)
    }));
    items.push({ type: 'separator' });
    items.push({ label: M.clearRecent, click: clearRecentFiles });
    return items;
}

function buildRecentWorkspaceItems(M) {
    const roots = readRecentWorkspaces();
    if (roots.length === 0) {
        return [{ label: M.noRecentWorkspaces, enabled: false }];
    }
    const items = roots.map((root) => ({
        label: `${path.basename(root)}  —  ${root}`.replace(/&/g, '&&'),
        click: sendAction('workspace.openRecent', root)
    }));
    items.push({ type: 'separator' });
    items.push({ label: M.clearRecentWorkspaces, click: clearRecentWorkspaces });
    return items;
}

function buildMenu() {
    const settings = getStore('settings');
    const wordWrap = settings.get('wordWrap') !== false; // 默认开
    const showSidebar = settings.get('showSidebar') !== false; // 默认开
    const hasWorkspace = Boolean(workspaceManager.getMeta());
    const lineNumbers = settings.get('lineNumbers') !== false; // 默认开
    const showWhitespace = settings.get('showWhitespace') === true;
    const showEol = settings.get('showEol') === true;
    const showMinimap = settings.get('showMinimap') === true;
    const markdownPreview = settings.get('markdownLivePreview') !== false; // 默认开
    const M = MENU_I18N[resolveLocale()];

    const template = [
        {
            label: M.file,
            submenu: [
                { label: M.new, accelerator: 'CmdOrCtrl+N', click: sendAction('file.new') },
                { label: M.open, accelerator: 'CmdOrCtrl+O', click: sendAction('file.open') },
                // 打开文件夹 = Ctrl+K, Ctrl+O（VS Code 一致）；Electron 菜单不支持序列键，由渲染进程和弦处理
                { label: M.openFolder, click: sendAction('workspace.openFolder') },
                { label: M.recent, submenu: buildRecentItems(M) },
                { label: M.recentWorkspaces, submenu: buildRecentWorkspaceItems(M) },
                { type: 'separator' },
                { label: M.saveProject, enabled: hasWorkspace, click: sendAction('workspace.saveProject') },
                { label: M.openProject, accelerator: 'Shift+Alt+P', click: sendAction('workspace.openProject') },
                { label: M.closeWorkspace, enabled: hasWorkspace, click: sendAction('workspace.close') },
                { type: 'separator' },
                { label: M.save, accelerator: 'CmdOrCtrl+S', click: sendAction('file.save') },
                { label: M.saveAs, accelerator: 'CmdOrCtrl+Shift+S', click: sendAction('file.saveAs') },
                { label: M.reload, click: sendAction('file.reload') },
                { type: 'separator' },
                { label: M.close, accelerator: 'CmdOrCtrl+W', click: sendAction('file.close') },
                { label: M.closeOthers, click: sendAction('file.closeOthers') },
                { label: M.closeAll, click: sendAction('file.closeAll') },
                { type: 'separator' },
                { label: M.exit, accelerator: 'CmdOrCtrl+Q', click: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close(); } }
            ]
        },
        {
            label: M.edit,
            submenu: [
                { label: M.undo, accelerator: 'CmdOrCtrl+Z', click: sendAction('edit.undo') },
                { label: M.redo, accelerator: 'CmdOrCtrl+Y', click: sendAction('edit.redo') },
                { type: 'separator' },
                { label: M.cut, accelerator: 'CmdOrCtrl+X', click: sendAction('edit.cut') },
                { label: M.copy, accelerator: 'CmdOrCtrl+C', click: sendAction('edit.copy') },
                { label: M.paste, accelerator: 'CmdOrCtrl+V', click: sendAction('edit.paste') },
                { type: 'separator' },
                { label: M.selectAll, accelerator: 'CmdOrCtrl+A', click: sendAction('edit.selectAll') },
                { type: 'separator' },
                {
                    label: M.lineOps,
                    submenu: [
                        { label: M.duplicateLine, click: sendAction('edit.duplicateLine') },
                        { label: M.joinLines, click: sendAction('edit.joinLines') },
                        { label: M.splitLine, click: sendAction('edit.splitLine') },
                        { type: 'separator' },
                        { label: M.toUpperCase, click: sendAction('edit.toUpperCase') },
                        { label: M.toLowerCase, click: sendAction('edit.toLowerCase') },
                        { label: M.titleCase, click: sendAction('edit.titleCase') },
                        { type: 'separator' },
                        { label: M.trimTrailingWhitespace, click: sendAction('edit.trimTrailingWhitespace') },
                        { label: M.removeBlankLines, click: sendAction('edit.removeBlankLines') },
                        { label: M.insertDateTime, click: sendAction('edit.insertDateTime') }
                    ]
                },
                { label: M.overwriteMode, click: sendAction('edit.toggleOverwrite') },
                { type: 'separator' },
                { label: M.spacesToTabs, click: sendAction('edit.spacesToTabs') },
                { label: M.tabsToSpaces, click: sendAction('edit.tabsToSpaces') }
            ]
        },
        {
            label: M.search,
            submenu: [
                { label: M.find, accelerator: 'CmdOrCtrl+F', click: sendAction('search.find') },
                { label: M.replace, accelerator: 'CmdOrCtrl+H', click: sendAction('search.replace') }
            ]
        },
        {
            label: M.view,
            submenu: [
                { label: M.zoomIn, accelerator: 'CmdOrCtrl+=', click: sendAction('view.zoomIn') },
                { label: M.zoomOut, accelerator: 'CmdOrCtrl+-', click: sendAction('view.zoomOut') },
                { label: M.zoomReset, accelerator: 'CmdOrCtrl+0', click: sendAction('view.zoomReset') },
                { label: M.explorer, accelerator: 'CmdOrCtrl+Shift+E', click: sendAction('view.explorer') },
                {
                    label: M.sidebar, type: 'checkbox', checked: showSidebar,
                    accelerator: 'Ctrl+B',
                    click: (item) => {
                        getStore('settings').set('showSidebar', item.checked);
                        sendAction('view.sidebar', item.checked)();
                    }
                },
                { type: 'separator' },
                {
                    label: M.wordWrap, type: 'checkbox', checked: wordWrap,
                    accelerator: 'Alt+Z',
                    click: (item) => {
                        getStore('settings').set('wordWrap', item.checked);
                        sendAction('view.wordWrap', item.checked)();
                    }
                },
                {
                    label: M.lineNumbers, type: 'checkbox', checked: lineNumbers,
                    click: (item) => {
                        getStore('settings').set('lineNumbers', item.checked);
                        sendAction('view.lineNumbers', item.checked)();
                    }
                },
                {
                    label: M.showWhitespace, type: 'checkbox', checked: showWhitespace,
                    click: (item) => {
                        getStore('settings').set('showWhitespace', item.checked);
                        sendAction('view.showWhitespace', item.checked)();
                    }
                },
                {
                    label: M.showEol, type: 'checkbox', checked: showEol,
                    click: (item) => {
                        getStore('settings').set('showEol', item.checked);
                        sendAction('view.showEol', item.checked)();
                    }
                },
                {
                    label: M.showMinimap, type: 'checkbox', checked: showMinimap,
                    click: (item) => {
                        getStore('settings').set('showMinimap', item.checked);
                        sendAction('view.showMinimap', item.checked)();
                    }
                },
                { type: 'separator' },
                {
                    // 快捷键由渲染进程的编辑器键位处理：
                    // CodeMirror 会 preventDefault，原生菜单加速键永远收不到，
                    // 因此这里不注册 accelerator，仅把快捷键显示在菜单文案里
                    label: `${M.markdownPreview}  ${process.platform === 'darwin' ? 'Cmd+Shift+V' : 'Ctrl+Shift+V'}`,
                    type: 'checkbox', checked: markdownPreview,
                    click: (item) => setMarkdownPreview(item.checked, false)
                }
            ]
        },
        {
            label: M.language,
            submenu: buildLanguageItems()
        },
        {
            label: M.options,
            submenu: [
                { label: M.settings, accelerator: 'CmdOrCtrl+,', click: sendAction('options.settings') }
            ]
        },
        {
            label: M.help,
            submenu: [
                { label: M.about, click: sendAction('help.about') }
            ]
        }
    ];

    return Menu.buildFromTemplate(template);
}

function rebuildMenu() {
    // setApplicationMenu 会把菜单应用到所有窗口，需重新移除设置窗口的菜单
    Menu.setApplicationMenu(buildMenu());
    if (settingsWindow && !settingsWindow.isDestroyed()) {
        settingsWindow.removeMenu();
        settingsWindow.setMenuBarVisibility(false);
    }
}

function registerMediaProtocol() {
    protocol.handle('editbox-media', async (request) => {
        try {
            const target = new URL(request.url).searchParams.get('p');
            if (!target) return new Response('Bad Request', { status: 400 });
            const filePath = path.resolve(target);
            if (!IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
                return new Response('Forbidden', { status: 403 });
            }
            const stat = fs.statSync(filePath);
            if (!stat.isFile()) return new Response('Not Found', { status: 404 });
            return await net.fetch(pathToFileURL(filePath).toString());
        } catch (error) {
            return new Response('Not Found', { status: 404 });
        }
    });
}

app.whenReady().then(() => {
    registerMediaProtocol();
    rebuildMenu();
    createWindow();
    // 确保任务栏固定项与进程 AppUserModelID 关联（Windows）
    taskbar.ensure();
});

app.on('window-all-closed', () => {
    app.quit();
});

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
    }
});
