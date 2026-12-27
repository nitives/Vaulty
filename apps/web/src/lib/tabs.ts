export interface TabView {
  activeFilter: string;
  searchQuery: string;
  activeTagFilter: string | null;
  searchVisible: boolean;
}
export interface VaultTab {
  id: string;
  isNew: boolean;
  view: TabView;
}
export interface TabsState {
  tabs: VaultTab[];
  activeId: string;
}
type Value<T> = T | ((previous: T) => T);
export type TabAction =
  | { type: "add"; id: string }
  | { type: "activate"; id: string }
  | { type: "close"; id: string; replacementId: string }
  | { type: "filter"; id: string; value: Value<string> }
  | { type: "query"; id: string; value: Value<string> }
  | { type: "tag"; id: string; value: Value<string | null> }
  | { type: "search-visible"; id: string; value: Value<boolean> }
  | { type: "pages"; ids: string[] }
  | { type: "restore"; state: TabsState };

export const TAB_SESSION_KEY = "vaulty-tabs-v1";
export function createTab(id: string): VaultTab {
  return {
    id,
    isNew: true,
    view: {
      activeFilter: "all",
      searchQuery: "",
      activeTagFilter: null,
      searchVisible: false,
    },
  };
}
export function initialTabs(): TabsState {
  return { tabs: [createTab("initial")], activeId: "initial" };
}
function resolve<T>(value: Value<T>, previous: T): T {
  return typeof value === "function"
    ? (value as (previous: T) => T)(previous)
    : value;
}
export function tabsReducer(state: TabsState, action: TabAction): TabsState {
  if (action.type === "restore") return action.state;
  if (action.type === "add")
    return { tabs: [...state.tabs, createTab(action.id)], activeId: action.id };
  if (action.type === "activate")
    return state.tabs.some((t) => t.id === action.id)
      ? { ...state, activeId: action.id }
      : state;
  if (action.type === "close") {
    const index = state.tabs.findIndex((t) => t.id === action.id);
    if (index < 0) return state;
    if (state.tabs.length === 1)
      return {
        tabs: [createTab(action.replacementId)],
        activeId: action.replacementId,
      };
    const tabs = state.tabs.filter((t) => t.id !== action.id);
    return {
      tabs,
      activeId:
        action.id === state.activeId
          ? tabs[Math.min(index, tabs.length - 1)].id
          : state.activeId,
    };
  }
  if (action.type === "pages") {
    const valid = new Set(action.ids.map((id) => `page:${id}`));
    if (
      !state.tabs.some(
        (t) =>
          t.view.activeFilter.startsWith("page:") &&
          !valid.has(t.view.activeFilter),
      )
    )
      return state;
    return {
      ...state,
      tabs: state.tabs.map((t) =>
        t.view.activeFilter.startsWith("page:") &&
        !valid.has(t.view.activeFilter)
          ? { ...t, isNew: false, view: { ...t.view, activeFilter: "all" } }
          : t,
      ),
    };
  }
  return {
    ...state,
    tabs: state.tabs.map((tab) => {
      if (tab.id !== action.id) return tab;
      const view = { ...tab.view };
      switch (action.type) {
        case "filter":
          view.activeFilter = resolve(action.value, view.activeFilter);
          break;
        case "query":
          view.searchQuery = resolve(action.value, view.searchQuery);
          break;
        case "tag":
          view.activeTagFilter = resolve(action.value, view.activeTagFilter);
          break;
        case "search-visible":
          view.searchVisible = resolve(action.value, view.searchVisible);
          break;
      }
      return {
        ...tab,
        view,
        isNew: action.type === "filter" ? false : tab.isNew,
      };
    }),
  };
}

const FILTER_LABELS: Record<string, string> = {
  all: "Recent",
  notes: "Notes",
  images: "Images",
  links: "Links",
  audio: "Audio",
  videos: "Videos",
  reminders: "Reminders",
  feeds: "Feeds",
  boards: "Boards",
};
export function tabTitle(
  tab: VaultTab,
  pageNames: Record<string, string> = {},
): string {
  if (tab.view.searchQuery.trim())
    return `Search: ${tab.view.searchQuery.trim()}`;
  return tab.view.activeFilter.startsWith("page:")
    ? (pageNames[tab.view.activeFilter.slice(5)] ?? "Page")
    : Object.hasOwn(FILTER_LABELS, tab.view.activeFilter)
      ? FILTER_LABELS[tab.view.activeFilter]
      : "Recent";
}
export function adjacentTab(
  tabs: VaultTab[],
  id: string,
  direction: number,
): string {
  const index = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === id),
  );
  return tabs[(index + direction + tabs.length) % tabs.length].id;
}

/** Only navigation is saved; attachments and unsaved drafts stay in memory. */
export function parseTabSession(raw: string | null): TabsState | null {
  if (!raw) return null;
  try {
    const state = JSON.parse(raw) as TabsState;
    if (
      !Array.isArray(state.tabs) ||
      !state.tabs.length ||
      state.tabs.length > 100
    )
      return null;
    const ids = new Set<string>();
    for (const tab of state.tabs) {
      if (
        !tab ||
        typeof tab.id !== "string" ||
        !tab.id ||
        ids.has(tab.id) ||
        typeof tab.isNew !== "boolean"
      )
        return null;
      ids.add(tab.id);
      const v = tab.view;
      if (
        !v ||
        typeof v.activeFilter !== "string" ||
        (!Object.hasOwn(FILTER_LABELS, v.activeFilter) &&
          !/^page:.+/.test(v.activeFilter)) ||
        typeof v.searchQuery !== "string" ||
        typeof v.searchVisible !== "boolean" ||
        (v.activeTagFilter !== null && typeof v.activeTagFilter !== "string")
      )
        return null;
    }
    return ids.has(state.activeId)
      ? state
      : { ...state, activeId: state.tabs[0].id };
  } catch {
    return null;
  }
}
