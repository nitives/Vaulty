"use client";

import { useRef, useEffect, useLayoutEffect, ReactNode } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import SFIcon from "@bradleyhodges/sfsymbols-react";
import { IconDefinition } from "@bradleyhodges/sfsymbols-types";
import dropdownMenuStyles from "@/styles/modules/Dropdown.module.css";

export interface DropdownMenuItem {
  label: string;
  icon?: IconDefinition;
  onClick: () => void;
  variant?: "default" | "danger";
}

interface DropdownMenuProps {
  trigger: ReactNode;
  hideTrigger?: boolean;
  items: DropdownMenuItem[];
  align?: "left" | "right";
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  position?: { x: number; y: number } | null;
}

export function DropdownMenu({
  trigger,
  hideTrigger = false,
  items,
  align = "right",
  isOpen,
  onOpenChange,
  position,
}: DropdownMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  // Close menu when clicking outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (
        menuRef.current &&
        !menuRef.current.contains(event.target as Node) &&
        (!triggerRef.current ||
          !triggerRef.current.contains(event.target as Node))
      ) {
        onOpenChange(false);
      }
    }

    if (isOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      return () =>
        document.removeEventListener("mousedown", handleClickOutside);
    }
  }, [isOpen, onOpenChange]);

  // Close on escape
  useEffect(() => {
    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onOpenChange(false);
      }
    }

    if (isOpen) {
      document.addEventListener("keydown", handleEscape);
      return () => document.removeEventListener("keydown", handleEscape);
    }
  }, [isOpen, onOpenChange]);

  // Measure the actual menu so it stays inside the viewport at its edges.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!isOpen || !position || !menu) return;
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(0, Math.min(position.x, window.innerWidth - width))}px`;
    menu.style.top = `${Math.max(0, Math.min(position.y, window.innerHeight - height))}px`;
  }, [isOpen, position]);

  useEffect(() => {
    if (!isOpen) return;
    const dismiss = () => onOpenChange(false);
    const handleScroll = (event: Event) => {
      if (
        event.target instanceof Node &&
        menuRef.current?.contains(event.target)
      )
        return;
      dismiss();
    };
    window.addEventListener("resize", dismiss);
    document.addEventListener("scroll", handleScroll, true);
    return () => {
      window.removeEventListener("resize", dismiss);
      document.removeEventListener("scroll", handleScroll, true);
    };
  }, [isOpen, onOpenChange]);

  const menu = isOpen ? (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Item options"
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      className={clsx(
        dropdownMenuStyles.menu,
        !position && (align === "right" ? "right-0" : "left-0"),
      )}
      style={
        position
          ? {
              position: "fixed",
              left: position.x,
              top: position.y,
              maxWidth: "100vw",
              maxHeight: "100vh",
              overflowY: "auto",
            }
          : undefined
      }
    >
      {items.map((item, index) => (
        <button
          key={index}
          role="menuitem"
          onClick={() => {
            item.onClick();
            onOpenChange(false);
          }}
          className={clsx(
            dropdownMenuStyles.menuItem,
            item.variant === "danger" &&
              "!text-red-600 hover:!bg-red-100 dark:!text-red-400 dark:hover:!bg-red-400/10",
          )}
        >
          {item.icon && <SFIcon icon={item.icon} size={14} />}
          {item.label}
        </button>
      ))}
    </div>
  ) : null;

  return (
    <div className="relative">
      {!hideTrigger && (
        <button
          id="item-dropdown-menu-trigger"
          ref={triggerRef}
          onClick={() => onOpenChange(!isOpen)}
          className="rounded-[10px] size-7 flex items-center justify-center cursor-pointer text-black/50 transition-colors hover:bg-black/5 hover:text-black dark:hover:bg-white/5 dark:text-white/50 dark:hover:text-white"
          aria-label="More options"
          aria-expanded={isOpen}
          aria-haspopup="true"
        >
          {trigger}
        </button>
      )}

      {menu && (position ? createPortal(menu, document.body) : menu)}
    </div>
  );
}
