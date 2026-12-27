"use client";

import { getActiveSession, type AuthSession } from "@/lib/auth";
import { getBillingEntitlements, hasBillingSyncAccess } from "@/lib/billing";
import { getElectronAPI } from "@/lib/electron";
import {
  createAuthedSupabaseBrowserClient,
  getSupabaseHeaders,
  readSupabaseError,
  supabaseConfig,
  VAULT_ASSETS_BUCKET,
} from "@/lib/supabase";
import {
  clearPendingDeletions,
  getPendingDeletions,
  requireCompatibleSyncAccount,
  SyncAccountMismatchError,
  type PendingSyncDeletion,
} from "@/lib/syncAccount";

export type SyncCollection = "items" | "folders" | "pages" | "settings";

export interface SyncRecordBase {
  id: string;
  createdAt?: string;
  updatedAt?: string;
}

export type SyncableRecord = SyncRecordBase & Record<string, unknown>;

export interface SyncSnapshot {
  items: SyncRecordBase[];
  folders: SyncRecordBase[];
  pages: SyncRecordBase[];
  settings?: SyncRecordBase[];
}

export interface VaultRecordRow {
  collection: SyncCollection;
  record_id: string;
  payload: Record<string, unknown> | null;
  updated_at: string;
  deleted_at: string | null;
}

export interface SyncResult {
  success: boolean;
  error?: string;
  mediaErrors?: string[];
  pushed: number;
  pulled: number;
  deleted: number;
  snapshot: SyncSnapshot;
}

interface VaultFileResult {
  success: boolean;
  exists?: boolean;
  path?: string;
  data?: string;
  mimeType?: string;
  size?: number;
  updatedAt?: string;
  error?: string;
}

interface VaultFileApi {
  getStoragePath?: () => Promise<string>;
  vaultFileExists?: (relativePath: string) => Promise<VaultFileResult>;
  readVaultFile?: (relativePath: string) => Promise<VaultFileResult>;
  writeVaultFile?: (
    relativePath: string,
    data: string,
  ) => Promise<VaultFileResult>;
}

const SYNCABLE_ASSET_PREFIXES = ["images/", "audios/", "metadata/"];
const ASSET_MANIFEST_PREFIX = "vaulty-sync-assets-v1:";
interface AssetFingerprint {
  stat: string | null;
  digest: string | null;
}
const assetManifests = new Map<string, Record<string, AssetFingerprint>>();
const assetOperations = new Map<string, Promise<void>>();

async function assetManifestKey(
  session: AuthSession,
  api: VaultFileApi,
): Promise<string> {
  const vaultPath = api.getStoragePath ? await api.getStoragePath() : "";
  return `${ASSET_MANIFEST_PREFIX}${JSON.stringify([
    supabaseConfig.url,
    session.user.id,
    vaultPath,
  ])}`;
}

function readAssetManifest(key: string): Record<string, AssetFingerprint> {
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(key);
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const manifest = Object.fromEntries(
          Object.entries(parsed).filter(
            ([, value]) =>
              value &&
              typeof value === "object" &&
              (value.stat === null || typeof value.stat === "string") &&
              (value.digest === null || typeof value.digest === "string"),
          ),
        ) as Record<string, AssetFingerprint>;
        assetManifests.set(key, manifest);
        return manifest;
      }
    } catch {
      // A blocked or full localStorage must not stop file synchronization.
    }
  }
  return assetManifests.get(key) ?? {};
}

function rememberSyncedAsset(
  manifestKey: string,
  relativePath: string,
  fingerprint: AssetFingerprint,
): void {
  if (!fingerprint.stat && !fingerprint.digest) return;
  const manifest = {
    ...readAssetManifest(manifestKey),
    [relativePath]: fingerprint,
  };
  assetManifests.set(manifestKey, manifest);
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(manifestKey, JSON.stringify(manifest));
  } catch {
    // Keep the in-memory manifest so this session can still avoid repeat uploads.
  }
}

function assetStatFingerprint(file: VaultFileResult): string | null {
  if (
    typeof file.size !== "number" ||
    !Number.isFinite(file.size) ||
    file.size < 0 ||
    !file.updatedAt ||
    !Number.isFinite(Date.parse(file.updatedAt))
  ) {
    return null;
  }
  return `stat:${file.size}:${file.updatedAt}`;
}

