/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  useState,
  useCallback,
  useMemo,
  useEffect,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";
import { Item } from "@/components";
import type { DeleteItemOptions } from "@/components/items/ItemCard";
import { generateId } from "@/lib/utils";
import { parseSearchQuery } from "@/lib/search";
import { useSettings } from "@/lib/settings";
import { useImageSearch } from "@/hooks/useImageSearch";
import { getElectronAPI } from "@/lib/electron";
import { getVaultAssetRelativePath } from "@/lib/media";
import { readAudioMetadata } from "@/lib/mediaImport";
import {
  loadItems as loadStoredItems,
  addItem as addStoredItem,
  deleteItem as deleteStoredItem,
  saveImage,
  saveAudio,
  saveAudioImage,
  updateItem as updateStoredItem,
  VAULTY_SYNC_COMPLETE_EVENT,
} from "@/lib/storage";

function hasAudioFilenameTitle(item: Item): boolean {
  const title = item.metadata?.title?.trim();
  if (!title) return true;
  const filename = item.imageUrl?.split(/[\\/]/).pop() || "";
  const originalFilename = filename.replace(/^\d+_/, "");
  const safeTitle = title.replace(/[^a-zA-Z0-9._-]/g, "_");
  return safeTitle === filename || safeTitle === originalFilename;
}

function getAudioCoverExtension(dataUrl: string): string | undefined {
  const mime = /^data:(image\/[^;,]+);/i.exec(dataUrl)?.[1];
  const extensions: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/bmp": "bmp",
  };
  return mime ? extensions[mime.toLowerCase()] : undefined;
}

function needsAudioMetadata(item: Item): boolean {
  return (
    hasAudioFilenameTitle(item) ||
    !item.metadata?.artist?.trim() ||
    item.metadata.artist.trim().toLowerCase() === "unknown artist"
  );
}

interface ItemViewControls {
  activeFilter: string;
  searchQuery: string;
  activeTagFilter: string | null;
  setActiveFilter: Dispatch<SetStateAction<string>>;
  setSearchQuery: Dispatch<SetStateAction<string>>;
  setActiveTagFilter: Dispatch<SetStateAction<string | null>>;
}

