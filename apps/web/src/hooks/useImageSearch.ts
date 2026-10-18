"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Item } from "@/components/items/ItemCard";
import { resolveMediaUrl } from "@/lib/media";
import { parseSearchQuery } from "@/lib/search";
import {
  cleanUnusedVisionCache,
  imageIndexKey,
  pruneImageIndex,
  readImageIndex,
  scoreImages,
  writeImageIndex,
  type IndexedImage,
} from "@/lib/imageSearch";
import {
  type ImageAnalysis,
  analyzeImage,
  embedImageQuery,
  stopImageSearch,
} from "@/lib/imageSearchClient";

type ImageTarget = IndexedImage & { source: string };

export function useImageSearch(
  items: Item[],
  loading: boolean,
  query: string,
  visual: boolean,
  ocr: boolean,
) {
  const signature = useMemo(
    () =>
      JSON.stringify(
        items
          .filter((i) => i.type === "image")
          .flatMap((item) =>
            [
              ...new Set([
                ...(item.imageUrls ?? []),
                ...(item.imageUrl ? [item.imageUrl] : []),
              ]),
            ].map((source) => ({
              key: imageIndexKey(item.id, source),
              itemId: item.id,
              source,
            })),
          ),
      ),
    [items],
  );
  const targets = useMemo(
    () => JSON.parse(signature) as ImageTarget[],
    [signature],
  );
  const memoryIndex = useRef(new Map<string, IndexedImage>());
  const hydrated = useRef(false);
  const [records, setRecords] = useState<Map<string, IndexedImage>>(new Map());
  const [status, setStatus] = useState({
    completed: 0,
    total: 0,
    busy: false,
    error: "",
  });
  const [retry, setRetry] = useState(0);
  const attempts = useRef(new Map<string, string>());
  const jobs = useRef(new Map<string, Promise<ImageAnalysis>>());
  const queryCache = useRef(new Map<string, number[]>());
  const cleanQuery = parseSearchQuery(query).cleanQuery.trim();
  const [queryResult, setQueryResult] = useState({
    query: "",
    embedding: [] as number[],
    error: "",
    busy: false,
  });

  useEffect(() => () => stopImageSearch(), []);

  useEffect(() => {
    if (loading) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void run();
    }, 150);
    async function run() {
      let cache: IndexedImage[] = [];
      let storageError = "";
      try {
        if (!hydrated.current) {
          await cleanUnusedVisionCache();
          cache = await readImageIndex();
          // Keep hydration even if an upload replaces this effect before it finishes.
          for (const record of cache)
            memoryIndex.current.set(record.key, record);
          hydrated.current = true;
        }
        if (!cancelled)
          await pruneImageIndex(new Set(targets.map((t) => t.key)));
      } catch {
        storageError =
          "Image index could not be saved locally. Check available storage.";
      }
      if (cancelled) return;
      const valid = new Set(targets.map((t) => t.key));
      const index = new Map(
        [...cache, ...memoryIndex.current.values()]
          .filter((r) => valid.has(r.key))
          .map((r) => [r.key, r]),
      );
      memoryIndex.current = index;
      setRecords(new Map(index));
      const complete = (r: IndexedImage | undefined) =>
        (!visual || !!r?.embedding) && (!ocr || r?.text !== undefined);
      let completed = targets.filter((t) => complete(index.get(t.key))).length;
      let lastError = storageError;
      setStatus({
        completed,
        total: targets.length,
        busy: (visual || ocr) && completed < targets.length,
        error: lastError,
      });
      if (!visual && !ocr) {
        stopImageSearch();
        return;
      }
      for (const target of targets) {
        if (cancelled) break;
        const cached = index.get(target.key);
        const attempt = `${target.key}:${visual}:${ocr}:${retry}`;
        if (complete(cached)) continue;
        if (attempts.current.has(attempt)) {
          lastError ||=
            attempts.current.get(attempt) ||
            "Some images are not indexed yet. Retry to finish indexing.";
          continue;
        }
        // Share in-flight work if another upload changes the library during indexing.
        try {
          let job = jobs.current.get(attempt);
          if (!job) {
            job = (async () => {
              const url = await resolveMediaUrl(target.source);
              if (!url)
                throw new Error(
                  "Image file unavailable. Retry after the file has synced.",
                );
              const response = await fetch(url, {
                signal: AbortSignal.timeout(30_000),
              });
              if (!response.ok) throw new Error("Image file unavailable");
              return analyzeImage(
                await response.blob(),
                visual && !cached?.embedding,
                ocr && cached?.text === undefined,
              );
            })().finally(() => jobs.current.delete(attempt));
            jobs.current.set(attempt, job);
          }
          const result = await job;
          if (cancelled) break;
          attempts.current.set(attempt, result.error ?? "");
          const record: IndexedImage = {
            key: target.key,
            itemId: target.itemId,
            embedding: result.embedding ?? cached?.embedding,
            text: result.text ?? cached?.text,
          };
          index.set(target.key, record);
          memoryIndex.current = index;
          try {
            await writeImageIndex(record);
          } catch {
            lastError =
              "Image index could not be saved locally. Check available storage.";
          }
          if (cancelled) break;
          setRecords(new Map(index));
          if (complete(record)) completed++;
          if (result.error) lastError = result.error;
        } catch (error) {
          if (cancelled) break;
          lastError =
            error instanceof Error ? error.message : "Image indexing failed";
          attempts.current.set(attempt, lastError);
        }
        if (!cancelled)
          setStatus({
            completed,
            total: targets.length,
            busy: true,
            error: lastError,
          });
        // Give searches and input events a chance between images.
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      if (!cancelled)
        setStatus({
          completed,
          total: targets.length,
          busy: false,
          error: lastError,
        });
    }
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [targets, loading, visual, ocr, retry]);

  useEffect(() => {
    if (!visual || !cleanQuery || !targets.length) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setQueryResult({
        query: cleanQuery,
        embedding: [],
        error: "",
        busy: true,
      });
      try {
        let embedding = queryCache.current.get(cleanQuery);
        if (!embedding) {
          embedding = (await embedImageQuery(cleanQuery)).embedding;
          if (!embedding) throw new Error("Visual search unavailable");
          if (queryCache.current.size >= 32)
            queryCache.current.delete(queryCache.current.keys().next().value!);
          queryCache.current.set(cleanQuery, embedding);
        }
        if (!cancelled)
          setQueryResult({
            query: cleanQuery,
            embedding,
            error: "",
            busy: false,
          });
      } catch {
        if (!cancelled)
          setQueryResult({
            query: cleanQuery,
            embedding: [],
            error:
              "Visual search unavailable; text search still works. Retry when online.",
            busy: false,
          });
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [cleanQuery, visual, targets.length, retry]);

  const scores = useMemo(
    () =>
      visual && queryResult.query === cleanQuery && queryResult.embedding.length
        ? scoreImages(records.values(), queryResult.embedding)
        : new Map<string, number>(),
    [visual, queryResult, cleanQuery, records],
  );
  const texts = useMemo(() => {
    const result = new Map<string, string>();
    if (ocr)
      for (const record of records.values()) {
        if (record.text)
          result.set(
            record.itemId,
            `${result.get(record.itemId) ?? ""}\n${record.text}`.toLowerCase(),
          );
      }
    return result;
  }, [records, ocr]);
  return {
    scores,
    texts,
    status: {
      ...status,
      error:
        status.error ||
        (visual && cleanQuery === queryResult.query ? queryResult.error : ""),
      searching:
        visual &&
        targets.length > 0 &&
        !!cleanQuery &&
        (queryResult.query !== cleanQuery || queryResult.busy),
    },
    retry: () => setRetry((value) => value + 1),
  };
}