async function assetFingerprint(
  file: VaultFileResult,
): Promise<AssetFingerprint> {
  const stat = assetStatFingerprint(file);
  if (!file.data || !globalThis.crypto?.subtle) return { stat, digest: null };
  // Ignore the MIME header: Storage and the local bridge can infer different types
  // for identical file contents. Metadata refreshes may also rewrite the same bytes.
  const contents = file.data.slice(file.data.indexOf(",") + 1);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(contents),
  );
  return {
    stat,
    digest: Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join(""),
  };
}

async function withAssetOperation(
  manifestKey: string,
  relativePath: string,
  operation: () => Promise<void>,
): Promise<void> {
  const key = JSON.stringify([manifestKey, relativePath]);
  const previous = assetOperations.get(key) ?? Promise.resolve();
  const task = previous.catch(() => undefined).then(operation);
  assetOperations.set(key, task);
  try {
    await task;
  } finally {
    if (assetOperations.get(key) === task) assetOperations.delete(key);
  }
}

function describeSyncError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();

  if (lower.includes("vault_records") && lower.includes("schema cache")) {
    return "Vaulty sync tables are missing. Run supabase/vaulty_sync.sql in your Supabase SQL editor, then try Sync now again.";
  }

  if (lower.includes("vault_records_collection_check")) {
    return "Vaulty sync needs the updated schema for settings sync. Run the latest supabase/vaulty_sync.sql in your Supabase SQL editor, then try Sync now again.";
  }

  if (error instanceof SyncAccountMismatchError) {
    return error.message;
  }

  if (
    lower.includes("row-level security") ||
    lower.includes("permission denied") ||
    lower.includes("violates row-level security")
  ) {
    return "Sync requires an active Vaulty Sync plan or Supporter role. Subscribe in Settings > Sync, then try again.";
  }

  return message;
}

function isVaultAssetPath(value: unknown): value is string {
  if (typeof value !== "string") return false;

  const normalized = value.trim().replace(/\\/g, "/");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.includes("://") ||
    normalized.includes("..")
  ) {
    return false;
  }

  return SYNCABLE_ASSET_PREFIXES.some((prefix) =>
    normalized.startsWith(prefix),
  );
}

function normalizeAssetPath(value: string): string {
  return value.trim().replace(/\\/g, "/");
}

function getRecordAssetPaths(record: unknown): string[] {
  const paths = new Set<string>();
  const data =
    record && typeof record === "object"
      ? (record as Record<string, unknown>)
      : {};

  if (isVaultAssetPath(data.imageUrl)) {
    paths.add(normalizeAssetPath(data.imageUrl));
  }

  if (Array.isArray(data.imageUrls)) {
    for (const imageUrl of data.imageUrls) {
      if (isVaultAssetPath(imageUrl)) {
        paths.add(normalizeAssetPath(imageUrl));
      }
    }
  }

  const metadata =
    data.metadata && typeof data.metadata === "object"
      ? (data.metadata as Record<string, unknown>)
      : null;

  if (metadata && isVaultAssetPath(metadata.image)) {
    paths.add(normalizeAssetPath(metadata.image));
  }

  return [...paths];
}

function getAssetPaths(records: unknown[]): string[] {
  return [...new Set(records.flatMap(getRecordAssetPaths))];
}

function objectPathForAsset(userId: string, relativePath: string): string {
  return `${userId}/${relativePath}`;
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const response = await fetch(dataUrl);
  return response.blob();
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(reader.error ?? new Error("File read failed."));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(blob);
  });
}

