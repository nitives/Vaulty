import type { Folder, Page } from "./storage";

export type SidebarEntry =
  | { id: string; type: "folder"; folder: Folder }
  | { id: string; type: "page"; page: Page };

/** Missing positions preserve the old root/nested layout until the first edit. */
export function getSidebarEntries(
  folders: Folder[],
  pages: Page[],
  parentId: string | null,
): SidebarEntry[] {
  const childFolders: SidebarEntry[] = folders
    .filter((folder) => (folder.parentFolderId ?? null) === parentId)
    .map((folder) => ({ id: `folder:${folder.id}`, type: "folder", folder }));
  const childPages: SidebarEntry[] = pages
    .filter((page) => (page.folderId ?? null) === parentId)
    .map((page) => ({ id: `page:${page.id}`, type: "page", page }));
  const entries =
    parentId === null
      ? [...childPages, ...childFolders]
      : [...childFolders, ...childPages];
  const position = (entry: SidebarEntry) => {
    const value =
      entry.type === "folder"
        ? entry.folder.sidebarOrder
        : entry.page.sidebarOrder;
    return typeof value === "number" && Number.isFinite(value)
      ? value
      : Infinity;
  };
  return entries.sort((a, b) => position(a) - position(b));
}

/** Move an entry before a sibling, or append it when beforeId is null. */
export function moveSidebarEntry(
  folders: Folder[],
  pages: Page[],
  activeId: string,
  parentId: string | null,
  beforeId: string | null,
): { folders: Folder[]; pages: Page[] } {
  const unchanged = { folders, pages };
  const folder = folders.find((entry) => `folder:${entry.id}` === activeId);
  const page = pages.find((entry) => `page:${entry.id}` === activeId);
  if ((!folder && !page) || activeId === beforeId) return unchanged;
  if (parentId !== null && !folders.some((entry) => entry.id === parentId))
    return unchanged;

  // Never allow a folder to become its own ancestor.
  if (folder) {
    const seen = new Set([folder.id]);
    let ancestor = parentId;
    while (ancestor) {
      if (seen.has(ancestor)) return unchanged;
      seen.add(ancestor);
      ancestor =
        folders.find((entry) => entry.id === ancestor)?.parentFolderId ?? null;
    }
  }

  const siblings = getSidebarEntries(folders, pages, parentId).filter(
    (entry) => entry.id !== activeId,
  );
  const index =
    beforeId === null
      ? siblings.length
      : siblings.findIndex((entry) => entry.id === beforeId);
  if (index < 0) return unchanged;
  const ids = siblings.map((entry) => entry.id);
  ids.splice(index, 0, activeId);
  const positions = new Map(ids.map((id, order) => [id, order]));

  return {
    folders: folders.map((entry) => {
      const sidebarOrder = positions.get(`folder:${entry.id}`);
      if (sidebarOrder === undefined) return entry;
      const parentFolderId =
        entry.id === folder?.id ? parentId : entry.parentFolderId;
      return sidebarOrder === entry.sidebarOrder &&
        parentFolderId === entry.parentFolderId
        ? entry
        : { ...entry, parentFolderId, sidebarOrder };
    }),
    pages: pages.map((entry) => {
      const sidebarOrder = positions.get(`page:${entry.id}`);
      if (sidebarOrder === undefined) return entry;
      const folderId = entry.id === page?.id ? parentId : entry.folderId;
      return sidebarOrder === entry.sidebarOrder && folderId === entry.folderId
        ? entry
        : { ...entry, folderId, sidebarOrder };
    }),
  };
}
