import type { Item } from "@/components/items/ItemCard";
import type { Folder, Page } from "@/lib/storage";

export interface BoardPreferences {
  sourceMode: "all" | "selected";
  pageIds: string[];
  folderIds: string[];
}

export function getBoardPreferences(
  value?: Partial<BoardPreferences>,
): BoardPreferences {
  const ids = (values: unknown) =>
    Array.isArray(values)
      ? [
          ...new Set(
            values.filter((id): id is string => typeof id === "string" && !!id),
          ),
        ]
      : [];
  return {
    sourceMode: value?.sourceMode === "selected" ? "selected" : "all",
    pageIds: ids(value?.pageIds),
    folderIds: ids(value?.folderIds),
  };
}

/** Resolve current membership so new and moved pages follow their folders. */
export function getBoardPageIds(
  preferences: BoardPreferences,
  pages: Page[],
  folders: Folder[],
): Set<string> {
  const validFolderIds = new Set(folders.map((folder) => folder.id));
  const includedFolders = new Set(
    preferences.folderIds.filter((id) => validFolderIds.has(id)),
  );
  const children = new Map<string, string[]>();
  for (const folder of folders) {
    if (!folder.parentFolderId) continue;
    const siblings = children.get(folder.parentFolderId) ?? [];
    siblings.push(folder.id);
    children.set(folder.parentFolderId, siblings);
  }
  const pending = [...includedFolders];
  for (let index = 0; index < pending.length; index++) {
    for (const child of children.get(pending[index]) ?? []) {
      if (includedFolders.has(child)) continue;
      includedFolders.add(child);
      pending.push(child);
    }
  }
  const selectedPages = new Set(preferences.pageIds);
  return new Set(
    pages
      .filter(
        (page) =>
          selectedPages.has(page.id) ||
          (page.folderId && includedFolders.has(page.folderId)),
      )
      .map((page) => page.id),
  );
}

export function filterBoardItems(
  items: Item[],
  preferences: BoardPreferences,
  pages: Page[],
  folders: Folder[],
): Item[] {
  if (preferences.sourceMode === "all") return items;
  const pageIds = getBoardPageIds(preferences, pages, folders);
  return items.filter((item) => item.pageId && pageIds.has(item.pageId));
}

export function addBoardSource(
  preferences: BoardPreferences,
  type: "page" | "folder",
  id: string,
): BoardPreferences {
  const key = type === "page" ? "pageIds" : "folderIds";
  return {
    ...preferences,
    sourceMode: "selected",
    [key]: [...new Set([...preferences[key], id])],
  };
}

export function getFolderPath(
  folderId: string | null,
  folders: Folder[],
): string {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const names: string[] = [];
  const visited = new Set<string>();
  let current = folderId;
  while (current && !visited.has(current)) {
    visited.add(current);
    const folder = byId.get(current);
    if (!folder) break;
    names.unshift(folder.name);
    current = folder.parentFolderId;
  }
  return names.join(" / ");
}
