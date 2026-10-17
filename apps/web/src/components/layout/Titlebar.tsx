"use client";
import { useState, useEffect, useCallback, useSyncExternalStore } from "react";
import clsx from "clsx";
import SFIcon from "@bradleyhodges/sfsymbols-react";
import {
  sfEllipsis,
  sfMinus,
  sfSquare,
  sfSquareOnSquare,
  sfXmark,
  sfMagnifyingglass,
} from "@bradleyhodges/sfsymbols";
import { useSettings } from "@/lib/settings";
import { getElectronAPI } from "@/lib/electron";
import { SidebarIcon } from "../sidebar/SidebarIcon";
import { Spinner } from "../ui/Spinner";
import { UpdateButton } from "./UpdateButton";
import { TitlebarTabs, type TitlebarTabsProps } from "./TitlebarTabs";

// Subscribe to nothing - we just use this to detect if we're in the browser
function subscribe() {
  return () => {};
}

function getIsElectronSnapshot() {
  return !!getElectronAPI();
}

function getIsElectronServerSnapshot() {
  return false;
}

function getIsMacSnapshot() {
  const api = getElectronAPI();
  return api?.getPlatform?.() === "darwin";
}

function getIsMacServerSnapshot() {
  return false;
}

function getIsLiquidGlassSnapshot() {
  const api = getElectronAPI();
  if (api?.getPlatform?.() !== "darwin") return false;
  const version = api.getSystemVersion?.();
  return typeof version === "string" && Number(version.split(".")[0]) >= 26;
}

function getIsLiquidGlassServerSnapshot() {
  return false;
}

// Shared styles for window control buttons
const windowControlBase =
  "flex h-full w-12 items-center justify-center transition-colors text-neutral-900/75 dark:text-neutral-100";
const windowControlHover = "hover:bg-black/10 dark:hover:bg-white/10";
const windowControlCloseHover = "hover:bg-[#c42b1c] hover:text-white";

interface TitlebarProps {
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onOpenSettings?: () => void;
  onToggleSearch?: () => void;
  isProcessing?: boolean;
  tabControls?: TitlebarTabsProps;
}

export function Titlebar({
  sidebarCollapsed,
  onToggleSidebar,
  onOpenSettings,
  onToggleSearch,
  isProcessing,
  tabControls,
}: TitlebarProps) {
  const { settings } = useSettings();
  const isElectron = useSyncExternalStore(
    subscribe,
    getIsElectronSnapshot,
    getIsElectronServerSnapshot,
  );
  const isMac = useSyncExternalStore(
    subscribe,
    getIsMacSnapshot,
    getIsMacServerSnapshot,
  );
  const [isMaximized, setIsMaximized] = useState(false);

  // Keep the HTML class in sync with settings changes
  // The blocking script sets the initial class, this keeps it updated
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.classList.toggle(
      "titlebar-transparent",
      Boolean(settings.transparency && settings.titlebarTransparent),
    );
  }, [settings.titlebarTransparent, settings.transparency]);

  const updateMaximizedState = useCallback(async () => {
    const api = getElectronAPI();
    if (api) {
      const maximized = await api.isMaximized();
      setIsMaximized(maximized);
    }
  }, []);

  useEffect(() => {
    if (!isElectron) return;

    // Check initial state - schedule after effect to avoid cascading render warning
    const checkInitialState = () => {
      updateMaximizedState();
    };
    queueMicrotask(checkInitialState);

    // Listen for window resize to update maximize state
    const handleResize = () => {
      updateMaximizedState();
    };

    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [isElectron, updateMaximizedState]);

  const isLiquidGlass = useSyncExternalStore(
    subscribe,
    getIsLiquidGlassSnapshot,
    getIsLiquidGlassServerSnapshot,
  );
  const macOSTrafficLightsWidth = isLiquidGlass
    ? {
        size: 66,
      }
    : {
        size: 58,
      };

  return (
    <header
      className={clsx(
        "titlebar",
        "flex select-none items-center justify-between",
        isMac ? "h-[36px]" : "h-9",
      )}
      style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
    >
      {/* App Title */}
      <div
        className={clsx(
          "flex h-full min-w-0 flex-1 items-center gap-2",
          // macOS traffic lights margin
          isMac ? "" : "-ml-1.5",
        )}
        style={
          {
            WebkitAppRegion: "drag",
            // macOS traffic lights margin
            marginLeft: isMac
              ? `calc(${macOSTrafficLightsWidth.size}px + 16px)`
              : "10px",
          } as React.CSSProperties
        }
      >
        {/* Settings Button */}
        <TitlebarButton
          onClick={onOpenSettings}
          icon={<SFIcon icon={sfEllipsis} size={16} />}
          ariaLabel="Open settings"
        />
        {/* Sidebar Toggle */}
        <TitlebarButton
          onClick={onToggleSidebar}
          icon={<SidebarIcon size={16} collapsed={sidebarCollapsed} />}
          aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
        />
        {/* Search Toggle Button */}
        <TitlebarButton
          onClick={onToggleSearch}
          icon={<SFIcon icon={sfMagnifyingglass} size={16} />}
          aria-label="Toggle search"
        />

        <TitlebarDivider />
        {tabControls && <TitlebarTabs {...tabControls} />}

        {isProcessing && (
          <div className="flex h-6 w-9 rounded-[5px] text-white items-center justify-center">
            <Spinner size="md" />
          </div>
        )}
      </div>

      {/* Window Controls (Windows/Linux only — macOS uses native traffic lights) */}
      <div className="flex h-full shrink-0 items-center">
        <UpdateButton isMac={isMac} />
        {!isMac && <TitlebarWindowControls isMaximized={isMaximized} />}
      </div>
    </header>
  );
}

