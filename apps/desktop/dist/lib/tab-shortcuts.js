"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getTabShortcut = getTabShortcut;
/** Intercept Electron menu accelerators before they can close the window. */
function getTabShortcut(input) {
    if (input.type !== "keyDown" || input.alt)
        return null;
    if (input.control && input.key === "Tab")
        return input.shift ? "previous" : "next";
    if ((input.control || input.meta) && !input.shift) {
        if (input.key.toLowerCase() === "t")
            return "new";
        if (input.key.toLowerCase() === "w")
            return "close";
    }
    return null;
}
