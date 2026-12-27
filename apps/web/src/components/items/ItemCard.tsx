import { formatTimeShort } from "@/lib/utils";
import {
  sfEllipsis,
  sfTrash,
  sfPencil,
  sfFolder,
} from "@bradleyhodges/sfsymbols";
import SFIcon from "@bradleyhodges/sfsymbols-react";
import { DropdownMenu } from "../ui/DropdownMenu";
import { renderMarkdown, setMarkdownTaskChecked } from "@/lib/markdown";
import { useSettings } from "@/lib/settings";
import { useResolvedMediaUrl } from "@/hooks/useResolvedMediaUrl";
import { useState, useRef, useEffect, useCallback } from "react";
import clsx from "clsx";
import { buttonStyles } from "@/styles/Button";
import { Lightbox } from "../modals/Lightbox";
import { AudioWidget } from "./AudioWidget";
import { LinkWidget } from "./LinkWidget";
import { AddTagButton, Tags } from "./Tags";
import { VideoCard } from "./types/VideoCard";

export interface Item {
  id: string;
  type: "note" | "image" | "link" | "reminder" | "audio" | "video";
  content: string;
  tags: string[];
  createdAt: Date;
  updatedAt?: Date;
  reminder?: Date;
  imageUrl?: string;
  imageUrls?: string[];
  size?: number;
  analyzed?: {
    tags: string[];
    content: string;
  };
  metadata?: {
    title?: string;
    siteName?: string;
    description?: string;
    image?: string;
    artist?: string;
    album?: string;
    year?: string;
  };
  pageId?: string;
}

export interface DeleteItemOptions {
  skipConfirmation?: boolean;
}

export interface ItemCardProps {
  item: Item;
  variant?: "feed" | "board";
  onTagClick?: (tag: string) => void;
  onUpdateTags?: (id: string, newTags: string[]) => void;
  onDelete?: (id: string, options?: DeleteItemOptions) => void;
  onEdit?: (id: string, newContent: string) => void;
  onMove?: (id: string) => void;
}

// Check if content is meaningful text (not just a filename)
function hasTextContent(
  content: string,
  imageUrl?: string,
  imageUrls?: string[],
): boolean {
  if (!content || content.trim() === "") return false;
  if (imageUrls && imageUrls.length > 1 && /^\d+\s+images$/i.test(content)) {
    return false;
  }
  // If content matches the image filename, it's not meaningful text
  const imagePaths = [imageUrl, ...(imageUrls ?? [])].filter(
    (path): path is string => Boolean(path),
  );
  for (const imagePath of imagePaths) {
    const filename = imagePath.split(/[\\/]/).pop() || "";
    // Remove timestamp prefix from filename for comparison
    const cleanFilename = filename.replace(/^\d+_(?:\d+_)?/, "");
    if (content === filename || content === cleanFilename) return false;
  }
  return true;
}

