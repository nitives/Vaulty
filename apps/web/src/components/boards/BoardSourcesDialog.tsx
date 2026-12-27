"use client";

import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import SFIcon from "@bradleyhodges/sfsymbols-react";
import {
  sfFolder,
  sfTextPage,
  sfXmark,
  sfPlus,
  sfPencil,
} from "@bradleyhodges/sfsymbols";
import {
  getBoardPageIds,
  getFolderPath,
  type BoardPreferences,
} from "@/lib/boards";
import type { Folder, Page } from "@/lib/storage";
import { buttonStyles } from "@/styles/Button";
import styles from "@/styles/modules/Boards.module.css";

interface BoardSourcesDialogProps {
  preferences: BoardPreferences;
  pages: Page[];
  folders: Folder[];
  onChange: (preferences: BoardPreferences) => void;
}

export function BoardSourcesDialog({
  preferences,
  pages,
  folders,
  onChange,
}: BoardSourcesDialogProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(preferences);
  const [query, setQuery] = useState("");
  const inheritedPages = getBoardPageIds(
    { ...draft, pageIds: [] },
    pages,
    folders,
  );
  const sourceCount = draft.pageIds.length + draft.folderIds.length;
  const toggle = (key: "pageIds" | "folderIds", id: string) => {
    setDraft((previous) => ({
      ...previous,
      sourceMode: "selected",
      [key]: previous[key].includes(id)
        ? previous[key].filter((value) => value !== id)
        : [...previous[key], id],
    }));
  };
  const sources = [
    ...folders.map((folder) => ({
      id: folder.id,
      key: "folderIds" as const,
      name: folder.name,
      path: getFolderPath(folder.parentFolderId, folders),
      icon: sfFolder,
      detail: "Folder · includes nested pages",
    })),
    ...pages.map((page) => ({
      id: page.id,
      key: "pageIds" as const,
      name: page.name,
      path: getFolderPath(page.folderId, folders),
      icon: sfTextPage,
      detail: "Page",
    })),
  ].filter((source) =>
    `${source.name} ${source.path}`
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setDraft(preferences);
          setQuery("");
        }
        setOpen(next);
      }}
    >
      <Dialog.Trigger asChild>
        <button type="button" className={styles.sourcesButton}>
          <SFIcon icon={sfPencil} size={12} />
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content className={styles.dialog}>
          <div className={styles.dialogHeader}>
            <div>
              <Dialog.Title className={styles.dialogTitle}>
                Board sources
              </Dialog.Title>
              <Dialog.Description className={styles.description}>
                Choose what appears on your board. Your items stay in their
                original pages.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                className={styles.iconButton}
                aria-label="Close board sources"
              >
                <SFIcon icon={sfXmark} size={12} />
              </button>
            </Dialog.Close>
          </div>
          <fieldset className={styles.scopeOptions}>
            <legend className="sr-only">Items to include</legend>
            <label>
              <input
                type="radio"
                name="board-source-mode"
                checked={draft.sourceMode === "all"}
                onChange={() => setDraft({ ...draft, sourceMode: "all" })}
              />
              Entire library
            </label>
            <label>
              <input
                type="radio"
                name="board-source-mode"
                checked={draft.sourceMode === "selected"}
                onChange={() => setDraft({ ...draft, sourceMode: "selected" })}
              />
              Specific pages and folders
            </label>
          </fieldset>
          <input
            type="search"
            className={styles.sourceSearch}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Find a page or folder…"
            aria-label="Find a page or folder"
          />
          <div className={styles.sourceList}>
            {sources.map((source) => {
              const inherited =
                draft.sourceMode === "selected" &&
                source.key === "pageIds" &&
                inheritedPages.has(source.id);
              return (
                <label
                  key={`${source.key}:${source.id}`}
                  className={styles.sourceOption}
                >
                  <input
                    type="checkbox"
                    checked={
                      inherited ||
                      (draft.sourceMode === "selected" &&
                        draft[source.key].includes(source.id))
                    }
                    disabled={
                      inherited && !draft[source.key].includes(source.id)
                    }
                    onChange={() => toggle(source.key, source.id)}
                  />
                  <SFIcon
                    icon={source.icon}
                    size={16}
                    className="shrink-0 opacity-50"
                  />
                  <span className="min-w-0">
                    <span className={styles.sourceName}>{source.name}</span>
                    <span className={styles.sourceDetail}>
                      {source.path ? `${source.path} · ` : ""}
                      {inherited ? "Included via folder" : source.detail}
                    </span>
                  </span>
                </label>
              );
            })}
            {sources.length === 0 && (
              <p className={styles.sourceEmpty}>
                {query
                  ? "No matching pages or folders."
                  : "Create pages and folders in the sidebar to add them here."}
              </p>
            )}
          </div>
          <div className={styles.dialogFooter}>
            <p className={styles.description}>
              {draft.sourceMode === "all"
                ? "All saved items included"
                : `${sourceCount} ${sourceCount === 1 ? "source" : "sources"} selected`}
            </p>
            <div className="flex gap-2">
              <Dialog.Close asChild>
                <button type="button" className={buttonStyles.base}>
                  Cancel
                </button>
              </Dialog.Close>
              <button
                type="button"
                className={buttonStyles.primary}
                onClick={() => {
                  onChange({
                    ...preferences,
                    sourceMode: draft.sourceMode,
                    pageIds: draft.pageIds,
                    folderIds: draft.folderIds,
                  });
                  setOpen(false);
                }}
              >
                Apply
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