export function useItems(view?: ItemViewControls) {
  const { settings } = useSettings();
  const [items, setItems] = useState<Item[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [localFilter, setLocalFilter] = useState("all");
  const [localQuery, setLocalQuery] = useState("");
  const [localTag, setLocalTag] = useState<string | null>(null);
  const activeFilter = view?.activeFilter ?? localFilter;
  const searchQuery = view?.searchQuery ?? localQuery;
  const activeTagFilter = view ? view.activeTagFilter : localTag;
  const setActiveFilter = view?.setActiveFilter ?? setLocalFilter;
  const setSearchQuery = view?.setSearchQuery ?? setLocalQuery;
  const setActiveTagFilter = view?.setActiveTagFilter ?? setLocalTag;
  const [itemToDelete, setItemToDelete] = useState<string | null>(null);
  const [itemToMove, setItemToMove] = useState<string | null>(null);
  const imageSearch = useImageSearch(
    items,
    isLoading,
    searchQuery,
    settings.useClipSearch ?? true,
    settings.useImageOcr ?? true,
  );
  const isProcessingImage = imageSearch.status.busy;
  const audioMetadataAttempts = useRef(new Set<string>());
  const linkMetadataAttempts = useRef(new Set<string>());

  const refreshAudioMetadata = useCallback(async (sourceItems: Item[]) => {
    const api = getElectronAPI();
    if (!api?.readVaultFile) return;

    // Read one local audio file at a time to avoid holding a whole library in memory.
    for (const item of sourceItems) {
      if (
        item.type !== "audio" ||
        !item.imageUrl ||
        !needsAudioMetadata(item)
      ) {
        continue;
      }
      const relativePath = getVaultAssetRelativePath(item.imageUrl);
      if (!relativePath?.startsWith("audios/")) continue;
      const attemptKey = `${item.id}:${relativePath}`;
      if (audioMetadataAttempts.current.has(attemptKey)) continue;
      audioMetadataAttempts.current.add(attemptKey);

      try {
        const file = await api.readVaultFile(relativePath);
        if (!file.success || !file.data?.startsWith("data:")) {
          // A remote capture may be saved before its attachment finishes downloading.
          audioMetadataAttempts.current.delete(attemptKey);
          continue;
        }
        const audioBlob = await (await fetch(file.data)).blob();
        const embedded = await readAudioMetadata(audioBlob);
        if (!Object.values(embedded).some(Boolean)) continue;

        let coverPath: string | undefined;
        if (embedded.image && !item.metadata?.image?.trim()) {
          const extension = getAudioCoverExtension(embedded.image);
          if (extension) {
            const safeId = item.id.replace(/[^a-zA-Z0-9._-]/g, "_");
            const cover = await saveAudioImage(
              embedded.image,
              `${safeId}_cover.${extension}`,
            );
            coverPath = cover?.path;
          }
        }

        // Preserve edits made while reading tags/saving art, and never restore a deleted item.
        const currentItem = (await loadStoredItems()).find(
          (storedItem) => storedItem.id === item.id,
        );
        if (
          !currentItem ||
          currentItem.type !== "audio" ||
          currentItem.imageUrl !== item.imageUrl
        ) {
          continue;
        }
        const metadata: NonNullable<Item["metadata"]> = {
          ...currentItem.metadata,
        };
        if (embedded.title && hasAudioFilenameTitle(currentItem)) {
          metadata.title = embedded.title;
        }
        if (
          embedded.artist &&
          (!metadata.artist?.trim() ||
            metadata.artist.trim().toLowerCase() === "unknown artist")
        ) {
          metadata.artist = embedded.artist;
        }
        if (embedded.album && !metadata.album?.trim()) {
          metadata.album = embedded.album;
        }
        if (embedded.year && !metadata.year?.trim()) {
          metadata.year = embedded.year;
        }
        if (coverPath && !metadata.image?.trim()) {
          metadata.image = coverPath;
        }
        const hasChanged = (
          ["title", "artist", "album", "year", "image"] as const
        ).some((key) => metadata[key] !== currentItem.metadata?.[key]);
        if (!hasChanged) continue;

        await updateStoredItem({ ...currentItem, metadata });
        setItems((prev) =>
          prev.map((storedItem) =>
            storedItem.id === item.id
              ? { ...storedItem, metadata }
              : storedItem,
          ),
        );
      } catch {
        // Missing or unreadable local files leave existing metadata untouched.
      }
    }
  }, []);

  const refreshLinkMetadata = useCallback(async (sourceItems: Item[]) => {
    const api = getElectronAPI();
    if (!api?.fetchMetadata) return;
    const fields = ["siteName", "title", "description", "image"] as const;

    await Promise.all(
      sourceItems.map(async (item) => {
        const url = item.content.trim();
        if (
          item.type !== "link" ||
          !/^https?:\/\/\S+$/i.test(url) ||
          fields.every((field) => item.metadata?.[field]?.trim())
        ) {
          return;
        }
        const attemptKey = JSON.stringify([item.id, url]);
        if (linkMetadataAttempts.current.has(attemptKey)) return;
        linkMetadataAttempts.current.add(attemptKey);

        try {
          const result = await api.fetchMetadata(url, item.id);
          if (!result || !fields.some((field) => result[field]?.trim())) {
            linkMetadataAttempts.current.delete(attemptKey);
            return;
          }

          // A preview request may finish after an edit, move, or deletion.
          const currentItem = (await loadStoredItems()).find(
            (storedItem) => storedItem.id === item.id,
          );
          if (
            !currentItem ||
            currentItem.type !== "link" ||
            currentItem.content.trim() !== url
          ) {
            return;
          }
          const nextMetadata: NonNullable<Item["metadata"]> = {
            ...currentItem.metadata,
          };
          for (const field of fields) {
            if (!nextMetadata[field]?.trim() && result[field]?.trim()) {
              nextMetadata[field] = result[field].trim();
            }
          }
          if (
            !fields.some(
              (field) => nextMetadata[field] !== currentItem.metadata?.[field],
            )
          )
            return;

          await updateStoredItem({ ...currentItem, metadata: nextMetadata });
          setItems((prev) =>
            prev.map((storedItem) => {
              if (
                storedItem.id !== item.id ||
                storedItem.type !== "link" ||
                storedItem.content.trim() !== url
              )
                return storedItem;
              const metadata = { ...nextMetadata, ...storedItem.metadata };
              for (const field of fields) {
                if (!metadata[field]?.trim())
                  metadata[field] = nextMetadata[field];
              }
              return { ...storedItem, metadata };
            }),
          );
        } catch {
          // Retry offline/failed previews on a later sync event.
          linkMetadataAttempts.current.delete(attemptKey);
        }
      }),
    );
  }, []);

  // Load items from storage on mount
  useEffect(() => {
    async function load() {
      try {
        const storedItems = await loadStoredItems();
        setItems(storedItems);
        void refreshLinkMetadata(storedItems);
        void refreshAudioMetadata(storedItems);
      } catch (err) {
        console.error("Failed to load items:", err);
      } finally {
        setIsLoading(false);
      }
    }
    void load();

    const handleSyncComplete = () => {
      void load();
    };
    window.addEventListener(VAULTY_SYNC_COMPLETE_EVENT, handleSyncComplete);
    return () => {
      window.removeEventListener(
        VAULTY_SYNC_COMPLETE_EVENT,
        handleSyncComplete,
      );
    };
  }, [refreshLinkMetadata, refreshAudioMetadata]);

  const handleAddItem = useCallback(
    async (
      content: string,
      tags: string[],
      type: "note" | "image" | "link" | "audio" | "video",
      imageData?: string,
      imageName?: string,
      providedMetadata?: Record<string, any>,
      imageGroup?: Array<{ dataUrl: string; name: string }>,
    ) => {
      let imagePath: string | undefined;
      let imagePaths: string[] | undefined;
      let imageSize: number | undefined;
      const finalContent = content;
      const finalTags = [...tags];
      const newItemId = generateId();
      let pageId: string | undefined;

      if (activeFilter.startsWith("page:")) {
        pageId = activeFilter.split(":")[1];
      }

      const saveImageFile = async (
        dataUrl: string,
        name: string | undefined,
        index?: number,
      ): Promise<{ path?: string; size?: number }> => {
        const timestamp = Date.now();
        const safeName = (name || "image.png").replace(/[^a-zA-Z0-9._-]/g, "_");
        const uniqueFilename =
          index === undefined
            ? `${timestamp}_${safeName}`
            : `${timestamp}_${index}_${safeName}`;
        const saveResult = await saveImage(dataUrl, uniqueFilename);
        return {
          path: saveResult?.path,
          size: saveResult?.size,
        };
      };

      // Save media to disk and process it if present
      if (
        imageData &&
        (type === "image" || type === "audio" || type === "video")
      ) {
        if (type === "image" && imageGroup && imageGroup.length > 1) {
          const savedImages = await Promise.all(
            imageGroup.map((image, index) =>
              saveImageFile(image.dataUrl, image.name, index),
            ),
          );
          imagePaths = savedImages
            .map((image) => image.path)
            .filter((path): path is string => Boolean(path));
          imagePath = imagePaths[0];
          imageSize = savedImages.reduce(
            (total, image) => total + (image.size ?? 0),
            0,
          );
        } else if (type === "audio") {
          // Generate unique filename: timestamp_originalname
          const timestamp = Date.now();
          const safeName = (imageName || "audio").replace(
            /[^a-zA-Z0-9._-]/g,
            "_",
          );
          const uniqueFilename = `${timestamp}_${safeName}`;
          const saveResult = await saveAudio(imageData, uniqueFilename);
          if (saveResult && saveResult.path) {
            imagePath = saveResult.path;
            imageSize = saveResult.size;
          }
        } else {
          const saveResult = await saveImageFile(imageData, imageName);
          imagePath = saveResult.path;
          imageSize = saveResult.size;
        }
      }

      // Fetch metadata for links
      let metadata;
      if (type === "link" && window.electronAPI?.fetchMetadata) {
        try {
          const result = await window.electronAPI.fetchMetadata(
            finalContent,
            newItemId,
          );
          if (
            result &&
            (result.siteName ||
              result.title ||
              result.description ||
              result.image)
          ) {
            metadata = result;
          }
        } catch (e) {
          console.error("Failed to fetch metadata:", e);
        }
      } else if (providedMetadata) {
        metadata = { ...providedMetadata };

        // Save extracted audio cover art in the audios folder
        if (
          type === "audio" &&
          metadata.image &&
          metadata.image.startsWith("data:image/")
        ) {
          const safeName = (metadata.title || "cover").replace(
            /[^a-zA-Z0-9._-]/g,
            "_",
          );
          const extension = getAudioCoverExtension(metadata.image);
          if (extension) {
            const timestamp = Date.now();
            const coverFilename = `${timestamp}_${safeName}_cover.${extension}`;
            const saveResult = await saveAudioImage(
              metadata.image,
              coverFilename,
            );
            if (saveResult && saveResult.path) {
              metadata.image = saveResult.path; // Store the local path instead of base64
            }
          }
        }
      }

      const newItem: Item = {
        id: newItemId,
        type,
        // For images/audio, use the media filename as content if no caption is provided
        content:
          type === "image" &&
          !finalContent &&
          imagePaths &&
          imagePaths.length > 1
            ? `${imagePaths.length} images`
            : (type === "image" || type === "audio") &&
                !finalContent &&
                imageName
              ? imageName
              : finalContent,
        tags: finalTags,
        createdAt: new Date(),
        imageUrl: imagePath,
        imageUrls: imagePaths,
        size: imageSize,
        metadata,
        pageId,
      };

      // Update local state immediately for responsiveness
      setItems((prev) => [newItem, ...prev]);

      // Persist to storage
      await addStoredItem(newItem);
    },
    [activeFilter],
  );

  const confirmDelete = useCallback(async () => {
    if (!itemToDelete) return;
    const id = itemToDelete;
    // Update local state immediately
    setItems((prev) => prev.filter((item) => item.id !== id));
    // Persist to storage
    await deleteStoredItem(id);
    setItemToDelete(null);
  }, [itemToDelete]);

  const handleDeleteItem = useCallback(
    (id: string, options?: DeleteItemOptions) => {
      if (
        !options?.skipConfirmation &&
        (settings.confirmBeforeDelete ?? true)
      ) {
        setItemToDelete(id);
      } else {
        // Inline execution of deletion bypassing modal
        setItems((prev) => prev.filter((item) => item.id !== id));
        deleteStoredItem(id);
      }
    },
    [settings.confirmBeforeDelete],
  );

  const handleEditItem = useCallback(
    async (id: string, newContent: string) => {
      const existingItem = items.find((item) => item.id === id);
      if (!existingItem) return;

      const updatedItem: Item = {
        ...existingItem,
        content: newContent,
        updatedAt: new Date(),
      };

      setItems((prev) =>
        prev.map((item) => (item.id === id ? updatedItem : item)),
      );

      await updateStoredItem(updatedItem);
    },
    [items],
  );

  const handleUpdateTags = useCallback(
    async (id: string, newTags: string[]) => {
      const existingItem = items.find((item) => item.id === id);
      if (!existingItem) return;

      const updatedItem: Item = {
        ...existingItem,
        tags: newTags,
        updatedAt: new Date(),
      };

      setItems((prev) =>
        prev.map((item) => (item.id === id ? updatedItem : item)),
      );

      await updateStoredItem(updatedItem);
    },
    [items],
  );

  const handleMoveItem = useCallback(
    async (pageId: string | null) => {
      if (!itemToMove) return;
      const existingItem = items.find((item) => item.id === itemToMove);
      if (!existingItem) {
        setItemToMove(null);
        return;
      }

      const updatedItem: Item = {
        ...existingItem,
        pageId: pageId || undefined,
        updatedAt: new Date(),
      };

      setItems((prev) =>
        prev.map((item) => (item.id === itemToMove ? updatedItem : item)),
      );

      await updateStoredItem(updatedItem);
      setItemToMove(null);
    },
    [items, itemToMove],
  );

  const handleTagClick = useCallback(
    (tag: string) => {
      setActiveTagFilter((prev) => (prev === tag ? null : tag));
    },
    [setActiveTagFilter],
  );

  const handleSearch = useCallback(
    (query: string) => {
      setSearchQuery(query);
      // Reset tag filter when searching
      if (query) {
        setActiveTagFilter(null);
      }
    },
    [setSearchQuery, setActiveTagFilter],
  );

  // Filter items based on active filter, search query, and tag filter
  const filteredItems = useMemo(() => {
    let result = items;
    const keywordMatches = new Set<string>();
    let cleanSearch = "";

    // Filter by type or page
    if (activeFilter.startsWith("page:")) {
      const pageId = activeFilter.split(":")[1];
      result = result.filter((item) => item.pageId === pageId);
    } else if (activeFilter !== "all") {
      const typeMap: Record<string, Item["type"]> = {
        notes: "note",
        images: "image",
        links: "link",
        audio: "audio",
        videos: "video",
        reminders: "reminder",
      };
      const filterType = typeMap[activeFilter];
      if (filterType) {
        result = result.filter((item) => item.type === filterType);
      }
    }

    // Filter by tag
    if (activeTagFilter) {
      result = result.filter((item) => item.tags.includes(activeTagFilter));
    }

    // Filter by search query
    if (searchQuery) {
      const { cleanQuery, startDate, endDate, sizeFilter } =
        parseSearchQuery(searchQuery);
      const lowerQuery = cleanQuery.toLowerCase();
      cleanSearch = lowerQuery;

      result = result.filter((item) => {
        // Date filter
        if (startDate && item.createdAt < startDate) return false;
        if (endDate && item.createdAt > endDate) return false;

        // Size filter
        if (sizeFilter) {
          if (item.type === "image") {
            if (item.size !== undefined) {
              const { operator, value } = sizeFilter;
              let matchesSize = false;
              if (operator === ">") matchesSize = item.size > value;
              else if (operator === ">=") matchesSize = item.size >= value;
              else if (operator === "<") matchesSize = item.size < value;
              else if (operator === "<=") matchesSize = item.size <= value;
              else matchesSize = item.size === value; // exact match or '='

              if (!matchesSize) return false;
            } else {
              // Image doesn't have a size recorded, assume it fails the filter
              return false;
            }
          } else if (settings.hideNotesWhenFilteringBySize) {
            // If we are filtering by size, and hide notes is enabled, hide non-images
            return false;
          }
        }

        // Text search
        if (lowerQuery) {
          const matchesContent = item.content
            .toLowerCase()
            .includes(lowerQuery);
          const matchesTags = item.tags.some((tag) =>
            tag.toLowerCase().includes(lowerQuery),
          );
          const matchesAnalyzedContent =
            item.analyzed?.content?.toLowerCase().includes(lowerQuery) ?? false;
          const matchesAnalyzedTags =
            item.analyzed?.tags?.some((tag) =>
              tag.toLowerCase().includes(lowerQuery),
            ) ?? false;

          const matchesKeyword = !!(
            matchesContent ||
            matchesTags ||
            matchesAnalyzedContent ||
            matchesAnalyzedTags ||
            imageSearch.texts.get(item.id)?.includes(lowerQuery)
          );
          if (matchesKeyword) keywordMatches.add(item.id);
          return matchesKeyword || imageSearch.scores.has(item.id);
        }

        return true;
      });
    }

    if (cleanSearch) {
      result = [...result].sort(
        (a, b) =>
          Number(keywordMatches.has(b.id)) - Number(keywordMatches.has(a.id)) ||
          (imageSearch.scores.get(b.id) ?? -1) -
            (imageSearch.scores.get(a.id) ?? -1),
      );
    }
    return result;
  }, [
    imageSearch.scores,
    imageSearch.texts,
    items,
    activeFilter,
    searchQuery,
    activeTagFilter,
    settings.hideNotesWhenFilteringBySize,
  ]);

  const displayItems = useMemo(() => {
    const pos = settings.inputBarPosition ?? "bottom";
    if (pos === "bottom" && activeFilter !== "boards") {
      // Keep newest items (or best search matches) nearest the bottom input.
      return [...filteredItems].reverse();
    }
    // Top mode keeps newest items or best matches first.
    return filteredItems;
  }, [filteredItems, settings.inputBarPosition, activeFilter]);

  return {
    items,
    isLoading,
    activeFilter,
    setActiveFilter,
    searchQuery,
    setSearchQuery,
    activeTagFilter,
    setActiveTagFilter,
    itemToDelete,
    setItemToDelete,
    itemToMove,
    setItemToMove,
    isProcessingImage,
    imageSearchStatus: imageSearch.status,
    retryImageSearch: imageSearch.retry,
    handleAddItem,
    confirmDelete,
    handleDeleteItem,
    handleEditItem,
    handleUpdateTags,
    handleMoveItem,
    handleTagClick,
    handleSearch,
    displayItems,
  };
}
