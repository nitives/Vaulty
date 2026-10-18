// Keep the version in the cache key: vectors from different models must never mix.
export const IMAGE_INDEX_VERSION = "clip-vit-b32-q8-ocr-v1";
export const CLIP_MODEL_ID = "Xenova/clip-vit-base-patch32";
export const CLIP_MODEL_REVISION = "d15189d";
export const EMBEDDING_DIMENSIONS = 512;
export const MIN_IMAGE_SIMILARITY = 0.22;

export interface IndexedImage {
  key: string;
  itemId: string;
  embedding?: number[];
  text?: string;
}

export function imageIndexKey(itemId: string, source: string): string {
  // Browser-only vaults use data URLs. Never duplicate entire images in index keys.
  let first = 2166136261;
  let second = 3335557771;
  for (let i = 0; i < source.length; i++) {
    first = Math.imul(first ^ source.charCodeAt(i), 16777619);
    second = Math.imul(second ^ source.charCodeAt(i), 2246822519);
  }
  const fingerprint = [first, second]
    .map((n) => (n >>> 0).toString(16).padStart(8, "0"))
    .join("");
  return JSON.stringify([
    IMAGE_INDEX_VERSION,
    itemId,
    source.length,
    fingerprint,
  ]);
}

export function normalizeEmbedding(values: ArrayLike<number>): number[] {
  if (values.length !== EMBEDDING_DIMENSIONS)
    throw new Error("Invalid CLIP vector size");
  const vector = Array.from(values);
  const norm = Math.hypot(...vector);
  if (
    !Number.isFinite(norm) ||
    norm === 0 ||
    vector.some((v) => !Number.isFinite(v))
  ) {
    throw new Error("Invalid CLIP embedding");
  }
  return vector.map((v) => v / norm);
}

export function scoreImages(
  images: Iterable<IndexedImage>,
  query: number[],
): Map<string, number> {
  const scores = new Map<string, number>();
  for (const image of images) {
    if (image.embedding?.length !== query.length) continue;
    const score = image.embedding.reduce((sum, v, i) => sum + v * query[i], 0);
    // A group matches its best image, rather than averaging away relevant members.
    if (Number.isFinite(score) && score >= MIN_IMAGE_SIMILARITY) {
      scores.set(image.itemId, Math.max(scores.get(image.itemId) ?? -1, score));
    }
  }
  return scores;
}

const DATABASE = "vaulty-image-search";
let database: Promise<IDBDatabase> | undefined;
function openDatabase(): Promise<IDBDatabase> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("images", { keyPath: "key" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    database = undefined;
    throw error;
  });
  return database;
}

export async function readImageIndex(): Promise<IndexedImage[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction("images").objectStore("images").getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function writeImageIndex(record: IndexedImage): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("images", "readwrite");
    tx.objectStore("images").put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function pruneImageIndex(validKeys: Set<string>): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("images", "readwrite");
    const store = tx.objectStore("images");
    const request = store.openKeyCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      if (!validKeys.has(String(cursor.key))) store.delete(cursor.primaryKey);
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** Remove obsolete vision weights left by older releases without downloading anything. */
export async function cleanUnusedVisionCache(): Promise<void> {
  if (typeof caches === "undefined") return;
  for (const name of await caches.keys()) {
    if (!name.includes("transformers-cache")) continue;
    const cache = await caches.open(name);
    for (const request of await cache.keys()) {
      if (!request.url.includes(CLIP_MODEL_ID)) await cache.delete(request);
    }
  }
}
