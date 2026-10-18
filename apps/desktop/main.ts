import {
  app,
  BrowserWindow,
  ipcMain,
  nativeTheme,
  shell,
  Tray,
  Menu,
  dialog,
  utilityProcess,
  type UtilityProcess,
} from "electron";
import path from "path";
import fs from "fs";

import { getWebAppPath } from "./lib/paths";
import { getTabShortcut } from "./lib/tab-shortcuts";
import { loadSettings, applyTransparency } from "./lib/settings";
import { cleanupOldTrash } from "./lib/storage";
import { getWindowIcon } from "./lib/icon";
import {
  registerProtocolScheme,
  registerProtocolHandler,
} from "./lib/protocol";
import { registerIpcHandlers } from "./lib/ipc";
import { startLocalApi } from "./lib/api";
import { initVentricle, stopVentricle } from "./lib/ventricle";
import { restoreDwmAttributes } from "./lib/dwm";
import {
  startVaultBackupScheduler,
  stopVaultBackupScheduler,
} from "./lib/backups";
import {
  canCheckForUpdates,
  checkForUpdates,
  downloadUpdate,
  getUpdateStatus,
  quitAndInstall,
  setupAutoUpdates,
} from "./lib/updates";

const isDev = !app.isPackaged;

let mainWindow: BrowserWindow | null = null;
let nextServer: UtilityProcess | null = null;

const DEV_SERVER_URL = "http://localhost:3000";
const PROD_SERVER_PORT = 3000;
const SERVER_START_TIMEOUT_MS = 30_000;
let startupUpdateCheckRan = false;

let tray: Tray | null = null;
let isQuitting = false;

function applyAppIcon(theme?: string): void {
  const icon = getWindowIcon(theme);
  if (!icon) return;

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setIcon(icon);
  }
  if (process.platform === "darwin" && app.dock) {
    app.dock.setIcon(icon);
  }
  if (tray && !tray.isDestroyed()) {
    tray.setImage(icon);
  }
}

