import { isAndroidDownloadUrl } from './android-download.js';
import { app, BrowserWindow, protocol, shell } from 'electron';
import { createReadStream } from 'fs';
import { stat } from 'fs/promises';
import * as path from 'path';
import { Readable } from 'stream';
import { fileURLToPath } from 'url';
import isDev from 'electron-is-dev';
import { getAppSettings, getProjectStoragePath, registerIpcHandlers, updateAppSettings } from './ipc-handlers.js';
import { resolveProjectAssetPath } from './project-service.js';
import { resolveLibraryAssetPath } from './model-asset-service.js';
import { updaterManager } from './updater.js';
import { McpController } from './mcp/controller.js';
import { registerMcpIpcHandlers } from './mcp/ipc.js';
import { createElectronRuntimeContext } from './mcp/runtime.js';
// ESM 兼容: 获取 __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
let mainWindow = null;
let mcpController = null;
protocol.registerSchemesAsPrivileged([
    {
        scheme: 'choreo-asset',
        privileges: {
            standard: true,
            secure: true,
            supportFetchAPI: true,
            corsEnabled: true,
            stream: true,
        },
    },
    {
        scheme: 'choreo-library',
        privileges: {
            standard: true,
            secure: true,
            supportFetchAPI: true,
            corsEnabled: true,
            stream: true,
        },
    },
]);
function contentTypeForPath(assetPath) {
    const ext = path.extname(assetPath).toLowerCase();
    const typeByExt = {
        '.mp4': 'video/mp4',
        '.webm': 'video/webm',
        '.ogg': 'video/ogg',
        '.mov': 'video/quicktime',
        '.mp3': 'audio/mpeg',
        '.wav': 'audio/wav',
        '.m4a': 'audio/mp4',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.gif': 'image/gif',
        '.webp': 'image/webp',
        '.glb': 'model/gltf-binary',
        '.ktx2': 'image/ktx2',
    };
    return typeByExt[ext] ?? null;
}
function parseRangeHeader(value, size) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
    if (!match)
        return null;
    const rawStart = match[1];
    const rawEnd = match[2];
    if (!rawStart && !rawEnd)
        return null;
    if (!rawStart && rawEnd) {
        const suffixLength = Number.parseInt(rawEnd, 10);
        if (!Number.isFinite(suffixLength) || suffixLength <= 0)
            return null;
        const start = Math.max(0, size - suffixLength);
        const end = size - 1;
        return { start, end };
    }
    const start = Number.parseInt(rawStart, 10);
    const end = rawEnd ? Number.parseInt(rawEnd, 10) : (size - 1);
    if (!Number.isFinite(start) || !Number.isFinite(end))
        return null;
    if (start < 0 || end < start)
        return null;
    if (start >= size)
        return null;
    return { start, end: Math.min(end, size - 1) };
}
async function respondWithProjectAsset(request, assetPath) {
    const stats = await stat(assetPath);
    if (!stats.isFile())
        return new Response('Project asset not found', { status: 404 });
    const size = stats.size;
    const headers = new Headers();
    headers.set('Accept-Ranges', 'bytes');
    const contentType = contentTypeForPath(assetPath);
    if (contentType)
        headers.set('Content-Type', contentType);
    const rangeHeader = request.headers.get('range');
    const range = rangeHeader ? parseRangeHeader(rangeHeader, size) : null;
    const method = request.method?.toUpperCase() || 'GET';
    if (method !== 'GET' && method !== 'HEAD')
        return new Response('Method not allowed', { status: 405 });
    if (range) {
        headers.set('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
        headers.set('Content-Length', String(range.end - range.start + 1));
        if (method === 'HEAD')
            return new Response(null, { status: 206, headers });
        const nodeStream = createReadStream(assetPath, { start: range.start, end: range.end });
        const body = Readable.toWeb(nodeStream);
        return new Response(body, { status: 206, headers });
    }
    headers.set('Content-Length', String(size));
    if (method === 'HEAD')
        return new Response(null, { status: 200, headers });
    const nodeStream = createReadStream(assetPath);
    const body = Readable.toWeb(nodeStream);
    return new Response(body, { status: 200, headers });
}
function registerProjectAssetProtocol() {
    protocol.handle('choreo-asset', async (request) => {
        try {
            const url = new URL(request.url);
            const pathParts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
            const projectId = pathParts.shift();
            if (!projectId)
                return new Response('Project asset not found', { status: 404 });
            const relativePath = pathParts.join('/');
            const storagePath = await getProjectStoragePath();
            const assetPath = resolveProjectAssetPath(storagePath, projectId, relativePath);
            return await respondWithProjectAsset(request, assetPath);
        }
        catch {
            return new Response('Project asset not found', { status: 404 });
        }
    });
    protocol.handle('choreo-library', async (request) => {
        try {
            const url = new URL(request.url);
            const scope = url.hostname;
            if (scope !== 'asset' && scope !== 'staging') {
                return new Response('Library asset not found', { status: 404 });
            }
            const pathParts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
            const id = pathParts.shift();
            if (!id || !/^[a-zA-Z0-9\u4e00-\u9fff][a-zA-Z0-9\u4e00-\u9fff-]{0,159}$/u.test(id)) {
                return new Response('Library asset not found', { status: 404 });
            }
            const relativePath = pathParts.join('/');
            const storagePath = await getProjectStoragePath();
            const assetPath = resolveLibraryAssetPath(storagePath, scope, id, relativePath);
            return await respondWithProjectAsset(request, assetPath);
        }
        catch {
            return new Response('Library asset not found', { status: 404 });
        }
    });
}
function createWindow() {
    const windowIconPath = app.isPackaged
        ? path.join(path.dirname(process.execPath), 'icon.png')
        : path.join(__dirname, '..', 'build', 'icon.png');
    mainWindow = new BrowserWindow({
        width: 1920,
        height: 1080,
        minWidth: 1280,
        minHeight: 720,
        backgroundColor: '#0f172a',
        icon: windowIconPath,
        webPreferences: {
            preload: path.join(__dirname, 'preload.cjs'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
        },
        show: false,
    });
    // Load the app
    if (isDev) {
        mainWindow.loadURL('http://localhost:5173');
        mainWindow.webContents.openDevTools();
    }
    else {
        mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
    }
    // Show window when ready to prevent visual flash
    mainWindow.once('ready-to-show', () => {
        mainWindow?.show();
    });
    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}
// App lifecycle
app.whenReady().then(async () => {
    registerProjectAssetProtocol();
    createWindow();
    // 内嵌 MCP 服务：活动项目跟踪 + 变更历史 + Streamable HTTP (127.0.0.1)
    const mcpContext = createElectronRuntimeContext({
        getStoragePath: getProjectStoragePath,
        getMainWindow: () => mainWindow,
    });
    mcpController = new McpController({
        runtime: mcpContext,
        readConfig: async () => (await getAppSettings()).mcp ?? {},
        writeConfig: async (mcp) => {
            const settings = await getAppSettings();
            await updateAppSettings({ ...settings, mcp: { ...settings.mcp, ...mcp } });
        },
        onProjectChanged: (change) => mcpContext.notifyProjectUpdated(change),
    });
    if (mainWindow) {
        registerIpcHandlers(mainWindow, mcpContext);
        registerMcpIpcHandlers(mcpController);
        updaterManager.init(mainWindow);
        // 启动后延迟检查更新，避免影响启动速度
        setTimeout(() => updaterManager.checkForUpdates(), 5000);
    }
    // 启动失败（如端口占用）不影响应用本身
    await mcpController.initialize();
    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        }
    });
});
app.on('will-quit', () => {
    void mcpController?.stop();
});
app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});
// Security: prevent new window creation
app.on('web-contents-created', (_, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
        if (isAndroidDownloadUrl(url))
            void shell.openExternal(url).catch(() => console.warn('无法打开 Android 下载链接'));
        return { action: 'deny' };
    });
});