const TitlebarButton = ({
  onClick,
  icon,
  ariaLabel,
  ...props
}: {
  onClick?: () => void;
  icon: React.ReactNode;
  ariaLabel?: string;
}) => {
  return (
    <button
      onClick={onClick}
      tabIndex={-1}
      style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
      className={clsx(
        "cursor-pointer",
        "flex h-5.5 w-6.5 shrink-0 rounded-[6px] items-center justify-center",
        "transition-colors dark:mix-blend-plus-lighter",
        "text-neutral-900/75 dark:text-neutral-100",
        "hover:bg-black/10 dark:hover:bg-white/5",
      )}
      aria-label={ariaLabel}
      {...props}
    >
      {icon}
    </button>
  );
};

const TitlebarDivider = () => {
  return (
    <div
      style={{
        height: `calc(100% - 18px)`,
        width: "var(--hairline)",
        flexShrink: 0,
      }}
      className={clsx(
        "mx-1.5",
        "bg-[var(--edge-border-color-light)] dark:bg-[var(--edge-border-color-dark)]",
      )}
    />
  );
};

const TitlebarWindowControls = ({ isMaximized }: { isMaximized: boolean }) => {
  const handleMinimize = () => {
    getElectronAPI()?.minimizeWindow();
  };

  const handleMaximize = async () => {
    await getElectronAPI()?.maximizeWindow();
  };

  const handleClose = () => {
    getElectronAPI()?.closeWindow();
  };

  return (
    <div
      className="flex h-full"
      style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
    >
      {/* Minimize */}
      <button
        onClick={handleMinimize}
        tabIndex={-1}
        className={`${windowControlBase} ${windowControlHover}`}
        aria-label="Minimize"
      >
        <SFIcon icon={sfMinus} size={14} weight={0.5} />
      </button>

      {/* Maximize/Restore */}
      <button
        onClick={handleMaximize}
        tabIndex={-1}
        className={`${windowControlBase} ${windowControlHover}`}
        aria-label={isMaximized ? "Restore" : "Maximize"}
      >
        {isMaximized ? (
          // Restore icon (two overlapping squares)
          <SFIcon icon={sfSquareOnSquare} size={12} weight={0.5} />
        ) : (
          // Maximize icon (single square)
          <SFIcon icon={sfSquare} size={12} weight={0.5} />
        )}
      </button>

      {/* Close */}
      <button
        onClick={handleClose}
        tabIndex={-1}
        className={`${windowControlBase} ${windowControlCloseHover}`}
        aria-label="Close"
      >
        <SFIcon icon={sfXmark} size={12} weight={0.25} />
      </button>
    </div>
  );
};
