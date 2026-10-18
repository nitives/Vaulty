import { contextBridge, ipcRenderer } from "electron";

import type {
  StoredItem,
  StoredFolder,
  StoredPage,
  TrashedItem,
  StoredPulse,
  StoredPulseItem,
} from "./lib/storage";

import type { UpdateStatusPayload } from "./lib/update-types";
import type { TabShortcut } from "./lib/tab-shortcuts";

type UpdateStatusListener = (status: UpdateStatusPayload) => void;

function onUpdateStatus(callback: UpdateStatusListener): () => void {
  const listener = (
    _event: Electron.IpcRendererEvent,
    payload: UpdateStatusPayload,
  ) => {
    callback(payload);
  };

  ipcRenderer.on("updates:status", listener);
  return () => ipcRenderer.removeListener("updates:status", listener);
}

// Expose protected methods that allow the renderer process to use
// ipcRenderer without exposing the entire object
contextBridge.exposeInMainWorld("electronAPI", {
  getVersion: () => ipcRenderer.invoke("app:version"),
  getName: () => ipcRenderer.invoke("app:name"),
  getPlatform: () => process.platform,
  getSystemVersion: () => process.getSystemVersion(),
  onTabShortcut: (callback: (shortcut: TabShortcut) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      shortcut: TabShortcut,
    ) => callback(shortcut);
    ipcRenderer.on("tabs:shortcut", listener);
    return () => ipcRenderer.removeListener("tabs:shortcut", listener);
  },
  // Window controls
  minimizeWindow: () => ipcRenderer.invoke("window:minimize"),
  maximizeWindow: () => ipcRenderer.invoke("window:maximize"),
  closeWindow: () => ipcRenderer.invoke("window:close"),
  isMaximized: () => ipcRenderer.invoke("window:isMaximized"),
  // Settings (single object get/set)
  getSettings: () => ipcRenderer.invoke("settings:get"),
  setSettings: (patch: Record<string, unknown>) =>
    ipcRenderer.invoke("settings:set", patch),
  changeStartupSettings: (openOnStartup: boolean) =>
    ipcRenderer.invoke("settings:startup", openOnStartup),
  // Theme sync (sets nativeTheme.themeSource in main process)
  setNativeTheme: (theme: string) => ipcRenderer.invoke("theme:set", theme),
  // Accent color (Windows only)
  getWindowsAccentColor: () => ipcRenderer.invoke("accent:getWindowsColor"),
  onAccentColorChanged: (callback: (color: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, color: string) =>
      callback(color);
    ipcRenderer.on("accent:changed", listener);
    return () => ipcRenderer.removeListener("accent:changed", listener);
  },
  // Items storage
  loadItems: () => ipcRenderer.invoke("items:load"),
  saveItems: (items: StoredItem[]) => ipcRenderer.invoke("items:save", items),
  addItem: (item: StoredItem) => ipcRenderer.invoke("items:add", item),
  deleteItem: (id: string) => ipcRenderer.invoke("items:delete", id),
  updateItem: (item: StoredItem) => ipcRenderer.invoke("items:update", item),
  fetchMetadata: (url: string, itemId?: string) =>
    ipcRenderer.invoke("metadata:fetch", url, itemId),
  // Folders & Pages
  loadFolders: () => ipcRenderer.invoke("folders:load"),
  saveFolders: (folders: StoredFolder[]) =>
    ipcRenderer.invoke("folders:save", folders),
  loadPages: () => ipcRenderer.invoke("pages:load"),
  savePages: (pages: StoredPage[]) => ipcRenderer.invoke("pages:save", pages),
  // Image storage
  saveImage: (imageData: string, filename: string) =>
    ipcRenderer.invoke("images:save", imageData, filename),
  getImagesPath: () => ipcRenderer.invoke("images:getPath"),
  // Audio storage
  saveAudio: (audioData: string, filename: string) =>
    ipcRenderer.invoke("audios:save", audioData, filename),
  saveAudioImage: (imageData: string, filename: string) =>
    ipcRenderer.invoke("audios:saveImage", imageData, filename),
  getAudiosPath: () => ipcRenderer.invoke("audios:getPath"),
  // Storage path
  getStoragePath: () => ipcRenderer.invoke("storage:getPath"),
  vaultFileExists: (relativePath: string) =>
    ipcRenderer.invoke("storage:fileExists", relativePath),
  readVaultFile: (relativePath: string) =>
    ipcRenderer.invoke("storage:readFile", relativePath),
  writeVaultFile: (relativePath: string, data: string) =>
    ipcRenderer.invoke("storage:writeFile", relativePath, data),
  changeStoragePath: () => ipcRenderer.invoke("storage:changePath"),
  clearAllData: () => ipcRenderer.invoke("storage:clearAll"),
  openTrashFolder: () => ipcRenderer.invoke("storage:openTrash"),
  openVaultFolder: () => ipcRenderer.invoke("storage:openVault"),
  getVaultBackupStatus: () => ipcRenderer.invoke("backups:getStatus"),
  createVaultBackup: () => ipcRenderer.invoke("backups:createNow"),
  // Trash
  loadTrash: () => ipcRenderer.invoke("trash:load"),
  restoreFromTrash: (id: string) => ipcRenderer.invoke("trash:restore", id),
  deleteFromTrash: (id: string) => ipcRenderer.invoke("trash:delete", id),
  emptyTrash: () => ipcRenderer.invoke("trash:empty"),
  cleanupTrash: () => ipcRenderer.invoke("trash:cleanup"),
  // Pulses
  loadPulses: () => ipcRenderer.invoke("pulses:load"),
  loadPulseItems: () => ipcRenderer.invoke("pulses:loadItems"),
  markPulseItemSeen: (id: string) =>
    ipcRenderer.invoke("pulses:markItemSeen", id),
  onNewPulseItem: (callback: (item: StoredPulseItem) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      item: StoredPulseItem,
    ) => callback(item);
    ipcRenderer.on("new-pulse-item", listener);
    return () => ipcRenderer.removeListener("new-pulse-item", listener);
  },
  // Auto updates
  checkForUpdates: () => ipcRenderer.invoke("updates:check"),
  downloadUpdate: () => ipcRenderer.invoke("updates:download"),
  installUpdate: () => ipcRenderer.invoke("updates:install"),
  getUpdateStatus: () => ipcRenderer.invoke("updates:status"),
  onUpdateStatus,
  // Aliases for compatibility
  updaterCheck: () => ipcRenderer.invoke("updates:check"),
  updaterInstall: () => ipcRenderer.invoke("updates:install"),
  onUpdaterEvent: onUpdateStatus,
});

