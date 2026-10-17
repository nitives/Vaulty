"use client";

import { useUpdates } from "@/hooks/useUpdates";

export function UpdateButton({ isMac = false }: { isMac?: boolean } = {}) {
  const { status, actionBusy, install, check } = useUpdates();
  const installing = status.state === "installing";
  const manual = status.manualInstall && status.state === "update-available";
  const failed = status.state === "error" && !!status.availableVersion;
  if (status.state !== "downloaded" && !installing && !failed && !manual)
    return null;

  return (
    <button
      type="button"
      style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
      onClick={() => {
        void (failed ? check() : install());
      }}
      disabled={installing || actionBusy}
      title={
        failed
          ? status.message
          : manual
            ? "Download the latest installer to update Vaulty"
            : `Restart to install Vaulty ${status.availableVersion ?? ""}`
      }
      className={`mx-1.5 rounded-[10px] bg-[var(--accent-600)] px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-700)] disabled:cursor-wait disabled:opacity-60
        ${isMac ? " rounded-br-[4px]" : ""}`}
    >
      {installing
        ? "Restarting…"
        : actionBusy
          ? "Please wait…"
          : failed
            ? "Retry update"
            : "Update Available"}
    </button>
  );
}
