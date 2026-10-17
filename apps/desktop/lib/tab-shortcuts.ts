export type TabShortcut = "next" | "previous" | "new" | "close";
interface TabKeyInput {
  type: string;
  key: string;
  control: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
}
/** Intercept Electron menu accelerators before they can close the window. */
export function getTabShortcut(input: TabKeyInput): TabShortcut | null {
  if (input.type !== "keyDown" || input.alt) return null;
  if (input.control && input.key === "Tab")
    return input.shift ? "previous" : "next";
  if ((input.control || input.meta) && !input.shift) {
    if (input.key.toLowerCase() === "t") return "new";
    if (input.key.toLowerCase() === "w") return "close";
  }
  return null;
}
