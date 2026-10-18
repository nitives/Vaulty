"use client";
import { memo, useCallback, type RefObject } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ItemCard, Item, type DeleteItemOptions } from "./ItemCard";
import styles from "@/styles/modules/ItemList.module.css";

const MemoItemCard = memo(ItemCard);

interface ItemListProps {
  items: Item[];
  scrollRef?: RefObject<HTMLDivElement | null>;
  onTagClick?: (tag: string) => void;
  onDelete?: (id: string, options?: DeleteItemOptions) => void;
  onEdit?: (id: string, newContent: string) => void;
  onUpdateTags?: (id: string, newTags: string[]) => void;
  onMove?: (id: string) => void;
  emptyMessage?:
    | {
        main: string;
        sub?: string;
        inputIsTop?: boolean;
      }
    | string;
  isLoading?: boolean;
}

export function ItemList({
  items,
  scrollRef,
  onTagClick,
  onDelete,
  onEdit,
  onUpdateTags,
  onMove,
  emptyMessage,
  isLoading = false,
}: ItemListProps) {
  "use no memo"; // TanStack Virtual owns mutable measurements and scroll state.
  const getItemKey = useCallback((index: number) => items[index].id, [items]);
  const estimateSize = useCallback(
    (index: number) => {
      const item = items[index];
      if (item.type === "image" || item.type === "video") return 340;
      if (item.type === "audio" || item.type === "link") return 160;
      return Math.min(500, 60 + item.content.split("\n").length * 20);
    },
    [items],
  );
  // This component explicitly opts out of compiler memoization above.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef?.current ?? null,
    enabled: !!scrollRef && !isLoading,
    getItemKey,
    estimateSize,
    overscan: 5,
    gap: 4,
    // The content area's py-6 places the list 24px below the scroll origin.
    scrollMargin: 24,
  });

  if (isLoading) {
    return (
      <div className="flex flex-col gap-1">
        {[1, 2, 3].map((i) => (
          <div key={i} className="flex gap-3 px-2 py-2">
            <div className="flex-1 space-y-2">
              <div className="flex items-center gap-2">
                <div className="h-3 w-16 animate-pulse rounded bg-black/15 dark:bg-white/10" />
                <div className="h-3 w-12 animate-pulse rounded bg-black/15 dark:bg-white/10" />
              </div>
              <div className="h-4 w-3/4 animate-pulse rounded bg-black/15 dark:bg-white/10" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (items.length === 0) {
    const mainMessage =
      typeof emptyMessage === "string" ? emptyMessage : emptyMessage?.main;
    const subMessage =
      typeof emptyMessage === "object" ? emptyMessage?.sub : undefined;

    return (
      <div className="flex flex-col h-full max-w-sm mx-auto items-center justify-center py-16 text-center">
        <h1 className="font-bold text-black/90 dark:text-white/90">
          {mainMessage || "No items yet."}
        </h1>
        {subMessage && (
          <p className="text-sm text-black/50 dark:text-white/50">
            {subMessage}
          </p>
        )}
      </div>
    );
  }

  const cardProps = { onTagClick, onDelete, onEdit, onUpdateTags, onMove };
  if (scrollRef) {
    return (
      <div
        className={styles.list}
        style={{ height: virtualizer.getTotalSize() }}
      >
        {virtualizer.getVirtualItems().map((row) => (
          <div
            key={row.key}
            data-index={row.index}
            ref={virtualizer.measureElement}
            className={styles.row}
            style={{ top: row.start - virtualizer.options.scrollMargin }}
          >
            <MemoItemCard item={items[row.index]} {...cardProps} />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1 scroll-feed">
      {items.map((item) => (
        <MemoItemCard
          key={item.id}
          item={item}
          onTagClick={onTagClick}
          onDelete={onDelete}
          onEdit={onEdit}
          onUpdateTags={onUpdateTags}
          onMove={onMove}
        />
      ))}
    </div>
  );
}