function formatSize(bytes?: number): string {
  if (bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface ImageTileProps {
  imagePath: string;
  imageCount: number;
  index: number;
  extraCount: number;
  onOpen: (imagePath: string) => void;
  fillWidth?: boolean;
}

function ImageTile({
  imagePath,
  imageCount,
  index,
  extraCount,
  onOpen,
  fillWidth = false,
}: ImageTileProps) {
  const imageUrl = useResolvedMediaUrl(imagePath);

  return (
    <button
      type="button"
      onClick={() => onOpen(imagePath)}
      className={clsx(
        "relative block overflow-hidden bg-black/5 text-left dark:bg-white/5",
        "cursor-pointer transition-opacity hover:opacity-90",
        imageCount === 1 ? "max-w-full rounded-[12px]" : "aspect-[4/3]",
        fillWidth && "w-full",
      )}
      aria-label={`Open saved image ${index + 1}`}
    >
      {imageUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={imageUrl}
          alt={`Saved image ${index + 1}`}
          className={clsx(
            imageCount === 1
              ? fillWidth
                ? "block h-auto w-full"
                : "block max-h-[300px] max-w-full object-contain"
              : "h-full w-full object-cover",
          )}
        />
      ) : (
        <div
          className={clsx(
            "animate-pulse bg-black/5 dark:bg-white/5",
            imageCount === 1 ? "h-32 w-48" : "h-full w-full",
          )}
        />
      )}
      {index === 3 && extraCount > 0 && (
        <span className="absolute inset-0 grid place-items-center bg-black/55 text-xl font-semibold text-white">
          +{extraCount}
        </span>
      )}
    </button>
  );
}

export function ItemCard({
  item,
  variant = "feed",
  onTagClick,
  onUpdateTags,
  onDelete,
  onEdit,
  onMove,
}: ItemCardProps) {
  const { settings } = useSettings();
  const [isHovered, setIsHovered] = useState(false);
  const [isShiftHeld, setIsShiftHeld] = useState(false);
  useEffect(() => {
    if (variant !== "feed" || !isHovered) return;
    const updateShift = (event: KeyboardEvent) =>
      setIsShiftHeld(event.shiftKey);
    const clearShift = () => setIsShiftHeld(false);
    const handleVisibility = () => {
      if (document.hidden) clearShift();
    };
    window.addEventListener("keydown", updateShift, true);
    window.addEventListener("keyup", updateShift, true);
    window.addEventListener("blur", clearShift);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener("keydown", updateShift, true);
      window.removeEventListener("keyup", updateShift, true);
      window.removeEventListener("blur", clearShift);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [isHovered, variant]);
  const [isEditing, setIsEditing] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const handleMenuOpenChange = useCallback((isOpen: boolean) => {
    setIsMenuOpen(isOpen);
    setMenuPosition(null);
  }, []);
  const [editContent, setEditContent] = useState(item.content);
  const [selectedImagePath, setSelectedImagePath] = useState<string | null>(
    null,
  );
  const selectedImageUrl = useResolvedMediaUrl(selectedImagePath);

  const isLink = item.type === "link";
  const isImage = item.type === "image";
  const isAudio = item.type === "audio";
  const isVideo = item.type === "video";
  const isReminder = item.type === "reminder";
  const imagePaths =
    item.imageUrls && item.imageUrls.length > 0
      ? item.imageUrls
      : item.imageUrl
        ? [item.imageUrl]
        : [];
  const showContent = hasTextContent(
    item.content,
    item.imageUrl,
    item.imageUrls,
  );

  // Tags Editing State
  const [tagInput, setTagInput] = useState("");
  const [isAddingTag, setIsAddingTag] = useState(false);
  const tagInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isAddingTag && tagInputRef.current) {
      tagInputRef.current.focus();
    }
  }, [isAddingTag]);

  const handleTaskToggle = useCallback(
    (lineIndex: number, checked: boolean) => {
      if (!onEdit) return;

      const nextContent = setMarkdownTaskChecked(
        item.content,
        lineIndex,
        checked,
      );
      if (nextContent !== item.content) {
        onEdit(item.id, nextContent);
      }
    },
    [item.content, item.id, onEdit],
  );

  const handleAddTag = () => {
    if (!tagInput.trim() || !onUpdateTags) {
      setIsAddingTag(false);
      return;
    }
    const currentTags = item.tags || [];
    if (!currentTags.includes(tagInput.trim())) {
      onUpdateTags(item.id, [...currentTags, tagInput.trim()]);
    }
    setTagInput("");
    setIsAddingTag(false);
  };

  const handleRemoveTag = (tagToRemove: string) => {
    if (!onUpdateTags) return;
    onUpdateTags(
      item.id,
      item.tags.filter((t) => t !== tagToRemove),
    );
  };

  const handleSaveEdit = () => {
    const currentContent = showContent ? item.content : "";
    if (editContent.trim() !== currentContent.trim()) {
      onEdit?.(item.id, editContent);
    }
    setIsEditing(false);
  };

  const isBoardTextCard =
    variant === "board" && (item.type === "note" || item.type === "reminder");

  return (
    <article
      data-item-type={item.type}
      className={clsx(
        "group relative flex min-w-0 gap-3 transition-colors",
        variant === "feed" && "rounded-xl p-1.5",
      )}
      onPointerEnter={(event) => {
        if (variant !== "feed") return;
        setIsHovered(true);
        setIsShiftHeld(event.shiftKey);
      }}
      onPointerLeave={() => {
        setIsHovered(false);
        setIsShiftHeld(false);
      }}
      onContextMenu={(event) => {
        // Keep native text-editing menus available while editing an item.
        if (
          event.target instanceof Element &&
          event.target.closest("input, textarea, [contenteditable]")
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        setMenuPosition({ x: event.clientX, y: event.clientY });
        setIsMenuOpen(true);
      }}
    >
      {/* Avatar/Type Badge */}

      {/* Content */}
      <div className="min-w-0 flex-1">
        {/* Timestamp */}
        <div className="flex items-center gap-2">
          <span
            data-vaulty-hierarchy="secondary"
            id="item-time"
            className={clsx(
              "text-xs font-medium leading-2.5",
              "text-black/25 dark:text-white/25",
            )}
          >
            {formatTimeShort(item.createdAt)}
            {settings.showImageSize &&
              item.type === "image" &&
              item.size !== undefined && <> • {formatSize(item.size)}</>}
          </span>
        </div>

        <div
          style={{
            borderWidth: isBoardTextCard ? "var(--hairline)" : undefined,
          }}
          className={
            isBoardTextCard
              ? "mt-2 rounded-xl border border-black/[0.07] bg-amber-50/70 p-1 px-2 shadow-xs dark:border-white/[0.08] dark:bg-amber-100/[0.035]"
              : undefined
          }
        >
          {/* Text content */}
          {(showContent || isEditing) && (
            <div className={isBoardTextCard ? undefined : "mt-2"}>
              {isEditing ? (
                <div className="flex flex-col gap-2 mt-2 w-full">
                  <textarea
                    value={editContent}
                    onChange={(e) => setEditContent(e.target.value)}
                    className="w-full resize rounded-lg border border-white/5 dark:border-white/5 bg-white dark:bg-neutral-800 p-2 text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400  focus:ring-1 focus:ring-white/0 outline-none"
                    rows={4}
                    autoFocus
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      onClick={() => {
                        setEditContent(showContent ? item.content : "");
                        setIsEditing(false);
                      }}
                      className={clsx(buttonStyles.base)}
                    >
                      Cancel
                    </button>
                    <button
                      onClick={handleSaveEdit}
                      className={clsx(buttonStyles.primary)}
                    >
                      Save
                    </button>
                  </div>
                </div>
              ) : isLink ? (
                <LinkWidget item={item} fullWidth={variant === "board"} />
              ) : (
                <div className="text-sm text-neutral-700 dark:text-neutral-300 break-words">
                  {renderMarkdown(item.content, {
                    onTaskToggle: onEdit ? handleTaskToggle : undefined,
                  })}
                </div>
              )}
            </div>
          )}

          {/* Image / Video / Audio */}
          {isImage && imagePaths.length > 0 && (
            <div
              className={clsx(
                "mt-2 overflow-hidden rounded-[12px]",
                imagePaths.length === 1
                  ? "max-w-md"
                  : "grid max-w-2xl grid-cols-2 gap-1",
              )}
            >
              {imagePaths.slice(0, 4).map((imagePath, index) => {
                const extraCount = imagePaths.length - 4;

                return (
                  <ImageTile
                    key={`${imagePath}-${index}`}
                    imagePath={imagePath}
                    imageCount={imagePaths.length}
                    index={index}
                    extraCount={extraCount}
                    onOpen={setSelectedImagePath}
                    fillWidth={variant === "board"}
                  />
                );
              })}
              <Lightbox
                isOpen={selectedImagePath !== null && Boolean(selectedImageUrl)}
                onClose={() => setSelectedImagePath(null)}
                imageUrl={selectedImageUrl}
                alt="Saved image"
              />
            </div>
          )}
          {/* Image Filename */}
          {settings.showImageFileName && isImage && imagePaths.length > 0 && (
            <div className="mt-2 text-sm text-black/50 dark:text-white/50 mb-2">
              {item.content}
            </div>
          )}

          {isAudio && item.imageUrl && (
            <AudioWidget item={item} audioUrl={item.imageUrl} />
          )}

          {isVideo && item.imageUrl && <VideoCard item={item} />}

          {/* Reminder */}
          {isReminder && item.reminder && (
            <div className="mt-1 flex items-center gap-1.5 text-sm text-amber-600 dark:text-amber-400">
              <svg
                className="h-4 w-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                />
              </svg>
              <span>Reminder: {item.reminder.toLocaleDateString()}</span>
            </div>
          )}

          {/* Tags */}
          {(item.tags.length > 0 || isEditing || isAddingTag) && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1 group/tags">
              {item.tags.map((tag) => (
                <Tags
                  key={tag}
                  tag={tag}
                  onTagClick={onTagClick}
                  onUpdateTags={onUpdateTags}
                  handleRemoveTag={handleRemoveTag}
                />
              ))}

              {onUpdateTags && isAddingTag ? (
                <div className="flex items-center ml-1">
                  <input
                    ref={tagInputRef}
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleAddTag();
                      if (e.key === "Escape") {
                        setIsAddingTag(false);
                        setTagInput("");
                      }
                    }}
                    onBlur={handleAddTag}
                    className="w-20 rounded border border-white/5 bg-black/5 dark:bg-white/5 px-1 text-xs text-black/50 dark:text-white/50 outline-none focus:ring-1 focus:ring-neutral-500/30"
                    placeholder="tag"
                  />
                </div>
              ) : null}

              {onUpdateTags && !isAddingTag && (
                <AddTagButton
                  isEditing={isEditing}
                  setIsAddingTag={setIsAddingTag}
                />
              )}
            </div>
          )}
        </div>
      </div>

      {/* More menu - appears on hover */}
      <div className="absolute top-2 right-2 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        {variant === "feed" && isHovered && isShiftHeld && onDelete && (
          <button
            type="button"
            aria-label="Delete immediately"
            title="Delete immediately (Shift)"
            className="rounded-[10px] size-7 flex items-center justify-center cursor-pointer text-red-600 transition-colors hover:bg-red-500/10 dark:text-red-400 dark:hover:bg-red-400/10"
            onClick={(event) => {
              event.stopPropagation();
              if (event.shiftKey) onDelete(item.id, { skipConfirmation: true });
            }}
          >
            <SFIcon icon={sfTrash} size={12} />
          </button>
        )}
        <DropdownMenu
          trigger={<SFIcon icon={sfEllipsis} size={12} />}
          hideTrigger={variant === "board"}
          isOpen={isMenuOpen}
          onOpenChange={handleMenuOpenChange}
          position={menuPosition}
          items={[
            ...(onEdit
              ? [
                  {
                    label: "Edit",
                    icon: sfPencil,
                    onClick: () => {
                      setEditContent(showContent ? item.content : "");
                      setIsEditing(true);
                    },
                  },
                ]
              : []),
            {
              label: "Move to Page",
              icon: sfFolder,
              onClick: () => onMove?.(item.id),
            },
            {
              label: "Delete",
              icon: sfTrash,
              onClick: () => onDelete?.(item.id),
              variant: "danger",
            },
          ]}
        />
      </div>
    </article>
  );
}
