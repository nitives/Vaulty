"use client";
import {
  useState,
  useCallback,
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { motion, AnimatePresence } from "motion/react";
import clsx from "clsx";
import {
  Sidebar,
  InputBar,
  ItemList,
  Feed,
  BoardsView,
  Titlebar,
  SettingsScreen,
  ConfirmModal,
  MoveModal,
  FloatingSearchBar,
} from "@/components";
import { useSettings } from "@/lib/settings";
import { useThemeClasses } from "@/hooks/useThemeClasses";
import { useItems } from "@/hooks/useItems";
import { useVaultTabs } from "@/hooks/useVaultTabs";
import { useScrollRestoration } from "@/hooks/useScrollRestoration";
import type { Folder, Page } from "@/lib/storage";
import { useFeed } from "@/hooks/useFeed";
import SFIcon from "@bradleyhodges/sfsymbols-react";
import { sfArrowDown, sfArrowUp } from "@bradleyhodges/sfsymbols";
import { TagFilter } from "@/components/layout/TagFilter";
import { ProgressiveBlur } from "@/components/ui/ProgressiveBlur";
import { SidebarCornerShape } from "@/components/sidebar/SidebarCornerShape";

function subscribeToHydration() {
  return () => {};
}

function getClientHydrationSnapshot() {
  return true;
}

function getServerHydrationSnapshot() {
  return false;
}

export default function Home() {
  const { settings } = useSettings();
  const hasHydrated = useSyncExternalStore(
    subscribeToHydration,
    getClientHydrationSnapshot,
    getServerHydrationSnapshot,
  );
  const persistInputBarStateOnSwitch =
    settings.persistInputBarStateOnSwitch ?? true;

  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    if (typeof window !== "undefined") {
      const cached = window.__VAULTY_SETTINGS__;
      if (cached && cached.startCollapsed) return true;
    }
    return false;
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const tabState = useVaultTabs();
  const {
    activeId: activeTabId,
    activate: activateTab,
    add: createTab,
    close: removeTab,
    reconcilePages,
  } = tabState;
  const searchVisible = tabState.active.view.searchVisible;
  const setSearchVisible = tabState.setSearchVisible;
  const [pageNames, setPageNames] = useState<Record<string, string>>({});
  const [boardPages, setBoardPages] = useState<Page[]>([]);
  const [boardFolders, setBoardFolders] = useState<Folder[]>([]);
  const [boardSourcesLoaded, setBoardSourcesLoaded] = useState(false);
  const onPagesChange = useCallback(
    (pages: Page[]) => {
      setBoardPages(pages);
      setBoardSourcesLoaded(true);
      setPageNames(
        Object.fromEntries(pages.map((page) => [page.id, page.name])),
      );
      reconcilePages(pages.map((page) => page.id));
    },
    [reconcilePages],
  );
  const tabScrollPositions = useRef(new Map<string, number>());
  const previousTabId = useRef(activeTabId);
  const [showScrollButton, setShowScrollButton] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  // Apply body classes from settings
  useThemeClasses(settings);

  // Load and manage items
  const {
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
    imageSearchStatus,
    retryImageSearch,
    handleAddItem,
    confirmDelete,
    handleDeleteItem,
    handleEditItem,
    handleUpdateTags,
    handleMoveItem,
    handleTagClick,
    handleSearch,
    displayItems,
  } = useItems(tabState.controls);
  const {
    feedItems,
    unseenCount,
    isLoading: isFeedLoading,
    markSeen: markFeedItemSeen,
  } = useFeed();
  const inputBarPosition = settings.inputBarPosition ?? "bottom";
  const isBoards = activeFilter === "boards";
  const hideInput = activeFilter === "feeds" || isBoards;
  const browseFromBottom = inputBarPosition === "bottom" && !isBoards;
  const preserveSectionScroll = Boolean(
    settings.experiments?.["preserve-section-scroll"],
  );
  const progressiveScrollFeedBlur =
    hasHydrated &&
    Boolean(settings.experiments?.["progressive-scroll-feed-blur"]);
  const sectionScrollPositionsRef = useRef<Map<string, number>>(new Map());
  const previousScrollStateRef = useRef({
    activeFilter,
    searchQuery,
    inputBarPosition,
    isLoading,
    preserveSectionScroll,
  });

  const visibleFeedItems = useMemo(() => {
    if (!searchQuery.trim()) {
      return feedItems;
    }

    const query = searchQuery.trim().toLowerCase();
    return feedItems.filter((item) => {
      const contentText = item.content.replace(/<[^>]*>/g, " ").toLowerCase();
      return (
        item.title.toLowerCase().includes(query) ||
        item.pulseName.toLowerCase().includes(query) ||
        contentText.includes(query)
      );
    });
  }, [feedItems, searchQuery]);

  // Ctrl+F keyboard shortcut for search
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "f") {
        e.preventDefault();
        setSearchVisible(true);
        setTimeout(() => searchInputRef.current?.focus(), 50);
      }
      if (e.key === "Escape" && searchVisible) {
        setSearchVisible(false);
        handleSearch("");
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [searchVisible, handleSearch, setSearchVisible]);

  const toggleSearch = useCallback(() => {
    setSearchVisible((prev) => {
      if (!prev) {
        setTimeout(() => searchInputRef.current?.focus(), 50);
      } else {
        handleSearch("");
      }
      return !prev;
    });
  }, [handleSearch, setSearchVisible]);

  const getSectionStartScrollTop = useCallback(
    (el: HTMLDivElement) => {
      if (browseFromBottom) {
        return Math.max(0, el.scrollHeight - el.clientHeight);
      }
      return 0;
    },
    [browseFromBottom],
  );

  const updateScrollAffordances = useCallback(
    (el: HTMLDivElement) => {
      if (browseFromBottom) {
        const distanceFromBottom =
          el.scrollHeight - el.scrollTop - el.clientHeight;
        stickToBottomRef.current = distanceFromBottom < 48;
        setShowScrollButton(distanceFromBottom > 150);
      } else {
        setShowScrollButton(el.scrollTop > 150);
      }
    },
    [browseFromBottom],
  );

  const setSectionScrollTop = useCallback(
    (top: number) => {
      const el = scrollRef.current;
      if (!el) return;

      const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTop = Math.min(Math.max(top, 0), maxScrollTop);
      updateScrollAffordances(el);
    },
    [updateScrollAffordances],
  );
  const restoreScrollPosition = useScrollRestoration(
    scrollRef,
    setSectionScrollTop,
  );

  const saveSectionScroll = useCallback(
    (filter: string) => {
      const el = scrollRef.current;
      if (!el) return;
      sectionScrollPositionsRef.current.set(
        `${activeTabId}:${filter}`,
        el.scrollTop,
      );
    },
    [activeTabId],
  );

  const handleFilterChange = useCallback(
    (nextFilter: string) => {
      if (nextFilter === activeFilter) {
        setActiveFilter(nextFilter);
        return;
      }
      saveSectionScroll(activeFilter);
      setActiveFilter(nextFilter);
    },
    [activeFilter, saveSectionScroll, setActiveFilter],
  );

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;

    sectionScrollPositionsRef.current.set(
      `${activeTabId}:${activeFilter}`,
      el.scrollTop,
    );
    updateScrollAffordances(el);
  }, [activeFilter, activeTabId, updateScrollAffordances]);

  const scrollToStart = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;

    if (browseFromBottom) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, [browseFromBottom]);

  useLayoutEffect(() => {
    const previous = previousScrollStateRef.current;
    const filterChanged = previous.activeFilter !== activeFilter;
    const queryChanged = previous.searchQuery !== searchQuery;
    const positionChanged = previous.inputBarPosition !== inputBarPosition;
    const justLoaded = previous.isLoading && !isLoading;
    const preserveTurnedOff =
      previous.preserveSectionScroll && !preserveSectionScroll;

    if (positionChanged) {
      sectionScrollPositionsRef.current.clear();
    }

    previousScrollStateRef.current = {
      activeFilter,
      searchQuery,
      inputBarPosition,
      isLoading,
      preserveSectionScroll,
    };

    if (
      isLoading ||
      (!filterChanged &&
        !queryChanged &&
        !positionChanged &&
        !justLoaded &&
        !preserveTurnedOff)
    ) {
      return;
    }

    const el = scrollRef.current;
    if (!el) return;
    const savedTop =
      preserveSectionScroll && !positionChanged && !queryChanged
        ? sectionScrollPositionsRef.current.get(
            `${activeTabId}:${activeFilter}`,
          )
        : undefined;
    return restoreScrollPosition(
      typeof savedTop === "number" ? () => savedTop : getSectionStartScrollTop,
    );
  }, [
    activeFilter,
    activeTabId,
    getSectionStartScrollTop,
    inputBarPosition,
    isLoading,
    preserveSectionScroll,
    restoreScrollPosition,
    searchQuery,
  ]);

  // When the list changes in bottom mode, stay pinned only if the user was near bottom.
  useEffect(() => {
    if (!browseFromBottom) return;
    const el = scrollRef.current;
    if (!el) return;
    const pinToBottom = () => {
      if (stickToBottomRef.current)
        setSectionScrollTop(getSectionStartScrollTop(el));
    };
    const frame = requestAnimationFrame(pinToBottom);
    const observer = new ResizeObserver(pinToBottom);
    const content = el.lastElementChild;
    if (content) observer.observe(content);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [
    activeFilter,
    activeTabId,
    activeTagFilter,
    browseFromBottom,
    getSectionStartScrollTop,
    inputBarPosition,
    isLoading,
    items.length,
    searchQuery,
    setSectionScrollTop,
  ]);

  const saveTabScroll = useCallback(() => {
    if (scrollRef.current)
      tabScrollPositions.current.set(activeTabId, scrollRef.current.scrollTop);
    stickToBottomRef.current = false;
  }, [activeTabId]);
  const selectTab = useCallback(
    (id: string) => {
      if (id === activeTabId) return;
      saveTabScroll();
      setItemToDelete(null);
      setItemToMove(null);
      activateTab(id);
    },
    [activeTabId, activateTab, saveTabScroll, setItemToDelete, setItemToMove],
  );
  const addTab = useCallback(() => {
    saveTabScroll();
    setItemToDelete(null);
    setItemToMove(null);
    createTab();
  }, [saveTabScroll, createTab, setItemToDelete, setItemToMove]);
  const closeTab = useCallback(
    (id: string) => {
      if (id === activeTabId) {
        saveTabScroll();
        setItemToDelete(null);
        setItemToMove(null);
      }
      tabScrollPositions.current.delete(id);
      removeTab(id);
    },
    [activeTabId, removeTab, saveTabScroll, setItemToDelete, setItemToMove],
  );
  useLayoutEffect(() => {
    if (previousTabId.current === activeTabId) return;
    if (isLoading) return;
    previousTabId.current = activeTabId;
    const savedTop = tabScrollPositions.current.get(activeTabId);
    return restoreScrollPosition(
      typeof savedTop === "number" ? () => savedTop : getSectionStartScrollTop,
    );
  }, [activeTabId, isLoading, getSectionStartScrollTop, restoreScrollPosition]);

  return (
    <div
      suppressHydrationWarning
      className={clsx("flex h-screen w-screen flex-col")}
    >
      {/* Custom Titlebar */}
      <Titlebar
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={() => setSidebarCollapsed(!sidebarCollapsed)}
        onOpenSettings={() => setSettingsOpen(true)}
        onToggleSearch={toggleSearch}
        isProcessing={isProcessingImage}
        tabControls={{
          tabs: tabState.tabs,
          activeId: activeTabId,
          pageNames,
          onSelect: selectTab,
          onAdd: addTab,
          onClose: closeTab,
        }}
      />

      {/* Settings Modal */}
      <SettingsScreen
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
      <ConfirmModal
        isOpen={itemToDelete !== null}
        title="Delete Item"
        message="Are you sure you want to delete this item? This action cannot be undone."
        confirmLabel="Delete"
        onConfirm={confirmDelete}
        onCancel={() => setItemToDelete(null)}
        isDestructive={true}
      />
      <MoveModal
        isOpen={itemToMove !== null}
        onClose={() => setItemToMove(null)}
        onMove={handleMoveItem}
      />

      <div
        className={clsx(
          "flex flex-1 overflow-hidden",
          // "bg-white dark:bg-neutral-900",
          // "transparent:bg-white/0 transparent:dark:bg-black/0",
        )}
      >
        {/* Sidebar */}
        <Sidebar
          activeFilter={activeFilter}
          onFilterChange={handleFilterChange}
          isCollapsed={sidebarCollapsed}
          items={items}
          unseenPulseCount={unseenCount}
          onPagesChange={onPagesChange}
          onFoldersChange={setBoardFolders}
        />
        {/* Inline script: runs before first paint to collapse sidebar if needed */}
        <script
          suppressHydrationWarning
          dangerouslySetInnerHTML={{
            __html: `(${(() => {
              const s = window.__VAULTY_SETTINGS__;
              if (s && s.startCollapsed) {
                const el = document.getElementById("vaulty-sidebar");
                if (el) {
                  el.style.width = "0px";
                  el.style.borderRightWidth = "0px";
                  el.style.overflow = "hidden";
                }
              }
            }).toString()})()`,
          }}
        />

        {/* Main Content */}
        <main
          id="vault-tab-content"
          role="tabpanel"
          aria-labelledby={`vault-tab-${activeTabId}`}
          data-sidebar-collapsed={sidebarCollapsed}
          data-reduce-motion={settings.reduceMotion ?? false}
          className={clsx(
            "relative flex flex-1 flex-col overflow-hidden transition-colors",
            "bg-[var(--main-content-background-tint-light)]",
            "dark:bg-[var(--main-content-background-tint-dark)]",
          )}
        >
          <SidebarCornerShape />
          {/* Floating UI Container */}
          <div className="absolute top-4 right-6 z-50 flex flex-col items-end gap-2">
            <AnimatePresence mode="popLayout">
              {searchVisible && (
                <FloatingSearchBar
                  key="search-bar"
                  searchQuery={searchQuery}
                  setSearchQuery={setSearchQuery}
                  onSearch={handleSearch}
                  imageSearchStatus={imageSearchStatus}
                  onRetryImageSearch={retryImageSearch}
                  onClose={() => {
                    setSearchVisible(false);
                    handleSearch("");
                  }}
                />
              )}
              {activeFilter !== "feeds" && activeTagFilter && (
                <TagFilter
                  key="tag-filter"
                  activeTagFilter={activeTagFilter}
                  setActiveTagFilter={setActiveTagFilter}
                />
              )}
            </AnimatePresence>
          </div>

          {/* Unified Input Bar */}
          {
            <div
              inert={hideInput}
              aria-hidden={hideInput}
              className={clsx(
                "z-10 transition-all duration-300",
                settings.inputBarPosition === "top"
                  ? "shrink-0 px-4 py-4"
                  : "pointer-events-none absolute bottom-0 left-0 right-0 px-4 py-4 pt-8",
                hideInput &&
                  "h-0 overflow-hidden !p-0 opacity-0 pointer-events-none",
              )}
            >
              <div
                className={clsx(
                  "transition-all duration-300",
                  settings.inputBarPosition === "top"
                    ? "max-w-4xl"
                    : "pointer-events-auto",
                  hideInput && "pointer-events-none",
                )}
              >
                {tabState.tabs.map((tab) => (
                  <div key={tab.id} hidden={tab.id !== activeTabId}>
                    <InputBar
                      key={
                        persistInputBarStateOnSwitch
                          ? tab.id
                          : `${tab.id}:${tab.view.activeFilter}`
                      }
                      active={
                        tab.id === activeTabId &&
                        tab.view.activeFilter !== "feeds" &&
                        tab.view.activeFilter !== "boards"
                      }
                      onSubmit={handleAddItem}
                    />
                  </div>
                ))}
              </div>
            </div>
          }

          {/* Scroll Back Button */}
          <AnimatePresence>
            {showScrollButton && (
              <motion.button
                initial={{ opacity: 0, scale: 0.8, filter: "blur(4px)" }}
                animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
                exit={{ opacity: 0, scale: 0.8, filter: "blur(4px)" }}
                onClick={scrollToStart}
                className={clsx(
                  "cursor-pointer",
                  "absolute right-4 z-40 flex size-8 items-center justify-center rounded-full shadow-lg backdrop-blur",
                  "bg-white/90 dark:bg-neutral-800/90 text-[var(--accent-600)] dark:text-[var(--accent-400)]",
                  "border border-neutral-200 dark:border-neutral-700",
                  "hover:bg-neutral-200/90 dark:hover:bg-neutral-700/90 transition-colors",
                  settings.inputBarPosition === "bottom"
                    ? "bottom-[7rem]"
                    : "top-[7rem]",
                )}
                aria-label={
                  searchQuery.trim()
                    ? "Scroll to best matches"
                    : "Scroll to latest"
                }
              >
                <SFIcon
                  icon={browseFromBottom ? sfArrowDown : sfArrowUp}
                  size={12}
                />
              </motion.button>
            )}
          </AnimatePresence>

          {/* Content Area */}
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            data-view={isBoards ? "boards" : undefined}
            className="content-area flex-1 overflow-y-auto px-1.5 py-6 flex"
          >
            {progressiveScrollFeedBlur && !isBoards && (
              <ProgressiveBlur
                height={140}
                steps={10}
                direction="to top"
                className="absolute bottom-0 left-0 w-full z-5"
              />
            )}
            <div
              className={
                isBoards
                  ? clsx(
                      "w-full min-w-0",
                      (searchVisible || activeTagFilter) && "pt-14",
                    )
                  : undefined
              }
            >
              {/* Item List */}
              {activeFilter === "feeds" ? (
                <Feed
                  items={visibleFeedItems}
                  isLoading={isFeedLoading}
                  onSeen={markFeedItemSeen}
                />
              ) : isBoards ? (
                <BoardsView
                  items={displayItems}
                  pages={boardPages}
                  folders={boardFolders}
                  isLoading={isLoading || !boardSourcesLoaded}
                  hasFilters={Boolean(searchQuery.trim() || activeTagFilter)}
                  filterKey={`${searchQuery}:${activeTagFilter ?? ""}`}
                  onTagClick={handleTagClick}
                  onUpdateTags={handleUpdateTags}
                  onDelete={handleDeleteItem}
                  onEdit={handleEditItem}
                  onMove={setItemToMove}
                />
              ) : (
                <ItemList
                  items={displayItems}
                  scrollRef={scrollRef}
                  onTagClick={handleTagClick}
                  onUpdateTags={handleUpdateTags}
                  onDelete={handleDeleteItem}
                  onEdit={handleEditItem}
                  onMove={setItemToMove}
                  isLoading={isLoading}
                  emptyMessage={
                    searchQuery
                      ? "No items match your search."
                      : {
                          main: "No items yet.",
                          sub: "Add something using the input.",
                        }
                  }
                />
              )}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
