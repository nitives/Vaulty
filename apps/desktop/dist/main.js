"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const paths_1 = require("./lib/paths");
const tab_shortcuts_1 = require("./lib/tab-shortcuts");
const settings_1 = require("./lib/settings");
const storage_1 = require("./lib/storage");
const icon_1 = require("./lib/icon");
const protocol_1 = require("./lib/protocol");
const ipc_1 = require("./lib/ipc");
const api_1 = require("./lib/api");
const ventricle_1 = require("./lib/ventricle");
const dwm_1 = require("./lib/dwm");
const backups_1 = require("./lib/backups");
const updates_1 = require("./lib/updates");
const isDev = !electron_1.app.isPackaged;
let mainWindow = null;
let nextServer = null;
const DEV_SERVER_URL = "http://localhost:3000";
const PROD_SERVER_PORT = 3000;
const SERVER_START_TIMEOUT_MS = 30_000;
let startupUpdateCheckRan = false;
let tray = null;
let isQuitting = false;
function applyAppIcon(theme) {
    const icon = (0, icon_1.getWindowIcon)(theme);
    if (!icon)
        return;
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setIcon(icon);
    }
    if (process.platform === "darwin" && electron_1.app.dock) {
        electron_1.app.dock.setIcon(icon);
    }
    if (tray && !tray.isDestroyed()) {
        tray.setImage(icon);
    }
}
function createWindow() {
    const settings = (0, settings_1.loadSettings)();
    mainWindow = new electron_1.BrowserWindow({
        show: false,
        width: 1250,
        height: 750,
        minWidth: 660,
        minHeight: 360,
        title: "Vaulty",
        icon: (0, icon_1.getWindowIcon)(settings.iconTheme),
        titleBarStyle: "hidden",
        ...(process.platform === "darwin"
            ? { trafficLightPosition: { x: 12, y: 10 } }
            : {}),
        backgroundColor: process.platform === "darwin" && settings.transparency
            ? "#00000000"
            : "#1a1a1a",
        ...(process.platform === "win32"
            ? { backgroundMaterial: "mica" }
            : {}),
        ...(process.platform === "darwin" && settings.transparency
            ? { vibrancy: "under-window" }
            : {}),
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            preload: path_1.default.join(__dirname, "preload.js"),
            spellcheck: true,
        },
    });
    mainWindow.webContents.on("before-input-event", (event, input) => {
        const shortcut = (0, tab_shortcuts_1.getTabShortcut)(input);
        if (!shortcut)
            return;
        event.preventDefault();
        mainWindow?.webContents.send("tabs:shortcut", shortcut);
    });
    // Apply saved settings on creation and after every page load (including refresh)
    const applySettings = () => {
        if (!mainWindow)
            return;
        const settings = (0, settings_1.loadSettings)();
        if (settings.transparency) {
            (0, settings_1.applyTransparency)(mainWindow, true, settings.backgroundMaterial);
        }
        if (settings.theme) {
            electron_1.nativeTheme.themeSource = settings.theme;
        }
        applyAppIcon(settings.iconTheme);
    };
    // Apply on initial creation
    applySettings();
    // Re-apply after page refresh (Ctrl+R)
    mainWindow.webContents.on("did-finish-load", applySettings);
    // Graceful window show to avoid white flash
    mainWindow.once("ready-to-show", () => {
        if (settings.startMinimized && !isDev) {
            // Don't show if we are meant to start minimized
        }
        else {
            mainWindow?.show();
        }
    });
    // Handle external links - open in default browser
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (url.startsWith("http://") || url.startsWith("https://")) {
            void electron_1.shell.openExternal(url).catch((error) => {
                console.error("Could not open external link:", error);
            });
        }
        return { action: "deny" };
    });
    mainWindow.on("close", (event) => {
        if (!isQuitting) {
            const currentSettings = (0, settings_1.loadSettings)();
            if (currentSettings.closeToTray !== false) {
                event.preventDefault();
                mainWindow?.hide();
            }
        }
    });
    // ── DWM fix (Windows only): re-apply rounded corners & backdrop after state transitions ──
    // Chromium resets Win32 style flags on these transitions, which detaches
    // the DWM border radius and backdrop material from the window handle.
    if (process.platform === "win32") {
        const restoreDwm = () => {
            if (!mainWindow || mainWindow.isDestroyed())
                return;
            setTimeout(() => {
                if (!mainWindow || mainWindow.isDestroyed())
                    return;
                const s = (0, settings_1.loadSettings)();
                if (s.transparency) {
                    (0, dwm_1.restoreDwmAttributes)(mainWindow, s.backgroundMaterial);
                    // Belt-and-suspenders: also re-apply via Electron's API
                    (0, settings_1.applyTransparency)(mainWindow, true, s.backgroundMaterial);
                }
            }, 100);
        };
        mainWindow.on("leave-full-screen", restoreDwm);
        mainWindow.on("maximize", restoreDwm);
        mainWindow.on("unmaximize", restoreDwm);
        mainWindow.on("restore", restoreDwm);
    }
    mainWindow.on("closed", () => {
        mainWindow = null;
    });
}
function createTray() {
    const settings = (0, settings_1.loadSettings)();
    const trayIcon = (0, icon_1.getWindowIcon)(settings.iconTheme);
    if (!trayIcon)
        return;
    tray = new electron_1.Tray(trayIcon);
    const contextMenu = electron_1.Menu.buildFromTemplate([
        {
            label: "Open Vaulty",
            click: () => {
                if (!mainWindow) {
                    createWindow();
                }
                else {
                    mainWindow.show();
                }
            },
        },
        { type: "separator" },
        {
            label: "Quit",
            click: () => {
                isQuitting = true;
                electron_1.app.quit();
            },
        },
    ]);
    tray.setToolTip("Vaulty");
    tray.setContextMenu(contextMenu);
    tray.on("click", () => {
        if (mainWindow) {
            mainWindow.isVisible() ? mainWindow.hide() : mainWindow.show();
        }
        else {
            createWindow();
        }
    });
}
async function startNextServer() {
    if (isDev)
        return;
    return new Promise((resolve, reject) => {
        const webAppPath = (0, paths_1.getWebAppPath)(isDev);
        let serverPath = path_1.default.join(webAppPath, ".next", "standalone", "server.js");
        const nestedServerPath = path_1.default.join(webAppPath, ".next", "standalone", "apps", "web", "server.js");
        if (!fs_1.default.existsSync(serverPath) && fs_1.default.existsSync(nestedServerPath)) {
            serverPath = nestedServerPath;
        }
        // Chromium manages this Node process as a background service, including its
        // macOS helper identity. Never launch an app executable as a Node server.
        const server = electron_1.utilityProcess.fork(serverPath, [], {
            cwd: webAppPath,
            env: {
                ...process.env,
                PORT: String(PROD_SERVER_PORT),
                HOSTNAME: "localhost",
            },
            stdio: "pipe",
            serviceName: "Vaulty Web Server",
        });
        nextServer = server;
        let ready = false;
        let output = "";
        const timer = setTimeout(() => {
            reject(new Error("Vaulty's background server did not start within 30 seconds."));
            server.kill();
        }, SERVER_START_TIMEOUT_MS);
        server.stdout?.on("data", (data) => {
            const chunk = data.toString();
            console.log("[Next.js]", chunk);
            // Keep a bounded tail so readiness markers split across chunks still work.
            output = (output + chunk).slice(-4096);
            if (!ready && /Ready in/.test(output)) {
                ready = true;
                clearTimeout(timer);
                resolve();
            }
        });
        server.stderr?.on("data", (data) => {
            console.error("[Next.js Error]", data.toString());
        });
        server.on("exit", (code) => {
            clearTimeout(timer);
            if (nextServer === server)
                nextServer = null;
            if (!ready) {
                reject(new Error(`Vaulty's background server exited before startup (code ${code}).`));
            }
            else if (!isQuitting) {
                electron_1.dialog.showErrorBox("Vaulty server stopped", "The background server stopped unexpectedly. Quit and reopen Vaulty.");
            }
        });
    });
}
async function loadApp() {
    if (!mainWindow)
        return;
    const serverUrl = isDev
        ? DEV_SERVER_URL
        : `http://localhost:${PROD_SERVER_PORT}`;
    const maxRetries = 10;
    for (let i = 0; i < maxRetries; i++) {
        try {
            await mainWindow.loadURL(serverUrl);
            if (isDev) {
                mainWindow.webContents.openDevTools({ mode: "detach" });
            }
            return;
        }
        catch {
            console.log(`Waiting for Next.js server... attempt ${i + 1}/${maxRetries}`);
            await new Promise((res) => setTimeout(res, 1000 * (i + 1)));
        }
    }
    console.error("Failed to connect to Next.js server");
}
function registerUpdateIpcHandlers() {
    electron_1.ipcMain.handle("updates:check", async () => {
        const result = await (0, updates_1.checkForUpdates)();
        if (result.status === "disabled-in-dev") {
            return { ok: false, reason: "disabled-in-dev" };
        }
        if (result.status === "busy") {
            return { ok: false, reason: "busy" };
        }
        if (result.status === "error") {
            return { ok: false, reason: "error" };
        }
        return {
            ok: true,
            status: result.status,
            version: result.version,
        };
    });
    electron_1.ipcMain.handle("updates:download", async () => {
        if (!(0, updates_1.canCheckForUpdates)()) {
            return { ok: false, reason: "disabled-in-dev" };
        }
        try {
            await (0, updates_1.downloadUpdate)();
            return { ok: true };
        }
        catch (error) {
            return {
                ok: false,
                reason: "error",
                message: error instanceof Error ? error.message : String(error),
            };
        }
    });
    electron_1.ipcMain.handle("updates:install", () => {
        if (!(0, updates_1.canCheckForUpdates)()) {
            return { ok: false, reason: "disabled-in-dev" };
        }
        return (0, updates_1.quitAndInstall)();
    });
    electron_1.ipcMain.handle("updates:status", () => (0, updates_1.getUpdateStatus)());
}
// Register protocol scheme before app is ready
(0, protocol_1.registerProtocolScheme)();
// App lifecycle
electron_1.app
    .whenReady()
    .then(async () => {
    // Cleanup old trash items (older than 60 days)
    (0, storage_1.cleanupOldTrash)();
    (0, backups_1.startVaultBackupScheduler)();
    (0, protocol_1.registerProtocolHandler)();
    (0, ipc_1.registerIpcHandlers)(() => mainWindow, applyAppIcon);
    registerUpdateIpcHandlers();
    createWindow();
    createTray();
    (0, updates_1.setupAutoUpdates)(() => mainWindow, (quitting) => {
        isQuitting = quitting;
    });
    (0, api_1.startLocalApi)(() => mainWindow);
    // The local web server is required to render Vaulty, so it must not wait for
    // optional background services such as pulse-file watching to initialize.
    await startNextServer();
    await loadApp();
    void (0, ventricle_1.initVentricle)({
        onNewPulseItem: (item) => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send("new-pulse-item", item);
            }
        },
    }).catch((error) => {
        console.error("[Ventricle] Failed to initialize:", error);
    });
    if (!startupUpdateCheckRan) {
        startupUpdateCheckRan = true;
        void (0, updates_1.checkForUpdates)();
    }
})
    .catch((error) => {
    console.error("Vaulty startup failed:", error);
    electron_1.dialog.showErrorBox("Vaulty could not start", error instanceof Error ? error.message : String(error));
    electron_1.app.quit();
});
electron_1.app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
        electron_1.app.quit();
    }
});
electron_1.app.on("activate", async () => {
    if (electron_1.BrowserWindow.getAllWindows().length === 0) {
        createWindow();
        (0, updates_1.setupAutoUpdates)(() => mainWindow, (quitting) => {
            isQuitting = quitting;
        });
        await loadApp();
    }
});
function killNextServer() {
    const server = nextServer;
    nextServer = null;
    server?.kill();
}
electron_1.app.on("before-quit", () => {
    isQuitting = true;
    (0, backups_1.stopVaultBackupScheduler)();
    (0, ventricle_1.stopVentricle)();
    killNextServer();
});
// Safety net: ensure the Next.js server is killed if the process exits unexpectedly
process.on("exit", () => {
    killNextServer();
});
