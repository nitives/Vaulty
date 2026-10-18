"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getElectronAPI } from "@/lib/electron";

import type { UpdateStatusPayload } from "../../../desktop/lib/update-types";
export type { UpdateStatusPayload } from "../../../desktop/lib/update-types";

export function useUpdates() {
  const [status, setStatus] = useState<UpdateStatusPayload>({ state: "idle" });
  const [actionBusy, setActionBusy] = useState(false);
  const pending = useRef(false);

  useEffect(() => {
    const api = getElectronAPI();
    if (!api) return;
    let disposed = false;
    let liveReceived = false;
    // Subscribe first so a slow initial snapshot cannot hide a freshly downloaded update.
    const unsubscribe = api.onUpdateStatus((next: UpdateStatusPayload) => {
      liveReceived = true;
      if (!disposed) setStatus(next);
    });
    void api
      .getUpdateStatus()
      .then((next: UpdateStatusPayload) => {
        if (!disposed && !liveReceived) setStatus(next);
      })
      .catch(() => {});
    const online = () => {
      void api.checkForUpdates().catch(() => {});
    };
    window.addEventListener("online", online);
    return () => {
      disposed = true;
      unsubscribe();
      window.removeEventListener("online", online);
    };
  }, []);

  const run = useCallback(async (install: boolean) => {
    const api = getElectronAPI();
    if (!api || pending.current) return;
    pending.current = true;
    setActionBusy(true);
    try {
      const result = await (install
        ? api.installUpdate()
        : api.checkForUpdates());
      if (!result.ok && result.reason !== "busy") {
        const reason = result.reason;
        setStatus((previous) =>
          previous.state === "error" && reason === "error"
            ? previous
            : {
                ...previous,
                state:
                  reason === "disabled-in-dev" ? "disabled-in-dev" : "error",
                message:
                  reason === "not-ready"
                    ? "The update is still being prepared. Please try again shortly."
                    : reason === "disabled-in-dev"
                      ? "Automatic updates are available in installed builds."
                      : "Could not finish updating. Please try again.",
              },
        );
      }
    } catch {
      setStatus((previous) => ({
        ...previous,
        state: "error",
        message: "Could not reach the updater. Please try again.",
      }));
    } finally {
      pending.current = false;
      setActionBusy(false);
    }
  }, []);

  return {
    status,
    actionBusy,
    check: () => run(false),
    install: () => run(true),
  };
}
