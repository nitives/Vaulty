import { app, BrowserWindow, powerMonitor, shell } from "electron";
import { autoUpdater, type UpdateInfo } from "electron-updater";

import type { UpdateState, UpdateStatusPayload } from "./update-types";
export type { UpdateState, UpdateStatusPayload } from "./update-types";

export interface CheckForUpdatesResult {
  status: UpdateState | "busy";
  version?: string;
}

const UPDATE_STATUS_CHANNEL = "updates:status";
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
let getMainWindow: () => BrowserWindow | null = () => null;
let markQuitting: ((quitting: boolean) => void) | undefined;
let isConfigured = false;
let isChecking = false;
let isDownloading = false;
let isInstalling = false;
let availableVersion: string | undefined;
let downloadedVersion: string | undefined;
let latestStatus: UpdateStatusPayload = {
  state: "idle",
  currentVersion: app.getVersion(),
};

function publishStatus(status: UpdateStatusPayload): void {
  latestStatus = {
    ...status,
    currentVersion: app.getVersion(),
    manualInstall: process.platform === "darwin",
  };
  const win = getMainWindow();
  if (win && !win.isDestroyed())
    win.webContents.send(UPDATE_STATUS_CHANNEL, latestStatus);
}

function reportError(error: unknown): void {
  isChecking = false;
  isDownloading = false;
  if (isInstalling) markQuitting?.(false);
  isInstalling = false;
  const raw = error instanceof Error ? error.message : String(error);
  const message = /code signature|codesign|not signed/i.test(raw)
    ? "This macOS release cannot update automatically because it is not correctly signed. Download the latest version from the release page."
    : /Cannot parse releases feed|HttpError: 406|404|latest.*yml/i.test(raw)
      ? "The update release is not available yet. Try again later."
      : "Could not finish updating. Check your connection and try again.";
  console.error("[Updater]", raw);
  publishStatus({ state: "error", availableVersion, message });
}

function updatesDisabledInDev(): CheckForUpdatesResult {
  publishStatus({
    state: "disabled-in-dev",
    message: "Automatic updates are available in installed builds.",
  });
  return { status: "disabled-in-dev" };
}

function readyStatus(): void {
  publishStatus({
    state: "downloaded",
    availableVersion: downloadedVersion,
    message: "Update ready. Restart to update.",
  });
}

export function setupAutoUpdates(
  getWindow: () => BrowserWindow | null,
  onQuitting?: (quitting: boolean) => void,
): void {
  getMainWindow = getWindow;
  markQuitting = onQuitting;
  if (isConfigured) return;
  isConfigured = true;

  // macOS releases are unsigned and use an installer download instead of Squirrel.Mac.
  autoUpdater.autoDownload = process.platform !== "darwin";
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.autoRunAppAfterInstall = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.logger = console;

  autoUpdater.on("checking-for-update", () => {
    if (!downloadedVersion)
      publishStatus({ state: "checking", message: "Checking for updates…" });
  });
  autoUpdater.on("update-available", (info: UpdateInfo) => {
    availableVersion = info.version;
    isDownloading = process.platform !== "darwin";
    publishStatus(
      process.platform === "darwin"
        ? {
            state: "update-available",
            availableVersion,
            message:
              "Update available. Download the latest installer to update Vaulty.",
          }
        : {
            state: "downloading",
            availableVersion,
            percent: 0,
            message: "Downloading update in the background…",
          },
    );
  });
  autoUpdater.on("update-not-available", () => {
    if (downloadedVersion) readyStatus();
    else
      publishStatus({ state: "no-update", message: "Vaulty is up to date." });
  });
  autoUpdater.on(
    "download-progress",
    (progress: {
      percent: number;
      bytesPerSecond: number;
      transferred: number;
      total: number;
    }) => {
      publishStatus({
        ...progress,
        state: "downloading",
        availableVersion,
        message: "Downloading update in the background…",
      });
    },
  );
  autoUpdater.on("update-downloaded", (info: { version: string }) => {
    if (process.platform === "darwin") return;
    isDownloading = false;
    availableVersion = downloadedVersion = info.version;
    readyStatus();
  });
  autoUpdater.on("error", reportError);

  if (app.isPackaged) {
    const timer = setInterval(() => {
      void checkForUpdates();
    }, CHECK_INTERVAL_MS);
    timer.unref();
    const onResume = () => {
      void checkForUpdates();
    };
    powerMonitor.on("resume", onResume);
    app.once("before-quit", () => {
      clearInterval(timer);
      powerMonitor.removeListener("resume", onResume);
    });
  }
}

export function getUpdateStatus(): UpdateStatusPayload {
  return latestStatus;
}
export function canCheckForUpdates(): boolean {
  return app.isPackaged;
}

export async function checkForUpdates(): Promise<CheckForUpdatesResult> {
  if (!canCheckForUpdates()) return updatesDisabledInDev();
  if (isInstalling || isChecking || isDownloading)
    return { status: "busy", version: availableVersion };
  // A ready update remains actionable across repeated checks, resume and window reloads.
  if (downloadedVersion) {
    readyStatus();
    return { status: "downloaded", version: downloadedVersion };
  }
  isChecking = true;
  try {
    const result = await autoUpdater.checkForUpdates();
    // electron-updater exposes a separate promise for auto-downloads. Always handle rejection.
    void result?.downloadPromise?.catch(reportError);
    return {
      status: result?.isUpdateAvailable
        ? process.platform === "darwin"
          ? "update-available"
          : "downloading"
        : "no-update",
      version: result?.updateInfo.version,
    };
  } catch (error) {
    reportError(error);
    return { status: "error" };
  } finally {
    isChecking = false;
  }
}

// Retained for older renderer bridges. A retry checks the feed and resumes a cached download.
export async function downloadUpdate(): Promise<void> {
  await checkForUpdates();
}

export async function quitAndInstall(): Promise<{
  ok: boolean;
  reason?: string;
}> {
  if (!canCheckForUpdates()) {
    updatesDisabledInDev();
    return { ok: false, reason: "disabled-in-dev" };
  }
  if (isInstalling) return { ok: false, reason: "busy" };
  if (process.platform === "darwin") {
    if (!availableVersion) return { ok: false, reason: "not-ready" };
    try {
      const version = encodeURIComponent(availableVersion);
      const arch = process.arch === "arm64" ? "arm64" : "x64";
      await shell.openExternal(
        `https://github.com/nitives/Vaulty/releases/download/v${version}/Vaulty-${version}-${arch}.dmg`,
      );
      return { ok: true };
    } catch (error) {
      reportError(error);
      return { ok: false, reason: "error" };
    }
  }
  if (!downloadedVersion) return { ok: false, reason: "not-ready" };
  isInstalling = true;
  publishStatus({
    state: "installing",
    availableVersion: downloadedVersion,
    message: "Restarting to update…",
  });
  try {
    // Close-to-tray must not intercept updater shutdown. before-quit stops Vaulty's utility server.
    markQuitting?.(true);
    // Installed electron-updater v6 uses positional arguments: silent install, then relaunch.
    autoUpdater.quitAndInstall(true, true);
    return isInstalling ? { ok: true } : { ok: false, reason: "error" };
  } catch (error) {
    reportError(error);
    return { ok: false, reason: "error" };
  }
}
