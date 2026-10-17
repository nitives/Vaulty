"use client";

import {
  useCallback,
  useEffect,
  useReducer,
  useState,
  type SetStateAction,
} from "react";
import {
  initialTabs,
  parseTabSession,
  TAB_SESSION_KEY,
  tabsReducer,
} from "@/lib/tabs";

export function useVaultTabs() {
  const [state, dispatch] = useReducer(tabsReducer, undefined, initialTabs);
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    let disposed = false;
    queueMicrotask(() => {
      if (disposed) return;
      try {
        const saved = parseTabSession(sessionStorage.getItem(TAB_SESSION_KEY));
        if (saved) dispatch({ type: "restore", state: saved });
      } catch {
        /* Navigation still works when browser storage is unavailable. */
      }
      setRestored(true);
    });
    return () => {
      disposed = true;
    };
  }, []);
  useEffect(() => {
    if (restored)
      try {
        sessionStorage.setItem(TAB_SESSION_KEY, JSON.stringify(state));
      } catch {
        /* Best effort. */
      }
  }, [state, restored]);

  const active = state.tabs.find((t) => t.id === state.activeId)!;
  const setActiveFilter = useCallback(
    (value: SetStateAction<string>) =>
      dispatch({ type: "filter", id: state.activeId, value }),
    [state.activeId],
  );
  const setSearchQuery = useCallback(
    (value: SetStateAction<string>) =>
      dispatch({ type: "query", id: state.activeId, value }),
    [state.activeId],
  );
  const setActiveTagFilter = useCallback(
    (value: SetStateAction<string | null>) =>
      dispatch({ type: "tag", id: state.activeId, value }),
    [state.activeId],
  );
  const setSearchVisible = useCallback(
    (value: SetStateAction<boolean>) =>
      dispatch({ type: "search-visible", id: state.activeId, value }),
    [state.activeId],
  );
  const activate = useCallback(
    (id: string) => dispatch({ type: "activate", id }),
    [],
  );
  const add = useCallback(
    () => dispatch({ type: "add", id: crypto.randomUUID() }),
    [],
  );
  const close = useCallback(
    (id: string) =>
      dispatch({ type: "close", id, replacementId: crypto.randomUUID() }),
    [],
  );
  const reconcilePages = useCallback(
    (ids: string[]) => dispatch({ type: "pages", ids }),
    [],
  );
  return {
    ...state,
    active,
    add,
    close,
    activate,
    reconcilePages,
    restored,
    setSearchVisible,
    controls: {
      ...active.view,
      setActiveFilter,
      setSearchQuery,
      setActiveTagFilter,
    },
  };
}
