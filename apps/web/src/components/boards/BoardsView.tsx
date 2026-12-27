"use client";

import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import SFIcon from "@bradleyhodges/sfsymbols-react";
import {
  sfFolder,
  sfRectangle3Group,
  sfTextPage,
  sfXmark,
} from "@bradleyhodges/sfsymbols";
import { ItemCard, type Item, type ItemCardProps } from "../items/ItemCard";
import { BoardSourcesDialog } from "./BoardSourcesDialog";
import { filterBoardItems, getBoardPreferences } from "@/lib/boards";
import type { Folder, Page } from "@/lib/storage";
import { useSettings } from "@/lib/settings";
import { buttonStyles } from "@/styles/Button";
import styles from "@/styles/modules/Boards.module.css";

const MemoItemCard = memo(ItemCard);
type CardActions = Omit<ItemCardProps, "item" | "variant">;
interface BoardsViewProps extends CardActions {
  items: Item[];
  pages: Page[];
  folders: Folder[];
  isLoading: boolean;
  hasFilters: boolean;
  filterKey: string;
}

function BoardItems({ items, ...actions }: CardActions & { items: Item[] }) {
  const [visibleCount, setVisibleCount] = useState(60);
  const gridRef = useRef<HTMLDivElement>(null);

  // Span one-pixel grid rows so cards keep their natural heights and DOM order.
  // Observe the cards themselves: images, edits, and width changes can resize them.
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const measure = (card: Element) => {
      const tile = card.parentElement;
      if (tile)
        tile.style.gridRowEnd = `span ${Math.ceil(card.getBoundingClientRect().height + 16)}`;
    };
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) measure(entry.target);
    });
    const cards = Array.from(grid.children).flatMap((tile) =>
      tile.firstElementChild ? [tile.firstElementChild] : [],
    );
    for (const card of cards) {
      measure(card);
      observer.observe(card);
    }
    return () => {
      observer.disconnect();
      for (const card of cards)
        card.parentElement?.style.removeProperty("grid-row-end");
    };
  }, [items, visibleCount]);

  return (
    <>
      <div ref={gridRef} className={styles.masonry} data-board-layout="masonry">
        {items.slice(0, visibleCount).map((item) => (
          <div className={styles.tile} key={item.id}>
            <MemoItemCard item={item} variant="board" {...actions} />
          </div>
        ))}
      </div>
      {items.length > visibleCount && (
        <div className={styles.loadMore}>
          <button
            type="button"
            className={buttonStyles.base}
            onClick={() => setVisibleCount((count) => count + 60)}
          >
            Show more ({items.length - visibleCount} remaining)
          </button>
        </div>
      )}
    </>
  );
}

export function BoardsView({
  items,
  pages,
  folders,
  isLoading,
  hasFilters,
  filterKey,
  ...actions
}: BoardsViewProps) {
  const { settings, update } = useSettings();
  const preferences = useMemo(
    () => getBoardPreferences(settings.boards),
    [settings.boards],
  );
  const boardItems = useMemo(
    () => filterBoardItems(items, preferences, pages, folders),
    [items, preferences, pages, folders],
  );
  const sources =
    preferences.sourceMode === "selected"
      ? [
          ...preferences.folderIds.map((id) => ({
            id,
            key: "folderIds" as const,
            name:
              folders.find((folder) => folder.id === id)?.name ??
              "Deleted folder",
            icon: sfFolder,
          })),
          ...preferences.pageIds.map((id) => ({
            id,
            key: "pageIds" as const,
            name: pages.find((page) => page.id === id)?.name ?? "Deleted page",
            icon: sfTextPage,
          })),
        ]
      : [];

  return (
    <section className={styles.board} aria-label="Boards">
      <header className={styles.header}>
        <h1 className={styles.title}>Boards</h1>
        <div className={styles.toolbar}>
          <BoardSourcesDialog
            preferences={preferences}
            pages={pages}
            folders={folders}
            onChange={(boards) => update({ boards })}
          />
        </div>
      </header>
      {isLoading ? (
        <div
          className={styles.loadingGrid}
          aria-label="Loading board"
          aria-busy="true"
        >
          {[0, 1, 2, 3, 4, 5].map((id) => (
            <div key={id} className={styles.skeleton} />
          ))}
        </div>
      ) : boardItems.length ? (
        <BoardItems
          key={`${filterKey}:${JSON.stringify([preferences.sourceMode, preferences.pageIds, preferences.folderIds])}`}
          items={boardItems}
          {...actions}
        />
      ) : (
        <div className={styles.empty}>
          <SFIcon
            icon={sfRectangle3Group}
            size={30}
            className="mb-4 opacity-30"
          />
          <h2>
            {hasFilters ? "No matching items" : "Make room for inspiration"}
          </h2>
          <p>
            {hasFilters
              ? "Try a different search or tag."
              : preferences.sourceMode === "selected"
                ? "Add a page or folder with saved items to start filling your board."
                : "Save something in Home, or add specific pages and folders using Add sources."}
          </p>
        </div>
      )}
    </section>
  );
}
