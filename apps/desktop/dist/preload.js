"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
function onUpdateStatus(callback) {
    const listener = (_event, payload) => {
        callback(payload);
    };
    electron_1.ipcRenderer.on("updates:status", listener);
    return () => electron_1.ipcRenderer.removeListener("updates:status", listener);
}
// Expose protected methods that allow the renderer process to use
// ipcRenderer without exposing the entire object
electron_1.contextBridge.exposeInMainWorld("electronAPI", {
    getVersion: () => electron_1.ipcRenderer.invoke("app:version"),
    getName: () => electron_1.ipcRenderer.invoke("app:name"),
    getPlatform: () => process.platform,
    getSystemVersion: () => process.getSystemVersion(),
    onTabShortcut: (callback) => {
        const listener = (_event, shortcut) => callback(shortcut);
        electron_1.ipcRenderer.on("tabs:shortcut", listener);
        return () => electron_1.ipcRenderer.removeListener("tabs:shortcut", listener);
    },
    // Window controls
    minimizeWindow: () => electron_1.ipcRenderer.invoke("window:minimize"),
    maximizeWindow: () => electron_1.ipcRenderer.invoke("window:maximize"),
    closeWindow: () => electron_1.ipcRenderer.invoke("window:close"),
    isMaximized: () => electron_1.ipcRenderer.invoke("window:isMaximized"),
    // Settings (single object get/set)
    getSettings: () => electron_1.ipcRenderer.invoke("settings:get"),
    setSettings: (patch) => electron_1.ipcRenderer.invoke("settings:set", patch),
    changeStartupSettings: (openOnStartup) => electron_1.ipcRenderer.invoke("settings:startup", openOnStartup),
    // Theme sync (sets nativeTheme.themeSource in main process)
    setNativeTheme: (theme) => electron_1.ipcRenderer.invoke("theme:set", theme),
    // Accent color (Windows only)
    getWindowsAccentColor: () => electron_1.ipcRenderer.invoke("accent:getWindowsColor"),
    onAccentColorChanged: (callback) => {
        const listener = (_event, color) => callback(color);
        electron_1.ipcRenderer.on("accent:changed", listener);
        return () => electron_1.ipcRenderer.removeListener("accent:changed", listener);
    },
    // Items storage
    loadItems: () => electron_1.ipcRenderer.invoke("items:load"),
    saveItems: (items) => electron_1.ipcRenderer.invoke("items:save", items),
    addItem: (item) => electron_1.ipcRenderer.invoke("items:add", item),
    deleteItem: (id) => electron_1.ipcRenderer.invoke("items:delete", id),
    updateItem: (item) => electron_1.ipcRenderer.invoke("items:update", item),
    fetchMetadata: (url, itemId) => electron_1.ipcRenderer.invoke("metadata:fetch", url, itemId),
    // Folders & Pages
    loadFolders: () => electron_1.ipcRenderer.invoke("folders:load"),
    saveFolders: (folders) => electron_1.ipcRenderer.invoke("folders:save", folders),
    loadPages: () => electron_1.ipcRenderer.invoke("pages:load"),
    savePages: (pages) => electron_1.ipcRenderer.invoke("pages:save", pages),
    // Image storage
    saveImage: (imageData, filename) => electron_1.ipcRenderer.invoke("images:save", imageData, filename),
    getImagesPath: () => electron_1.ipcRenderer.invoke("images:getPath"),
    // Audio storage
    saveAudio: (audioData, filename) => electron_1.ipcRenderer.invoke("audios:save", audioData, filename),
    saveAudioImage: (imageData, filename) => electron_1.ipcRenderer.invoke("audios:saveImage", imageData, filename),
    getAudiosPath: () => electron_1.ipcRenderer.invoke("audios:getPath"),
    // Storage path
    getStoragePath: () => electron_1.ipcRenderer.invoke("storage:getPath"),
    vaultFileExists: (relativePath) => electron_1.ipcRenderer.invoke("storage:fileExists", relativePath),
    readVaultFile: (relativePath) => electron_1.ipcRenderer.invoke("storage:readFile", relativePath),
    writeVaultFile: (relativePath, data) => electron_1.ipcRenderer.invoke("storage:writeFile", relativePath, data),
    changeStoragePath: () => electron_1.ipcRenderer.invoke("storage:changePath"),
    clearAllData: () => electron_1.ipcRenderer.invoke("storage:clearAll"),
    openTrashFolder: () => electron_1.ipcRenderer.invoke("storage:openTrash"),
    openVaultFolder: () => electron_1.ipcRenderer.invoke("storage:openVault"),
    getVaultBackupStatus: () => electron_1.ipcRenderer.invoke("backups:getStatus"),
    createVaultBackup: () => electron_1.ipcRenderer.invoke("backups:createNow"),
    // Trash
    loadTrash: () => electron_1.ipcRenderer.invoke("trash:load"),
    restoreFromTrash: (id) => electron_1.ipcRenderer.invoke("trash:restore", id),
    deleteFromTrash: (id) => electron_1.ipcRenderer.invoke("trash:delete", id),
    emptyTrash: () => electron_1.ipcRenderer.invoke("trash:empty"),
    cleanupTrash: () => electron_1.ipcRenderer.invoke("trash:cleanup"),
    // Pulses
    loadPulses: () => electron_1.ipcRenderer.invoke("pulses:load"),
    loadPulseItems: () => electron_1.ipcRenderer.invoke("pulses:loadItems"),
    markPulseItemSeen: (id) => electron_1.ipcRenderer.invoke("pulses:markItemSeen", id),
    onNewPulseItem: (callback) => {
        const listener = (_event, item) => callback(item);
        electron_1.ipcRenderer.on("new-pulse-item", listener);
        return () => electron_1.ipcRenderer.removeListener("new-pulse-item", listener);
    },
    // Auto updates
    checkForUpdates: () => electron_1.ipcRenderer.invoke("updates:check"),
    downloadUpdate: () => electron_1.ipcRenderer.invoke("updates:download"),
    installUpdate: () => electron_1.ipcRenderer.invoke("updates:install"),
    getUpdateStatus: () => electron_1.ipcRenderer.invoke("updates:status"),
    onUpdateStatus,
    // Aliases for compatibility
    updaterCheck: () => electron_1.ipcRenderer.invoke("updates:check"),
    updaterInstall: () => electron_1.ipcRenderer.invoke("updates:install"),
    onUpdaterEvent: onUpdateStatus,
});