async function uploadVaultAsset(
  session: AuthSession,
  api: VaultFileApi,
  relativePath: string,
  manifestKey: string,
  localFile?: VaultFileResult,
): Promise<void> {
  if (!api.readVaultFile) return;

  // The stat check avoids reading and encoding unchanged files during reconciliation.
  if (api.vaultFileExists) {
    const local = localFile ?? (await api.vaultFileExists(relativePath));
    if (!local.success) {
      throw new Error(local.error ?? `Could not check ${relativePath}.`);
    }
    const fingerprint = local.exists ? assetStatFingerprint(local) : null;
    if (
      fingerprint &&
      readAssetManifest(manifestKey)[relativePath]?.stat === fingerprint
    ) {
      return;
    }
  }

  const file = await api.readVaultFile(relativePath);
  if (!file.success || !file.data) {
    throw new Error(file.error ?? `Could not read ${relativePath}.`);
  }

  const fingerprint = await assetFingerprint(file);
  if (
    fingerprint.digest &&
    readAssetManifest(manifestKey)[relativePath]?.digest === fingerprint.digest
  ) {
    rememberSyncedAsset(manifestKey, relativePath, fingerprint);
    return;
  }

  const client = await createAuthedSupabaseBrowserClient(session);
  const blob = await dataUrlToBlob(file.data);
  const { error } = await client.storage
    .from(VAULT_ASSETS_BUCKET)
    .upload(objectPathForAsset(session.user.id, relativePath), blob, {
      contentType: file.mimeType || blob.type || "application/octet-stream",
      upsert: true,
    });

  if (error) {
    throw new Error(error.message);
  }
  rememberSyncedAsset(manifestKey, relativePath, fingerprint);
}

async function downloadVaultAsset(
  session: AuthSession,
  api: VaultFileApi,
  relativePath: string,
  manifestKey: string,
): Promise<void> {
  if (!api.writeVaultFile) return;

  const client = await createAuthedSupabaseBrowserClient(session);
  const { data, error } = await client.storage
    .from(VAULT_ASSETS_BUCKET)
    .download(objectPathForAsset(session.user.id, relativePath));

  if (error) {
    throw new Error(error.message);
  }

  const dataUrl = await blobToDataUrl(data);
  const result = await api.writeVaultFile(relativePath, dataUrl);
  if (!result.success) {
    throw new Error(result.error ?? `Could not write ${relativePath}.`);
  }
  // A downloaded file already exists in Storage; do not upload it on the next sync.
  const local = api.readVaultFile
    ? await api.readVaultFile(relativePath)
    : null;
  if (
    local?.success &&
    local.data?.slice(local.data.indexOf(",") + 1) ===
      dataUrl.slice(dataUrl.indexOf(",") + 1)
  ) {
    rememberSyncedAsset(
      manifestKey,
      relativePath,
      await assetFingerprint(local),
    );
  }
}

export async function pushAssetsForItems(
  records: unknown[],
): Promise<string[]> {
  const session = await getSyncSession();
  const api = getElectronAPI() as VaultFileApi | null;
  if (!session || !api?.readVaultFile) return [];

  const manifestKey = await assetManifestKey(session, api);
  const errors: string[] = [];
  for (const relativePath of getAssetPaths(records)) {
    try {
      await withAssetOperation(manifestKey, relativePath, () =>
        uploadVaultAsset(session, api, relativePath, manifestKey),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`${relativePath}: ${message}`);
    }
  }

  return errors;
}