function createWindow(): void {
  const settings = loadSettings();

  mainWindow = new BrowserWindow({
    show: false,
    width: 1250,
    height: 750,
    minWidth: 660,
    minHeight: 360,
    title: "Vaulty",
    icon: getWindowIcon(settings.iconTheme),
    titleBarStyle: "hidden",
    ...(process.platform === "darwin"
      ? { trafficLightPosition: { x: 12, y: 10 } }
      : {}),
    backgroundColor:
      process.platform === "darwin" && settings.transparency
        ? "#00000000"
        : "#1a1a1a",
    ...(process.platform === "win32"
      ? { backgroundMaterial: "mica" as const }
      : {}),
    ...(process.platform === "darwin" && settings.transparency
      ? { vibrancy: "under-window" as const }
      : {}),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, "preload.js"),
      spellcheck: true,
    },
  });

  mainWindow.webContents.on("before-input-event", (event, input) => {
    const shortcut = getTabShortcut(input);
    if (!shortcut) return;
    event.preventDefault();
    mainWindow?.webContents.send("tabs:shortcut", shortcut);
  });

  // Apply saved settings on creation and after every page load (including refresh)
  const applySettings = () => {
    if (!mainWindow) return;
    const settings = loadSettings();
    if (settings.transparency) {
      applyTransparency(mainWindow, true, settings.backgroundMaterial);
    }
    if (settings.theme) {
      nativeTheme.themeSource = settings.theme;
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
    } else {
      mainWindow?.show();
    }
  });

  // Handle external links - open in default browser
  mainWindow.webContents.setWindowOpenHandler(({ url }: { url: string }) => {
    if (url.startsWith("http://") || url.startsWith("https://")) {
      void shell.openExternal(url).catch((error) => {
        console.error("Could not open external link:", error);
      });
    }
    return { action: "deny" };
  });

  mainWindow.on("close", (event) => {
    if (!isQuitting) {
      const currentSettings = loadSettings();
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
      if (!mainWindow || mainWindow.isDestroyed()) return;
      setTimeout(() => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        const s = loadSettings();
        if (s.transparency) {
          restoreDwmAttributes(mainWindow, s.backgroundMaterial);
          // Belt-and-suspenders: also re-apply via Electron's API
          applyTransparency(mainWindow, true, s.backgroundMaterial);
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

function createTray(): void {
  const settings = loadSettings();
  const trayIcon = getWindowIcon(settings.iconTheme);

  if (!trayIcon) return;

  tray = new Tray(trayIcon);

  const contextMenu = Menu.buildFromTemplate([
    {
      label: "Open Vaulty",
      click: () => {
        if (!mainWindow) {
          createWindow();
        } else {
          mainWindow.show();
        }
      },
    },
    { type: "separator" },
    {
      label: "Quit",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setToolTip("Vaulty");
  tray.setContextMenu(contextMenu);

  tray.on("click", () => {
    if (mainWindow) {
      mainWindow.isVisible() ? mainWindow.hide() : mainWindow.show();
    } else {
      createWindow();
    }
  });
}

async function startNextServer(): Promise<void> {
  if (isDev) return;

  return new Promise((resolve, reject) => {
    const webAppPath = getWebAppPath(isDev);
    let serverPath = path.join(webAppPath, ".next", "standalone", "server.js");
    const nestedServerPath = path.join(
      webAppPath,
      ".next",
      "standalone",
      "apps",
      "web",
      "server.js",
    );

    if (!fs.existsSync(serverPath) && fs.existsSync(nestedServerPath)) {
      serverPath = nestedServerPath;
    }

    // Chromium manages this Node process as a background service, including its
    // macOS helper identity. Never launch an app executable as a Node server.
    const server = utilityProcess.fork(serverPath, [], {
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
      reject(
        new Error(
          "Vaulty's background server did not start within 30 seconds.",
        ),
      );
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
      if (nextServer === server) nextServer = null;
      if (!ready) {
        reject(
          new Error(
            `Vaulty's background server exited before startup (code ${code}).`,
          ),
        );
      } else if (!isQuitting) {
        dialog.showErrorBox(
          "Vaulty server stopped",
          "The background server stopped unexpectedly. Quit and reopen Vaulty.",
        );
      }
    });
  });
}

async function loadApp(): Promise<void> {
  if (!mainWindow) return;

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
    } catch {
      console.log(
        `Waiting for Next.js server... attempt ${i + 1}/${maxRetries}`,
      );
      await new Promise((res) => setTimeout(res, 1000 * (i + 1)));
    }
  }

  console.error("Failed to connect to Next.js server");
}

function registerUpdateIpcHandlers(): void {
  ipcMain.handle("updates:check", async () => {
    const result = await checkForUpdates();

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

  ipcMain.handle("updates:download", async () => {
    if (!canCheckForUpdates()) {
      return { ok: false, reason: "disabled-in-dev" };
    }

    try {
      await downloadUpdate();
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        reason: "error",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle("updates:install", () => {
    if (!canCheckForUpdates()) {
      return { ok: false, reason: "disabled-in-dev" };
    }

    return quitAndInstall();
  });

  ipcMain.handle("updates:status", () => getUpdateStatus());
}

// Register protocol scheme before app is ready
registerProtocolScheme();

// App lifecycle
app
  .whenReady()
  .then(async () => {
    // Cleanup old trash items (older than 60 days)
    cleanupOldTrash();
    startVaultBackupScheduler();

    registerProtocolHandler();
    registerIpcHandlers(() => mainWindow, applyAppIcon);
    registerUpdateIpcHandlers();

    createWindow();
    createTray();
    setupAutoUpdates(
      () => mainWindow,
      (quitting) => {
        isQuitting = quitting;
      },
    );
    startLocalApi(() => mainWindow);

    // The local web server is required to render Vaulty, so it must not wait for
    // optional background services such as pulse-file watching to initialize.
    await startNextServer();
    await loadApp();

    void initVentricle({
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
      void checkForUpdates();
    }
  })
  .catch((error) => {
    console.error("Vaulty startup failed:", error);
    dialog.showErrorBox(
      "Vaulty could not start",
      error instanceof Error ? error.message : String(error),
    );
    app.quit();
  });

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", async () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
    setupAutoUpdates(
      () => mainWindow,
      (quitting) => {
        isQuitting = quitting;
      },
    );
    await loadApp();
  }
});

function killNextServer(): void {
  const server = nextServer;
  nextServer = null;
  server?.kill();
}

app.on("before-quit", () => {
  isQuitting = true;
  stopVaultBackupScheduler();
  stopVentricle();
  killNextServer();
});

// Safety net: ensure the Next.js server is killed if the process exits unexpectedly
process.on("exit", () => {
  killNextServer();
});