// Type declarations for TypeScript
declare global {
  interface Window {
    electronAPI: {
      getVersion: () => Promise<string>;
      getName: () => Promise<string>;
      getPlatform: () => string;
      getSystemVersion: () => string;
      minimizeWindow: () => Promise<void>;
      maximizeWindow: () => Promise<void>;
      closeWindow: () => Promise<void>;
      isMaximized: () => Promise<boolean>;
      getSettings: () => Promise<Record<string, unknown>>;
      setSettings: (
        patch: Record<string, unknown>,
      ) => Promise<Record<string, unknown>>;
      changeStartupSettings?: (openOnStartup: boolean) => Promise<void>;
      setNativeTheme: (theme: string) => Promise<void>;
      getWindowsAccentColor: () => Promise<string | null>;
      onAccentColorChanged?: (callback: (color: string) => void) => () => void;
      // Items storage
      loadItems: () => Promise<StoredItem[]>;
      saveItems: (items: StoredItem[]) => Promise<{ success: boolean }>;
      addItem: (
        item: StoredItem,
      ) => Promise<{ success: boolean; items: StoredItem[] }>;
      deleteItem: (
        id: string,
      ) => Promise<{ success: boolean; items: StoredItem[] }>;
      updateItem: (
        item: StoredItem,
      ) => Promise<{ success: boolean; items: StoredItem[] }>;
      fetchMetadata?: (
        url: string,
        itemId?: string,
      ) => Promise<{
        title?: string;
        siteName?: string;
        description?: string;
        image?: string;
      }>;
      // Folders & Pages
      loadFolders: () => Promise<StoredFolder[]>;
      saveFolders: (folders: StoredFolder[]) => Promise<{ success: boolean }>;
      loadPages: () => Promise<StoredPage[]>;
      savePages: (pages: StoredPage[]) => Promise<{ success: boolean }>;
      // Image storage
      saveImage: (
        imageData: string,
        filename: string,
      ) => Promise<{
        success: boolean;
        path?: string;
        size?: number;
        error?: string;
      }>;
      getImagesPath: () => Promise<string>;
      // Audio storage
      saveAudio: (
        audioData: string,
        filename: string,
      ) => Promise<{
        success: boolean;
        path?: string;
        size?: number;
        error?: string;
      }>;
      saveAudioImage: (
        imageData: string,
        filename: string,
      ) => Promise<{
        success: boolean;
        path?: string;
        size?: number;
        error?: string;
      }>;
      getAudiosPath: () => Promise<string>;
      // Storage path
      getStoragePath: () => Promise<string>;
      vaultFileExists?: (relativePath: string) => Promise<{
        success: boolean;
        exists: boolean;
        path?: string;
        updatedAt?: string;
        size?: number;
        error?: string;
      }>;
      readVaultFile?: (relativePath: string) => Promise<{
        success: boolean;
        path?: string;
        data?: string;
        mimeType?: string;
        size?: number;
        updatedAt?: string;
        error?: string;
      }>;
      writeVaultFile?: (
        relativePath: string,
        data: string,
      ) => Promise<{
        success: boolean;
        path?: string;
        size?: number;
        error?: string;
      }>;
      changeStoragePath: () => Promise<{
        success: boolean;
        path?: string;
        canceled?: boolean;
        error?: string;
      }>;
      clearAllData: () => Promise<{ success: boolean }>;
      openTrashFolder: () => Promise<{ success: boolean; error?: string }>;
      openVaultFolder: () => Promise<{ success: boolean; error?: string }>;
      getVaultBackupStatus?: () => Promise<{
        frequency: "off" | "hourly" | "daily" | "weekly";
        retention: number | "infinite";
        backupsPath: string;
        lastBackupAt?: string;
      }>;
      createVaultBackup?: () => Promise<{
        success: boolean;
        path?: string;
        error?: string;
      }>;
      // Trash
      loadTrash: () => Promise<TrashedItem[]>;
      restoreFromTrash: (
        id: string,
      ) => Promise<{ success: boolean; item?: StoredItem }>;
      deleteFromTrash: (id: string) => Promise<{ success: boolean }>;
      emptyTrash: () => Promise<{ success: boolean }>;
      cleanupTrash: () => Promise<{ success: boolean; deletedCount: number }>;
      // Pulses
      loadPulses: () => Promise<StoredPulse[]>;
      loadPulseItems: () => Promise<StoredPulseItem[]>;
      markPulseItemSeen: (id: string) => Promise<{
        success: boolean;
        item?: StoredPulseItem;
        error?: string;
      }>;
      onNewPulseItem: (callback: (item: StoredPulseItem) => void) => () => void;
      onTabShortcut: (callback: (shortcut: TabShortcut) => void) => () => void;
      // Auto updates
      checkForUpdates: () => Promise<
        | { ok: true; status: string; version?: string }
        | { ok: false; reason: string }
      >;
      downloadUpdate: () => Promise<{
        ok: boolean;
        reason?: string;
        message?: string;
      }>;
      installUpdate: () => Promise<{ ok: boolean; reason?: string }>;
      getUpdateStatus: () => Promise<UpdateStatusPayload>;
      onUpdateStatus: (callback: UpdateStatusListener) => () => void;
      // Aliases for compatibility
      updaterCheck: () => Promise<
        | { ok: true; status: string; version?: string }
        | { ok: false; reason: string }
      >;
      updaterInstall: () => Promise<{ ok: boolean; reason?: string }>;
      onUpdaterEvent: (callback: UpdateStatusListener) => () => void;
    };
  }
}
