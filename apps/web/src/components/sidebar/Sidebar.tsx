"use client";

import { motion } from "motion/react";
import clsx from "clsx";
import SFIcon from "@bradleyhodges/sfsymbols-react";
import {
  sfExternaldrive,
  sfTag,
  sfFolder,
  sfTextPage,
  sfPencil,
  sfTrash,
  sfTrayFull,
  sfNoteText,
  sfPhoto,
  sfLink,
  sfWaveform,
  sfRectangle3Group,
} from "@bradleyhodges/sfsymbols";
import {
  useEffect,
  useState,
  useMemo,
  useRef,
  useCallback,
  Fragment,
} from "react";
import { ContextMenu } from "../ui/ContextMenu";
import {
  loadFolders,
  loadPages,
  saveFolders,
  savePages,
  VAULTY_SYNC_COMPLETE_EVENT,
  Folder,
  Page,
} from "@/lib/storage";
import { Item } from "../items/ItemCard";
import { generateId } from "@/lib/utils";
import { useSettings } from "@/lib/settings";
import { SidebarFolder } from "./SidebarFolder";
import { SidebarPageButton } from "./SidebarPageButton";
import {
  DndContext,
  closestCenter,
  pointerWithin,
  type CollisionDetection,
  DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import sidebarStyles from "@/styles/modules/Sidebar.module.css";
import { getSidebarEntries, moveSidebarEntry } from "@/lib/sidebar-order";
import { SidebarDropZone } from "./SidebarDropZone";
import { ViewSelector } from "./view/ViewSelector";
import { addBoardSource, getBoardPreferences } from "@/lib/boards";

interface SidebarProps {
  activeFilter: string;
  onFilterChange: (filter: string) => void;
  isCollapsed: boolean;
  items: Item[];
  unseenPulseCount?: number;
  onPagesChange?: (pages: Page[]) => void;
  onFoldersChange?: (folders: Folder[]) => void;
}

const filters = [
  { id: "all", label: "Recent", icon: sfTrayFull },
  { id: "notes", label: "Notes", icon: sfNoteText },
  { id: "images", label: "Images", icon: sfPhoto },
  { id: "links", label: "Links", icon: sfLink },
  { id: "audio", label: "Audio", icon: sfWaveform },
];

const EXPANDED_WIDTH = 250;
const COLLAPSED_WIDTH = 0;

const sidebarCollisionDetection: CollisionDetection = (args) => {
  const active = args.active.data.current;
  const parentId =
    active?.type === "folder" ? (active.folder.parentFolderId ?? null) : null;
  const droppableContainers = args.droppableContainers.filter((container) => {
    if (container.id === args.active.id) return false;
    const data = container.data.current;
    if (active?.type === "page") return data?.type !== "folder";
    if (active?.type === "folder") {
      if (data?.type === "sidebar-insert") return data.parentId === parentId;
      if (data?.type === "page")
        return (data.page.folderId ?? null) === parentId;
      if (data?.type === "folder")
        return (data.folder.parentFolderId ?? null) === parentId;
    }
    return false;
  });
  const options = { ...args, droppableContainers };
  const collisions = args.pointerCoordinates
    ? pointerWithin(options)
    : closestCenter(options);
  // An insertion boundary wins over the neighboring folder's "move inside" area.
  const insertion = collisions.find(
    (collision) =>
      droppableContainers.find((container) => container.id === collision.id)
        ?.data.current?.type === "sidebar-insert",
  );
  return insertion ? [insertion] : collisions;
};

export function Sidebar({
  activeFilter,
  onFilterChange,
  isCollapsed,
  items,
  unseenPulseCount = 0,
  onPagesChange,
  onFoldersChange,
}: SidebarProps) {
  const { settings, update } = useSettings();
  const showSidebarIcons = settings.showSidebarIcons ?? true;
  const [isLoading, setIsLoading] = useState(true);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [pages, setPages] = useState<Page[]>([]);
  const sidebarEditVersion = useRef(0);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(
    new Set(),
  );

  const [isCreatingFolder, setIsCreatingFolder] = useState<string | null>(null);
  const [newFolderName, setNewFolderName] = useState("New Folder");
  const folderInputRef = useRef<HTMLInputElement>(null);

  const [isCreatingPage, setIsCreatingPage] = useState<string | null>(null);
  const [newPageName, setNewPageName] = useState("New Page");
  const pageInputRef = useRef<HTMLInputElement>(null);

  const [contextMenu, setContextMenu] = useState<{
    isOpen: boolean;
    x: number;
    y: number;
    targetId: string | null;
    targetType: "folder" | "page" | null;
  }>({ isOpen: false, x: 0, y: 0, targetId: null, targetType: null });

  const [renamingTarget, setRenamingTarget] = useState<{
    id: string;
    type: "folder" | "page";
  } | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const handleContextMenu = (
    e: React.MouseEvent,
    targetId: string,
    targetType: "folder" | "page",
  ) => {
    e.preventDefault();
    setContextMenu({
      isOpen: true,
      x: e.clientX,
      y: e.clientY,
      targetId,
      targetType,
    });
  };

  const deleteFolder = async (id: string) => {
    if (
      !window.confirm(
        "Are you sure you want to delete this folder? All nested folders and pages inside will also be deleted.",
      )
    )
      return;

    const folderIdsToDelete = new Set<string>([id]);
    let discoveredNewFolder = true;
    while (discoveredNewFolder) {
      discoveredNewFolder = false;
      for (const folder of folders) {
        if (
          folder.parentFolderId &&
          folderIdsToDelete.has(folder.parentFolderId) &&
          !folderIdsToDelete.has(folder.id)
        ) {
          folderIdsToDelete.add(folder.id);
          discoveredNewFolder = true;
        }
      }
    }

    const newFolders = folders.filter((f) => !folderIdsToDelete.has(f.id));
    sidebarEditVersion.current += 1;
    setFolders(newFolders);
    await saveFolders(newFolders);

    // Also delete pages in all removed folders
    const newPages = pages.filter(
      (p) => !p.folderId || !folderIdsToDelete.has(p.folderId),
    );
    setPages(newPages);
    await savePages(newPages);

    if (activeFilter.startsWith("page:")) {
      const activePageId = activeFilter.slice("page:".length);
      if (!newPages.some((page) => page.id === activePageId)) {
        onFilterChange("all");
      }
    }
  };

  const deletePage = async (id: string) => {
    if (!window.confirm("Are you sure you want to delete this page?")) return;
    const newPages = pages.filter((p) => p.id !== id);
    sidebarEditVersion.current += 1;
    setPages(newPages);
    await savePages(newPages);
    if (activeFilter === `page:${id}`) {
      onFilterChange("all");
    }
  };

  const handleRenameCommit = async () => {
    if (!renamingTarget) return;
    const name = renameValue.trim();
    if (!name) {
      setRenamingTarget(null);
      return;
    }

    sidebarEditVersion.current += 1;
    if (renamingTarget.type === "folder") {
      const newFolders = folders.map((f) =>
        f.id === renamingTarget.id ? { ...f, name } : f,
      );
      setFolders(newFolders);
      await saveFolders(newFolders);
    } else {
      const newPages = pages.map((p) =>
        p.id === renamingTarget.id ? { ...p, name } : p,
      );
      setPages(newPages);
      await savePages(newPages);
    }
    setRenamingTarget(null);
  };

  const handleRenameCancel = () => {
    setRenamingTarget(null);
  };

  const handleStartRename = (
    id: string,
    type: "folder" | "page",
    currentName: string,
  ) => {
    setRenamingTarget({ id, type });
    setRenameValue(currentName);
  };

  const numberOfItems = useMemo(() => items.length || undefined, [items]);

  const totalSize = useMemo(() => {
    const bytes = items.reduce((sum, item) => sum + (item.size ?? 0), 0);
    if (bytes === 0) return null;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024)
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }, [items]);
  useEffect(() => {
    let loadVersion = 0;
    let disposed = false;
    async function load() {
      const requestVersion = ++loadVersion;
      const editVersion = sidebarEditVersion.current;
      try {
        const [storedFolders, storedPages] = await Promise.all([
          loadFolders(),
          loadPages(),
        ]);
        if (
          !disposed &&
          requestVersion === loadVersion &&
          editVersion === sidebarEditVersion.current
        ) {
          setFolders(storedFolders);
          setPages(storedPages);
        }
      } catch (err) {
        console.error("Failed to load sidebar data:", err);
      } finally {
        if (!disposed) setIsLoading(false);
      }
    }
    load();

    const handleSyncComplete = () => {
      void load();
    };
    window.addEventListener(VAULTY_SYNC_COMPLETE_EVENT, handleSyncComplete);
    return () => {
      disposed = true;
      window.removeEventListener(
        VAULTY_SYNC_COMPLETE_EVENT,
        handleSyncComplete,
      );
    };
  }, []);

  useEffect(() => {
    if (!isLoading) onPagesChange?.(pages);
  }, [isLoading, pages, onPagesChange]);

  useEffect(() => {
    if (!isLoading) onFoldersChange?.(folders);
  }, [isLoading, folders, onFoldersChange]);

  const toggleFolder = (folderId: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) {
        next.delete(folderId);
      } else {
        next.add(folderId);
      }
      return next;
    });
  };

  const isFolderExpanded = useCallback(
    (folderId: string) => expandedFolders.has(folderId),
    [expandedFolders],
  );

  const getChildFolders = useCallback(
    (parentFolderId: string) =>
      folders.filter((folder) => folder.parentFolderId === parentFolderId),
    [folders],
  );

  const getPagesForFolder = useCallback(
    (folderId: string) => pages.filter((page) => page.folderId === folderId),
    [pages],
  );

  const startCreateFolder = (parentFolderId: string | null = null) => {
    const target = parentFolderId ?? "root";
    setIsCreatingFolder(target);
    setNewFolderName("New Folder");
    if (parentFolderId) {
      setExpandedFolders((prev) => new Set(prev).add(parentFolderId));
    }
    setTimeout(() => {
      folderInputRef.current?.focus();
      folderInputRef.current?.select();
    }, 0);
  };

  const commitCreateFolder = async () => {
    if (!isCreatingFolder) return;
    const parentFolderId =
      isCreatingFolder === "root" ? null : isCreatingFolder;
    setIsCreatingFolder(null);
    const name = newFolderName.trim();
    if (!name) return;

    const newFolder: Folder = {
      id: generateId(),
      name,
      createdAt: new Date(),
      parentFolderId,
    };
    const next = moveSidebarEntry(
      [...folders, newFolder],
      pages,
      `folder:${newFolder.id}`,
      parentFolderId,
      null,
    );
    sidebarEditVersion.current += 1;
    setFolders(next.folders);
    setPages(next.pages);
    await Promise.all([saveFolders(next.folders), savePages(next.pages)]);
  };

  const handleFolderInputKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
  ) => {
    if (e.key === "Enter") {
      commitCreateFolder();
    } else if (e.key === "Escape") {
      setIsCreatingFolder(null);
    }
  };

  const startCreatePage = (folderId: string | null = null) => {
    setIsCreatingPage(folderId || "root");
    setNewPageName("New Page");
    if (folderId) {
      setExpandedFolders((prev) => new Set(prev).add(folderId));
    }
    setTimeout(() => {
      pageInputRef.current?.focus();
      pageInputRef.current?.select();
    }, 0);
  };

  const commitCreatePage = async () => {
    if (!isCreatingPage) return;
    const targetFolderId = isCreatingPage === "root" ? null : isCreatingPage;
    setIsCreatingPage(null);
    const name = newPageName.trim();
    if (!name) return;

    const newPage: Page = {
      id: generateId(),
      name,
      folderId: targetFolderId,
      createdAt: new Date(),
    };
    const next = moveSidebarEntry(
      folders,
      [...pages, newPage],
      `page:${newPage.id}`,
      targetFolderId,
      null,
    );
    sidebarEditVersion.current += 1;
    setFolders(next.folders);
    setPages(next.pages);
    await Promise.all([saveFolders(next.folders), savePages(next.pages)]);
  };

  const handlePageInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      commitCreatePage();
    } else if (e.key === "Escape") {
      setIsCreatingPage(null);
    }
  };

  // -- DnD setup --
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    }),
  );

  const rootEntries = useMemo(
    () => getSidebarEntries(folders, pages, null),
    [folders, pages],
  );
  const sortableIds = rootEntries.map((entry) => entry.id);

  const handleDragEnd = useCallback(
    async (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      const activeData = active.data.current;
      const overData = over.data.current;
      let parentId: string | null;
      let beforeId: string | null;

      if (overData?.type === "sidebar-insert") {
        parentId = overData.parentId;
        beforeId = overData.beforeId;
      } else if (
        activeData?.type === "page" &&
        overData?.type === "folder-drop"
      ) {
        parentId = overData.folderId;
        beforeId = null;
        setExpandedFolders((previous) => new Set(previous).add(parentId!));
      } else if (overData?.type === "page" || overData?.type === "folder") {
        parentId =
          overData.type === "page"
            ? (overData.page.folderId ?? null)
            : (overData.folder.parentFolderId ?? null);
        const siblings = getSidebarEntries(folders, pages, parentId);
        const activeIndex = siblings.findIndex(
          (entry) => entry.id === active.id,
        );
        const overIndex = siblings.findIndex((entry) => entry.id === over.id);
        beforeId =
          activeIndex >= 0 && activeIndex < overIndex
            ? (siblings[overIndex + 1]?.id ?? null)
            : String(over.id);
      } else {
        return;
      }
      const next = moveSidebarEntry(
        folders,
        pages,
        String(active.id),
        parentId,
        beforeId,
      );
      sidebarEditVersion.current += 1;
      setFolders(next.folders);
      setPages(next.pages);
      await Promise.all([saveFolders(next.folders), savePages(next.pages)]);
    },
    [folders, pages],
  );

  return (
    <motion.aside
      id="vaulty-sidebar"
      suppressHydrationWarning
      className={clsx("relative", "flex flex-col overflow-hidden", "sidebar")}
      // Motion animates the width directly (0px -> 250px)
      animate={{ width: isCollapsed ? COLLAPSED_WIDTH : EXPANDED_WIDTH }}
      initial={{ width: isCollapsed ? COLLAPSED_WIDTH : EXPANDED_WIDTH }}
      transition={{ duration: 0.44, ease: [0.308, 0.003, 0.142, 1] }}
      style={{
        width: isCollapsed ? COLLAPSED_WIDTH : EXPANDED_WIDTH,
      }}
    >
      {/* Inner wrapper: fixed width so content clips instead of squishing */}
      <div
        className="flex flex-col flex-1 overflow-hidden"
        style={{ minWidth: EXPANDED_WIDTH }}
      >
        <ViewSelector
          activeFilter={activeFilter}
          onFilterChange={onFilterChange}
          unseenPulseCount={unseenPulseCount}
        />
        <div className={sidebarStyles.sidebarSeparator} />
        {/* Filters */}
        <nav className="space-y-0.5 p-2">
          {filters.map((filter) => (
            <button
              key={filter.id}
              id="sidebar-button"
              onClick={() => onFilterChange(filter.id)}
              className={clsx(
                sidebarStyles.button,
                activeFilter === filter.id &&
                  "bg-black/5 text-black/90 dark:bg-white/5 dark:text-white/90",
              )}
            >
              {showSidebarIcons && (
                <SFIcon
                  icon={filter.icon}
                  size={14}
                  className={clsx(
                    "shrink-0 transition-colors",
                    activeFilter === filter.id
                      ? "text-black/80 dark:text-white/80"
                      : "text-black/45 dark:text-white/40",
                  )}
                />
              )}
              <span>{filter.label}</span>
            </button>
          ))}
        </nav>

        {/* Folders & Pages Tree */}
        <div className="flex-1 px-2 pb-4 relative">
          <div
            id="sidebar-folder-header"
            // className="flex items-center justify-between px-2 py-2"
            className={clsx(sidebarStyles.folderHeader)}
          >
            <h3 id="sidebar-folder-header-subtitle">Library</h3>
            <div
              id="sidebar-folder-header-buttons"
              className={clsx(sidebarStyles.folderHeaderButtons)}
            >
              <button
                id="sidebar-folder-header-button-new-folder"
                onClick={() => startCreateFolder(null)}
                title="New Folder"
              >
                <SFIcon icon={sfFolder} size={14} />
              </button>
              <button
                id="sidebar-folder-header-button-new-page"
                onClick={() => startCreatePage(null)}
                title="New Page"
              >
                <SFIcon icon={sfTextPage} size={13} />
              </button>
            </div>
          </div>

          <DndContext
            sensors={sensors}
            collisionDetection={sidebarCollisionDetection}
            onDragEnd={handleDragEnd}
          >
            <SortableContext
              items={sortableIds}
              strategy={verticalListSortingStrategy}
            >
              <div className="space-y-0.5 overflow-y-auto pb-10">
                {/* Inline create folder */}
                {isCreatingFolder === "root" && (
                  <div>
                    <div className="flex items-center group">
                      <div className="flex flex-1 items-center gap-2 rounded-lg px-3 py-1.5 text-sm text-neutral-700 dark:text-neutral-200">
                        <span className="w-4 flex justify-center opacity-70">
                          <SFIcon icon={sfFolder} size={14} />
                        </span>
                        <input
                          ref={folderInputRef}
                          value={newFolderName}
                          onChange={(e) => setNewFolderName(e.target.value)}
                          onPointerDown={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()}
                          onBlur={commitCreateFolder}
                          onKeyDown={handleFolderInputKeyDown}
                          className="flex-1 w-full min-w-0 bg-transparent outline-none selection:bg-[var(--accent-600)] selection:text-white rounded-sm placeholder-neutral-400"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* Inline create page at root */}
                {isCreatingPage === "root" && (
                  <div className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-sm text-neutral-700 dark:text-neutral-200">
                    <SFIcon
                      icon={sfTag}
                      size={12}
                      className="opacity-70 mx-0.5"
                    />
                    <input
                      ref={pageInputRef}
                      value={newPageName}
                      onChange={(e) => setNewPageName(e.target.value)}
                      onPointerDown={(e) => e.stopPropagation()}
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      onBlur={commitCreatePage}
                      onKeyDown={handlePageInputKeyDown}
                      className="flex-1 w-full min-w-0 bg-transparent outline-none selection:bg-[var(--accent-600)] selection:text-white rounded-sm placeholder-neutral-400"
                    />
                  </div>
                )}

                {rootEntries.map((entry) => {
                  if (entry.type === "page") {
                    const page = entry.page;
                    return (
                      <Fragment key={entry.id}>
                        <SidebarDropZone parentId={null} beforeId={entry.id} />
                        <SidebarPageButton
                          key={page.id}
                          page={page}
                          activeFilter={activeFilter}
                          onFilterChange={onFilterChange}
                          onContextMenu={handleContextMenu}
                          isRenaming={
                            renamingTarget?.id === page.id &&
                            renamingTarget?.type === "page"
                          }
                          renameValue={renameValue}
                          onRenameChange={setRenameValue}
                          onRenameCommit={handleRenameCommit}
                          onRenameCancel={handleRenameCancel}
                          onStartRename={handleStartRename}
                        />
                      </Fragment>
                    );
                  }
                  const folder = entry.folder;
                  return (
                    <Fragment key={entry.id}>
                      <SidebarDropZone parentId={null} beforeId={entry.id} />
                      <SidebarFolder
                        key={folder.id}
                        folder={folder}
                        pages={getPagesForFolder(folder.id)}
                        childFolders={getChildFolders(folder.id)}
                        getPagesForFolder={getPagesForFolder}
                        getChildFolders={getChildFolders}
                        depth={0}
                        isSortable
                        isFolderExpanded={isFolderExpanded}
                        activeFilter={activeFilter}
                        creatingPageFolderId={
                          isCreatingPage && isCreatingPage !== "root"
                            ? isCreatingPage
                            : null
                        }
                        creatingFolderParentId={
                          isCreatingFolder && isCreatingFolder !== "root"
                            ? isCreatingFolder
                            : null
                        }
                        newPageName={newPageName}
                        newFolderName={newFolderName}
                        pageInputRef={pageInputRef}
                        folderInputRef={folderInputRef}
                        onToggle={toggleFolder}
                        onContextMenu={handleContextMenu}
                        onStartCreateFolder={startCreateFolder}
                        onStartCreatePage={startCreatePage}
                        onFilterChange={onFilterChange}
                        onCommitCreateFolder={commitCreateFolder}
                        onCommitCreatePage={commitCreatePage}
                        onFolderInputKeyDown={handleFolderInputKeyDown}
                        onPageInputKeyDown={handlePageInputKeyDown}
                        setNewFolderName={setNewFolderName}
                        setNewPageName={setNewPageName}
                        isRenaming={
                          renamingTarget?.id === folder.id &&
                          renamingTarget?.type === "folder"
                        }
                        renameValue={renameValue}
                        onRenameChange={setRenameValue}
                        onRenameCommit={handleRenameCommit}
                        onRenameCancel={handleRenameCancel}
                        renamingTarget={renamingTarget}
                        onStartRename={handleStartRename}
                      />
                    </Fragment>
                  );
                })}
                <SidebarDropZone parentId={null} beforeId={null} />
              </div>
            </SortableContext>
          </DndContext>
        </div>

        {/* Footer */}
        <div id="sidebar-footer" className="p-2 *:select-none">
          {/* Tags Section */}
          <p title="Number of items" className="flex items-center gap-2">
            <SFIcon
              icon={sfTag}
              size={16}
              className="text-black/50 dark:text-white/30"
            />
            <span className="text-xs text-black/45 dark:text-white/25">
              {numberOfItems !== undefined
                ? `${numberOfItems} ${numberOfItems > 1 ? "items" : "item"}`
                : `-- items`}
            </span>
          </p>
          {/* Size Section */}

          <p
            title="Total size of all items"
            className="flex items-center gap-2 mt-1"
          >
            <SFIcon
              icon={sfExternaldrive}
              size={16}
              className="text-black/50 dark:text-white/30"
            />
            <span className="text-xs text-black/45 dark:text-white/25">
              {totalSize !== undefined && totalSize !== null
                ? `${totalSize}`
                : `-- MB`}
            </span>
          </p>
        </div>
      </div>

      <ContextMenu
        isOpen={contextMenu.isOpen}
        x={contextMenu.x}
        y={contextMenu.y}
        onClose={() => setContextMenu((prev) => ({ ...prev, isOpen: false }))}
        items={[
          {
            label: "Add to Boards",
            icon: sfRectangle3Group,
            onClick: () => {
              if (!contextMenu.targetId || !contextMenu.targetType) return;
              update({
                boards: addBoardSource(
                  getBoardPreferences(settings.boards),
                  contextMenu.targetType,
                  contextMenu.targetId,
                ),
              });
              onFilterChange("boards");
            },
          },
          ...(contextMenu.targetType === "folder" && contextMenu.targetId
            ? [
                {
                  label: "New Subfolder",
                  icon: sfFolder,
                  onClick: () => startCreateFolder(contextMenu.targetId),
                },
              ]
            : []),
          {
            label: "Rename",
            icon: sfPencil,
            onClick: () => {
              if (contextMenu.targetType === "folder") {
                const folder = folders.find(
                  (f) => f.id === contextMenu.targetId,
                );
                if (folder) {
                  setRenamingTarget({ id: folder.id, type: "folder" });
                  setRenameValue(folder.name);
                }
              } else if (contextMenu.targetType === "page") {
                const page = pages.find((p) => p.id === contextMenu.targetId);
                if (page) {
                  setRenamingTarget({ id: page.id, type: "page" });
                  setRenameValue(page.name);
                }
              }
            },
          },
          {
            label: "Delete",
            icon: sfTrash,
            variant: "danger",
            onClick: () => {
              if (contextMenu.targetType === "folder") {
                if (contextMenu.targetId) deleteFolder(contextMenu.targetId);
              } else if (contextMenu.targetType === "page") {
                if (contextMenu.targetId) deletePage(contextMenu.targetId);
              }
            },
          },
        ]}
      />
    </motion.aside>
  );
}
