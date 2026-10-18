"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.setupAutoUpdates = setupAutoUpdates;
exports.getUpdateStatus = getUpdateStatus;
exports.canCheckForUpdates = canCheckForUpdates;
exports.checkForUpdates = checkForUpdates;
exports.downloadUpdate = downloadUpdate;
exports.quitAndInstall = quitAndInstall;
const electron_1 = require("electron");
const electron_updater_1 = require("electron-updater");
const UPDATE_STATUS_CHANNEL = "updates:status";
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
let getMainWindow = () => null;
let markQuitting;
let isConfigured = false;
let isChecking = false;
let isDownloading = false;
let isInstalling = false;
let availableVersion;
let downloadedVersion;
let latestStatus = {
    state: "idle",
    currentVersion: electron_1.app.getVersion(),
};
function publishStatus(status) {
    latestStatus = {
        ...status,
        currentVersion: electron_1.app.getVersion(),
        manualInstall: process.platform === "darwin",
    };
    const win = getMainWindow();
    if (win && !win.isDestroyed())
        win.webContents.send(UPDATE_STATUS_CHANNEL, latestStatus);
}
function reportError(error) {
    isChecking = false;
    isDownloading = false;
    if (isInstalling)
        markQuitting?.(false);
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
function updatesDisabledInDev() {
    publishStatus({
        state: "disabled-in-dev",
        message: "Automatic updates are available in installed builds.",
    });
    return { status: "disabled-in-dev" };
}
function readyStatus() {
    publishStatus({
        state: "downloaded",
        availableVersion: downloadedVersion,
        message: "Update ready. Restart to update.",
    });
}
function setupAutoUpdates(getWindow, onQuitting) {
    getMainWindow = getWindow;
    markQuitting = onQuitting;
    if (isConfigured)
        return;
    isConfigured = true;
    // macOS releases are unsigned and use an installer download instead of Squirrel.Mac.
    electron_updater_1.autoUpdater.autoDownload = process.platform !== "darwin";
    electron_updater_1.autoUpdater.autoInstallOnAppQuit = false;
    electron_updater_1.autoUpdater.autoRunAppAfterInstall = true;
    electron_updater_1.autoUpdater.allowPrerelease = false;
    electron_updater_1.autoUpdater.allowDowngrade = false;
    electron_updater_1.autoUpdater.logger = console;
    electron_updater_1.autoUpdater.on("checking-for-update", () => {
        if (!downloadedVersion)
            publishStatus({ state: "checking", message: "Checking for updates…" });
    });
    electron_updater_1.autoUpdater.on("update-available", (info) => {
        availableVersion = info.version;
        isDownloading = process.platform !== "darwin";
        publishStatus(process.platform === "darwin"
            ? {
                state: "update-available",
                availableVersion,
                message: "Update available. Download the latest installer to update Vaulty.",
            }
            : {
                state: "downloading",
                availableVersion,
                percent: 0,
                message: "Downloading update in the background…",
            });
    });
    electron_updater_1.autoUpdater.on("update-not-available", () => {
        if (downloadedVersion)
            readyStatus();
        else
            publishStatus({ state: "no-update", message: "Vaulty is up to date." });
    });
    electron_updater_1.autoUpdater.on("download-progress", (progress) => {
        publishStatus({
            ...progress,
            state: "downloading",
            availableVersion,
            message: "Downloading update in the background…",
        });
    });
    electron_updater_1.autoUpdater.on("update-downloaded", (info) => {
        if (process.platform === "darwin")
            return;
        isDownloading = false;
        availableVersion = downloadedVersion = info.version;
        readyStatus();
    });
    electron_updater_1.autoUpdater.on("error", reportError);
    if (electron_1.app.isPackaged) {
        const timer = setInterval(() => {
            void checkForUpdates();
        }, CHECK_INTERVAL_MS);
        timer.unref();
        const onResume = () => {
            void checkForUpdates();
        };
        electron_1.powerMonitor.on("resume", onResume);
        electron_1.app.once("before-quit", () => {
            clearInterval(timer);
            electron_1.powerMonitor.removeListener("resume", onResume);
        });
    }
}
function getUpdateStatus() {
    return latestStatus;
}
function canCheckForUpdates() {
    return electron_1.app.isPackaged;
}
async function checkForUpdates() {
    if (!canCheckForUpdates())
        return updatesDisabledInDev();
    if (isInstalling || isChecking || isDownloading)
        return { status: "busy", version: availableVersion };
    // A ready update remains actionable across repeated checks, resume and window reloads.
    if (downloadedVersion) {
        readyStatus();
        return { status: "downloaded", version: downloadedVersion };
    }
    isChecking = true;
    try {
        const result = await electron_updater_1.autoUpdater.checkForUpdates();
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
    }
    catch (error) {
        reportError(error);
        return { status: "error" };
    }
    finally {
        isChecking = false;
    }
}
// Retained for older renderer bridges. A retry checks the feed and resumes a cached download.
async function downloadUpdate() {
    await checkForUpdates();
}
async function quitAndInstall() {
    if (!canCheckForUpdates()) {
        updatesDisabledInDev();
        return { ok: false, reason: "disabled-in-dev" };
    }
    if (isInstalling)
        return { ok: false, reason: "busy" };
    if (process.platform === "darwin") {
        if (!availableVersion)
            return { ok: false, reason: "not-ready" };
        try {
            const version = encodeURIComponent(availableVersion);
            const arch = process.arch === "arm64" ? "arm64" : "x64";
            await electron_1.shell.openExternal(`https://github.com/nitives/Vaulty/releases/download/v${version}/Vaulty-${version}-${arch}.dmg`);
            return { ok: true };
        }
        catch (error) {
            reportError(error);
            return { ok: false, reason: "error" };
        }
    }
    if (!downloadedVersion)
        return { ok: false, reason: "not-ready" };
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
        electron_updater_1.autoUpdater.quitAndInstall(true, true);
        return isInstalling ? { ok: true } : { ok: false, reason: "error" };
    }
    catch (error) {
        reportError(error);
        return { ok: false, reason: "error" };
    }
}