export async function syncAssetsForItems(
  records: unknown[],
): Promise<string[]> {
  const session = await getSyncSession();
  const api = getElectronAPI() as VaultFileApi | null;
  if (!session || !api?.vaultFileExists) return [];

  const manifestKey = await assetManifestKey(session, api);
  const errors: string[] = [];
  for (const relativePath of getAssetPaths(records)) {
    try {
      await withAssetOperation(manifestKey, relativePath, async () => {
        const local = await api.vaultFileExists!(relativePath);
        if (!local.success) {
          throw new Error(local.error ?? `Could not check ${relativePath}.`);
        }
        if (local.exists) {
          await uploadVaultAsset(
            session,
            api,
            relativePath,
            manifestKey,
            local,
          );
        } else {
          await downloadVaultAsset(session, api, relativePath, manifestKey);
        }
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`${relativePath}: ${message}`);
    }
  }

  return errors;
}

function vaultRecordsUrl(search?: URLSearchParams): string {
  const query = search ? `?${search.toString()}` : "";
  return `${supabaseConfig.url}/rest/v1/vault_records${query}`;
}

function vaultRecordsRpcUrl(name: string): string {
  return `${supabaseConfig.url}/rest/v1/rpc/${name}`;
}

function timestampMs(value?: string | null): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function recordUpdatedAt(record: SyncRecordBase): string {
  const fallback = new Date().toISOString();
  const value = record.updatedAt ?? record.createdAt;
  if (!value) return fallback;

  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? fallback : new Date(parsed).toISOString();
}

function withUpdatedAt<T extends SyncRecordBase>(
  record: T,
  updatedAt: string,
): T & { updatedAt: string } {
  return {
    ...record,
    updatedAt,
  };
}

async function getSyncSession(): Promise<AuthSession | null> {
  if (!supabaseConfig.isConfigured) return null;
  const session = await getActiveSession();
  if (session) {
    requireCompatibleSyncAccount(session.user.id);
  }
  return session;
}

function vaultRowsForCollection(
  session: AuthSession,
  collection: SyncCollection,
  records: SyncRecordBase[],
): Array<Record<string, unknown>> {
  return records.map((record) => {
    const updatedAt = recordUpdatedAt(record);
    return {
      user_id: session.user.id,
      collection,
      record_id: record.id,
      payload: withUpdatedAt(record, updatedAt),
      updated_at: updatedAt,
      deleted_at: null,
    };
  });
}

function vaultRowsForDeletions(
  session: AuthSession,
  deletions: PendingSyncDeletion[],
): Array<Record<string, unknown>> {
  return deletions.map((deletion) => ({
    user_id: session.user.id,
    collection: deletion.collection,
    record_id: deletion.recordId,
    payload: { id: deletion.recordId, updatedAt: deletion.deletedAt },
    updated_at: deletion.deletedAt,
    deleted_at: deletion.deletedAt,
  }));
}

async function safeUpsertFallback(
  session: AuthSession,
  rows: Array<Record<string, unknown>>,
  remoteRows?: VaultRecordRow[],
): Promise<number> {
  // The legacy API cannot perform a timestamp-conditional bulk upsert. Read
  // once and only patch newer rows, while retaining the server-side condition
  // to protect against another device editing between the read and write.
  const existing = remoteRows ?? (await pullVaultRows(session));
  const candidates = newerVaultRows(rows, existing);
  if (candidates.length === 0) return 0;
  const existingKeys = new Set(existing.map(vaultRowKey));
  const newRows = candidates.filter(
    (row) => !existingKeys.has(vaultRowKey(row)),
  );
  let affected = 0;

  if (newRows.length > 0) {
    const insertSearch = new URLSearchParams({
      on_conflict: "user_id,collection,record_id",
    });
    const insertResponse = await fetch(vaultRecordsUrl(insertSearch), {
      method: "POST",
      headers: {
        ...getSupabaseHeaders(session.accessToken),
        Prefer: "resolution=ignore-duplicates,return=representation",
      },
      body: JSON.stringify(newRows),
    });

    if (!insertResponse.ok) {
      throw new Error(await readSupabaseError(insertResponse));
    }

    const inserted = (await insertResponse.json()) as VaultRecordRow[];
    affected = inserted.length;
    // Newly inserted rows need no PATCH. Conflicting inserts still need the
    // guarded PATCH below because another device may have inserted first.
    const insertedKeys = new Set(inserted.map(vaultRowKey));
    rows = candidates.filter((row) => !insertedKeys.has(vaultRowKey(row)));
  } else {
    rows = candidates;
  }

  for (const row of rows) {
    const collection = String(row.collection ?? "");
    const recordId = String(row.record_id ?? "");
    const updatedAt = String(row.updated_at ?? "");
    const search = new URLSearchParams({
      user_id: `eq.${session.user.id}`,
      collection: `eq.${collection}`,
      record_id: `eq.${recordId}`,
      updated_at: `lt.${updatedAt}`,
    });
    const response = await fetch(vaultRecordsUrl(search), {
      method: "PATCH",
      headers: {
        ...getSupabaseHeaders(session.accessToken),
        Prefer: "return=representation",
      },
      body: JSON.stringify({
        payload: row.payload,
        updated_at: row.updated_at,
        deleted_at: row.deleted_at,
      }),
    });

    if (!response.ok) {
      throw new Error(await readSupabaseError(response));
    }

    const updated = (await response.json()) as unknown[];
    affected += updated.length;
  }

  return affected;
}

function vaultRowKey(row: {
  collection?: unknown;
  record_id?: unknown;
}): string {
  return JSON.stringify([row.collection, row.record_id]);
}

function newerVaultRows(
  rows: Array<Record<string, unknown>>,
  remoteRows: VaultRecordRow[],
): Array<Record<string, unknown>> {
  const remote = new Map(remoteRows.map((row) => [vaultRowKey(row), row]));
  return rows.filter((row) => {
    const existing = remote.get(vaultRowKey(row));
    return (
      !existing ||
      timestampMs(String(row.updated_at)) > timestampMs(existing.updated_at)
    );
  });
}

// Retry occasionally so installing the RPC takes effect without restarting.
let missingRpcUntil = 0;
const MISSING_RPC_RETRY_MS = 5 * 60 * 1000;

async function upsertVaultRows(
  session: AuthSession,
  rows: Array<Record<string, unknown>>,
  remoteRows?: VaultRecordRow[],
): Promise<number> {
  if (remoteRows) rows = newerVaultRows(rows, remoteRows);
  if (rows.length === 0) return 0;
  if (Date.now() < missingRpcUntil) {
    return safeUpsertFallback(session, rows, remoteRows);
  }

  const response = await fetch(vaultRecordsRpcUrl("upsert_vault_records"), {
    method: "POST",
    headers: getSupabaseHeaders(session.accessToken),
    body: JSON.stringify({
      records: rows.map((row) => {
        const record = { ...row };
        delete record.user_id;
        return record;
      }),
    }),
  });

  if (response.ok) {
    missingRpcUntil = 0;
    const affected = (await response.json()) as unknown;
    return typeof affected === "number" && Number.isFinite(affected)
      ? affected
      : 0;
  }

  const message = await readSupabaseError(response);
  const lower = message.toLowerCase();
  const isMissingRpc =
    response.status === 404 ||
    (lower.includes("upsert_vault_records") &&
      (lower.includes("schema cache") || lower.includes("could not find")));

  if (isMissingRpc) {
    missingRpcUntil = Date.now() + MISSING_RPC_RETRY_MS;
    return safeUpsertFallback(session, rows, remoteRows);
  }

  throw new Error(message);
}

export async function pushCollectionRecords(
  collection: SyncCollection,
  records: SyncRecordBase[],
): Promise<number> {
  const session = await getSyncSession();
  if (!session || records.length === 0) return 0;

  return upsertVaultRows(
    session,
    vaultRowsForCollection(session, collection, records),
  );
}

export async function pushDeletedRecord(
  collection: SyncCollection,
  recordId: string,
  deletedAt = new Date().toISOString(),
): Promise<number> {
  const session = await getSyncSession();
  if (!session || !recordId) return 0;

  const deletions = [{ collection, recordId, deletedAt }];
  const affected = await upsertVaultRows(
    session,
    vaultRowsForDeletions(session, deletions),
  );
  clearPendingDeletions(session.user.id, deletions);
  return affected;
}

export async function pushDeletedRecords(
  collection: SyncCollection,
  deletions: Array<string | PendingSyncDeletion>,
): Promise<number> {
  const unique = new Map<string, PendingSyncDeletion>();
  for (const deletion of deletions) {
    const normalized =
      typeof deletion === "string"
        ? {
            collection,
            recordId: deletion,
            deletedAt: new Date().toISOString(),
          }
        : deletion;
    if (normalized.recordId) {
      unique.set(normalized.recordId, normalized);
    }
  }

  const session = await getSyncSession();
  const pending = [...unique.values()];
  if (!session || pending.length === 0) return 0;

  const affected = await upsertVaultRows(
    session,
    vaultRowsForDeletions(session, pending),
  );
  clearPendingDeletions(session.user.id, pending);
  return affected;
}

async function pullVaultRows(session: AuthSession): Promise<VaultRecordRow[]> {
  const pageSize = 1000;
  const rows: VaultRecordRow[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const search = new URLSearchParams({
      select: "collection,record_id,payload,updated_at,deleted_at",
      user_id: `eq.${session.user.id}`,
      order: "updated_at.asc,collection.asc,record_id.asc",
      limit: String(pageSize),
      offset: String(offset),
    });
    const response = await fetch(vaultRecordsUrl(search), {
      method: "GET",
      headers: getSupabaseHeaders(session.accessToken),
    });

    if (!response.ok) {
      throw new Error(await readSupabaseError(response));
    }

    const page = (await response.json()) as VaultRecordRow[];
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

export async function pullVaultRecords(): Promise<VaultRecordRow[]> {
  const session = await getSyncSession();
  if (!session) {
    throw new Error("Sign in before syncing.");
  }
  return pullVaultRows(session);
}

export async function subscribeToVaultRecordChanges(
  onChange: () => void,
  signal?: AbortSignal,
  onDisconnect?: () => void,
): Promise<() => void> {
  signal?.throwIfAborted();
  const session = await getSyncSession();
  signal?.throwIfAborted();
  if (!session) {
    throw new Error("Sign in before starting live sync.");
  }

  const client = await createAuthedSupabaseBrowserClient(session);
  signal?.throwIfAborted();
  await client.realtime.setAuth(session.accessToken);
  signal?.throwIfAborted();

  // The SDK reuses channels by topic. A replacement effect can start before the
  // previous channel finishes leaving, so each subscription needs its own topic.
  const channel = client.channel(
    `vault-records:${session.user.id}:${crypto.randomUUID()}`,
  );
  let removed = false;
  let removal: Promise<unknown> | undefined;
  let timeout: number | undefined;
  let handleAbort: (() => void) | undefined;
  let subscribed = false;
  let disconnected = false;

  const clearSubscriptionTimeout = () => {
    if (timeout !== undefined) {
      window.clearTimeout(timeout);
      timeout = undefined;
    }
  };
  const unsubscribe = () => {
    if (!removed) {
      removed = true;
      clearSubscriptionTimeout();
      if (handleAbort) signal?.removeEventListener("abort", handleAbort);
      removal = client.removeChannel(channel);
    }
    return removal;
  };

  try {
    await new Promise<void>((resolve, reject) => {
      handleAbort = () => {
        reject(signal?.reason);
        void unsubscribe();
      };
      signal?.addEventListener("abort", handleAbort, { once: true });
      if (signal?.aborted) {
        handleAbort();
        return;
      }

      timeout = window.setTimeout(() => {
        reject(new Error("Vaulty realtime subscription timed out."));
      }, 12_000);

      channel
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "vault_records",
            filter: `user_id=eq.${session.user.id}`,
          },
          () => {
            if (!removed) onChange();
          },
        )
        .subscribe((status, error) => {
          if (status === "SUBSCRIBED") {
            subscribed = true;
            clearSubscriptionTimeout();
            resolve();
          } else if (
            status === "CHANNEL_ERROR" ||
            status === "TIMED_OUT" ||
            status === "CLOSED"
          ) {
            if (removed) return;
            if (subscribed) {
              if (!disconnected) {
                disconnected = true;
                onDisconnect?.();
              }
              return;
            }
            reject(new Error(
              `Vaulty realtime subscription failed: ${status}.${error?.message ? ` ${error.message}` : ""}`,
              { cause: error },
            ));
          }
        });
    });
    signal?.throwIfAborted();
  } catch (err) {
    await unsubscribe();
    throw err;
  }

  return () => {
    void unsubscribe();
  };
}

export function mergeCollectionRecords<T extends SyncRecordBase>(
  collection: SyncCollection,
  localRecords: T[],
  remoteRows: VaultRecordRow[],
): { records: T[]; pulled: number; deleted: number } {
  const merged = new Map<string, T>();

  for (const record of localRecords) {
    merged.set(record.id, record);
  }

  let pulled = 0;
  let deleted = 0;

  for (const row of remoteRows) {
    if (row.collection !== collection) continue;

    const local = merged.get(row.record_id);
    const localUpdatedAt = timestampMs(local?.updatedAt ?? local?.createdAt);
    const remoteUpdatedAt = timestampMs(row.updated_at);

    if (row.deleted_at) {
      if (!local || remoteUpdatedAt >= localUpdatedAt) {
        if (local) deleted += 1;
        merged.delete(row.record_id);
      }
      continue;
    }

    // Older desktop folder loaders dropped sidebarOrder without changing the
    // timestamp. Recover that missing metadata from an otherwise equal version.
    const remoteOrder = row.payload?.sidebarOrder;
    const localOrder = (local as SyncableRecord | undefined)?.sidebarOrder;
    if (
      local &&
      (collection === "folders" || collection === "pages") &&
      remoteUpdatedAt === localUpdatedAt &&
      typeof remoteOrder === "number" &&
      Number.isFinite(remoteOrder) &&
      !(typeof localOrder === "number" && Number.isFinite(localOrder))
    ) {
      merged.set(row.record_id, { ...local, sidebarOrder: remoteOrder });
      pulled += 1;
      continue;
    }

    if (!local || remoteUpdatedAt > localUpdatedAt) {
      const payload = row.payload ?? {};

      merged.set(
        row.record_id,
        withUpdatedAt(
          {
            ...payload,
            id: row.record_id,
          } as T,
          row.updated_at,
        ),
      );
      pulled += 1;
    }
  }

  return { records: [...merged.values()], pulled, deleted };
}

function sortItems<T extends SyncRecordBase>(records: T[]): T[] {
  return [...records].sort(
    (a, b) => timestampMs(b.createdAt) - timestampMs(a.createdAt),
  );
}

export async function syncVaultSnapshot(
  snapshot: SyncSnapshot,
): Promise<SyncResult> {
  const emptyResult: SyncResult = {
    success: false,
    pushed: 0,
    pulled: 0,
    deleted: 0,
    snapshot,
  };

  if (!supabaseConfig.isConfigured) {
    return { ...emptyResult, error: "Supabase is not configured." };
  }

  const session = await getActiveSession();
  if (!session) {
    return { ...emptyResult, error: "Sign in before syncing." };
  }

  try {
    requireCompatibleSyncAccount(session.user.id);
    const entitlements = await getBillingEntitlements();
    if (!hasBillingSyncAccess(entitlements)) {
      return {
        ...emptyResult,
        error:
          "Sync requires an active Vaulty Sync plan or Supporter role. Subscribe in Settings > Sync, then try again.",
      };
    }

    const remoteRows = await pullVaultRows(session);
    const pendingDeletions = getPendingDeletions(session.user.id);
    const deletedRows = vaultRowsForDeletions(session, pendingDeletions);
    const pushedDeletions = await upsertVaultRows(
      session,
      deletedRows,
      remoteRows,
    );
    clearPendingDeletions(session.user.id, pendingDeletions);

    // Apply our pending tombstones to this snapshot too, so a deleted local
    // record cannot be reintroduced by the earlier remote read.
    const effectiveRows = new Map(
      remoteRows.map((row) => [vaultRowKey(row), row]),
    );
    for (const row of newerVaultRows(deletedRows, remoteRows)) {
      effectiveRows.set(vaultRowKey(row), row as unknown as VaultRecordRow);
    }
    const mergeRows = [...effectiveRows.values()];
    const items = mergeCollectionRecords("items", snapshot.items, mergeRows);
    const folders = mergeCollectionRecords(
      "folders",
      snapshot.folders,
      mergeRows,
    );
    const pages = mergeCollectionRecords("pages", snapshot.pages, mergeRows);
    const settings = mergeCollectionRecords(
      "settings",
      snapshot.settings ?? [],
      mergeRows,
    );
    const mergedSnapshot: SyncSnapshot = {
      items: sortItems(items.records),
      folders: folders.records,
      pages: pages.records,
      settings: settings.records,
    };

    const activeRows = [
      ...vaultRowsForCollection(session, "items", mergedSnapshot.items),
      ...vaultRowsForCollection(session, "folders", mergedSnapshot.folders),
      ...vaultRowsForCollection(session, "pages", mergedSnapshot.pages),
      ...vaultRowsForCollection(
        session,
        "settings",
        mergedSnapshot.settings ?? [],
      ),
    ];
    const pushedRecords = await upsertVaultRows(session, activeRows, mergeRows);

    return {
      success: true,
      pushed: pushedDeletions + pushedRecords,
      pulled: items.pulled + folders.pulled + pages.pulled + settings.pulled,
      deleted:
        items.deleted + folders.deleted + pages.deleted + settings.deleted,
      snapshot: mergedSnapshot,
    };
  } catch (err) {
    return {
      ...emptyResult,
      error: describeSyncError(err),
    };
  }
}
