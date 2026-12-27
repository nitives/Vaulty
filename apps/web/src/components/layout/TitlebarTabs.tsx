"use client";

import { useCallback, useEffect, useRef } from "react";
import clsx from "clsx";
import SFIcon from "@bradleyhodges/sfsymbols-react";
import {
  sfPlus,
  sfXmark,
  sfTrayFull,
  sfNoteText,
  sfPhoto,
  sfLink,
  sfWaveform,
  sfTextPage,
  sfMagnifyingglass,
  sfRectangle3Group,
} from "@bradleyhodges/sfsymbols";
import { adjacentTab, tabTitle, type VaultTab } from "@/lib/tabs";
import { getElectronAPI } from "@/lib/electron";
import type { TabShortcut } from "../../../../desktop/lib/tab-shortcuts";
import styles from "@/styles/modules/TitlebarTabs.module.css";

export interface TitlebarTabsProps {
  tabs: VaultTab[];
  activeId: string;
  pageNames: Record<string, string>;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onClose: (id: string) => void;
}
function tabIcon(tab: VaultTab) {
  if (tab.view.searchQuery.trim()) return sfMagnifyingglass;
  return (
    {
      all: sfTrayFull,
      notes: sfNoteText,
      images: sfPhoto,
      links: sfLink,
      audio: sfWaveform,
      boards: sfRectangle3Group,
    }[tab.view.activeFilter] ?? sfTextPage
  );
}

export function TitlebarTabs({
  tabs,
  activeId,
  pageNames,
  onSelect,
  onAdd,
  onClose,
}: TitlebarTabsProps) {
  const list = useRef<HTMLDivElement>(null);
  const select = useCallback(
    (id: string, focus = false) => {
      onSelect(id);
      if (focus)
        requestAnimationFrame(() => {
          list.current
            ?.querySelector<HTMLButtonElement>(
              `[data-tab-id="${CSS.escape(id)}"]`,
            )
            ?.focus({ preventScroll: true });
        });
    },
    [onSelect],
  );

  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId]);

  const shortcut = useCallback(
    (action: TabShortcut) => {
      if (action === "new") onAdd();
      else if (action === "close") onClose(activeId);
      else if (tabs.length > 1) {
        select(adjacentTab(tabs, activeId, action === "next" ? 1 : -1), true);
      }
    },
    [tabs, activeId, onAdd, onClose, select],
  );

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.altKey) return;
      let action: TabShortcut | null = null;
      if (event.ctrlKey && event.key === "Tab")
        action = event.shiftKey ? "previous" : "next";
      else if ((event.ctrlKey || event.metaKey) && !event.shiftKey) {
        if (event.key.toLowerCase() === "t") action = "new";
        if (event.key.toLowerCase() === "w") action = "close";
      }
      if (action) {
        event.preventDefault();
        event.stopPropagation();
        shortcut(action);
      }
    };
    window.addEventListener("keydown", keydown, { capture: true });
    const unsubscribe = getElectronAPI()?.onTabShortcut?.(shortcut);
    return () => {
      window.removeEventListener("keydown", keydown, { capture: true });
      unsubscribe?.();
    };
  }, [shortcut]);

  return (
    <div className={styles.group}>
      <div
        ref={list}
        className={styles.list}
        role="tablist"
        aria-label="Vault tabs"
      >
        {tabs.map((tab) => (
          <div
            key={tab.id}
            className={clsx(styles.tab, tab.id === activeId && styles.active)}
            onAuxClick={(event) => {
              if (event.button === 1) {
                event.preventDefault();
                onClose(tab.id);
              }
            }}
          >
            <button
              type="button"
              role="tab"
              id={`vault-tab-${tab.id}`}
              data-tab-id={tab.id}
              aria-selected={tab.id === activeId}
              aria-controls="vault-tab-content"
              tabIndex={tab.id === activeId ? 0 : -1}
              className={styles.select}
              title={tabTitle(tab, pageNames)}
              onClick={() => select(tab.id)}
              onKeyDown={(event) => {
                let id: string | undefined;
                if (event.key === "ArrowRight")
                  id = adjacentTab(tabs, tab.id, 1);
                if (event.key === "ArrowLeft")
                  id = adjacentTab(tabs, tab.id, -1);
                if (event.key === "Home") id = tabs[0].id;
                if (event.key === "End") id = tabs[tabs.length - 1].id;
                if (id) {
                  event.preventDefault();
                  select(id, true);
                }
                if (event.key === "Delete") {
                  event.preventDefault();
                  onClose(tab.id);
                }
              }}
            >
              <SFIcon icon={tabIcon(tab)} size={12} className={styles.icon} />
              <span className={styles.label}>{tabTitle(tab, pageNames)}</span>
            </button>
            {tabs.length > 1 && (
              <button
                type="button"
                className={styles.close}
                onClick={() => onClose(tab.id)}
                aria-label={`Close ${tabTitle(tab, pageNames)} tab`}
                title="Close tab (Ctrl+W)"
              >
                <SFIcon icon={sfXmark} size={9} />
              </button>
            )}
          </div>
        ))}
      </div>
      <button
        type="button"
        className={styles.add}
        onClick={onAdd}
        aria-label="New tab"
        title="New tab (Ctrl+T)"
      >
        <SFIcon icon={sfPlus} size={10} />
      </button>
    </div>
  );
}
