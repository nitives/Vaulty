"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth";
import {
  getBillingEntitlements,
  hasBillingSyncAccess,
  VAULTY_BILLING_CHANGED_EVENT,
} from "@/lib/billing";
import {
  initializeLiveVaultSync,
  pullRemoteVaultNow,
  syncVaultNow,
} from "@/lib/storage";
import { supabaseConfig } from "@/lib/supabase";
import { subscribeToVaultRecordChanges } from "@/lib/sync";
import {
  isSyncAccountCompatible,
  VAULTY_SYNC_ACCOUNT_CHANGED_EVENT,
} from "@/lib/syncAccount";

const LIVE_SYNC_DEBOUNCE_MS = 350;
const FULL_RECONCILE_INTERVAL_MS = 5 * 60 * 1000;
const REALTIME_RETRY_INITIAL_MS = 5_000;
const REALTIME_RETRY_MAX_MS = 60_000;
type LiveSyncMode = "pull" | "full" | "initialize";

function prioritizeSyncMode(
  current: LiveSyncMode | null,
  next: LiveSyncMode,
): LiveSyncMode {
  if (current === "initialize" || next === "initialize") return "initialize";
  if (current === "full" || next === "full") return "full";
  return "pull";
}

export function LiveSyncProvider({ children }: { children: React.ReactNode }) {
  const { session } = useAuth();
  const runningSyncRef = useRef<Promise<void> | null>(null);
  const [, setAccountRevision] = useState(0);
  const [billingRevision, setBillingRevision] = useState(0);
  const userId = session?.user.id;
  const accessToken = session?.accessToken;
  // Binding an unbound vault to its existing user does not change compatibility
  // and should not restart the initialization that performs that binding.
  const accountCompatible = userId ? isSyncAccountCompatible(userId) : false;

  useEffect(() => {
    const handleAccountChange = () => {
      setAccountRevision((current) => current + 1);
    };
    window.addEventListener(
      VAULTY_SYNC_ACCOUNT_CHANGED_EVENT,
      handleAccountChange,
    );
    return () => {
      window.removeEventListener(
        VAULTY_SYNC_ACCOUNT_CHANGED_EVENT,
        handleAccountChange,
      );
    };
  }, []);

  useEffect(() => {
    const handleBillingChange = () => {
      setBillingRevision((current) => current + 1);
    };
    window.addEventListener(VAULTY_BILLING_CHANGED_EVENT, handleBillingChange);
    return () => {
      window.removeEventListener(
        VAULTY_BILLING_CHANGED_EVENT,
        handleBillingChange,
      );
    };
  }, []);

  useEffect(() => {
    if (
      !userId ||
      !accessToken ||
      !supabaseConfig.isConfigured ||
      !accountCompatible
    ) {
      return;
    }

    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    let reconcileInterval: number | undefined;
    let syncTimer: ReturnType<typeof setTimeout> | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = REALTIME_RETRY_INITIAL_MS;
    let realtimeNeedsRetry = false;
    let connecting = false;
    let pendingMode: LiveSyncMode | null = null;
    let draining = false;
    let starting = false;
    let started = false;
    const subscriptionController = new AbortController();

    const runSync = async (mode: LiveSyncMode) => {
      if (disposed || !navigator.onLine) return;
      pendingMode = prioritizeSyncMode(pendingMode, mode);
      if (draining) return;
      draining = true;
      try {
        while (pendingMode && !disposed && navigator.onLine) {
          // A token/account effect can replace this one while a sync is still
          // completing. Wait for that operation instead of overlapping it.
          while (runningSyncRef.current) {
            await runningSyncRef.current;
          }
          if (disposed || !navigator.onLine) return;

          const nextMode = pendingMode;
          pendingMode = null;
          const operation = (async () => {
            try {
              const result =
                nextMode === "pull"
                  ? await pullRemoteVaultNow()
                  : nextMode === "initialize"
                    ? await initializeLiveVaultSync()
                    : await syncVaultNow();
              if (!result.success) {
                throw new Error(result.error ?? "Vaulty sync failed.");
              }
            } catch (err) {
              console.error("Vaulty live sync failed:", err);
            }
          })();
          runningSyncRef.current = operation;
          await operation;
          if (runningSyncRef.current === operation) {
            runningSyncRef.current = null;
          }
        }
      } finally {
        draining = false;
      }
    };

    const schedulePull = () => {
      if (disposed) return;
      if (syncTimer) {
        clearTimeout(syncTimer);
      }
      syncTimer = setTimeout(() => {
        syncTimer = undefined;
        void runSync("pull");
      }, LIVE_SYNC_DEBOUNCE_MS);
    };

    const scheduleRealtimeRetry = () => {
      realtimeNeedsRetry = true;
      if (disposed || retryTimer !== undefined) return;
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        void retryRealtime();
      }, retryDelay);
      retryDelay = Math.min(retryDelay * 2, REALTIME_RETRY_MAX_MS);
    };

    const connectRealtime = async () => {
      if (disposed || connecting || !navigator.onLine) return;
      connecting = true;
      realtimeNeedsRetry = false;
      try {
        unsubscribe?.();
        unsubscribe = undefined;
        const cleanup = await subscribeToVaultRecordChanges(
          schedulePull,
          subscriptionController.signal,
          scheduleRealtimeRetry,
        );
        if (disposed) {
          cleanup();
          return;
        }
        unsubscribe = cleanup;
        retryDelay = REALTIME_RETRY_INITIAL_MS;
      } catch (err) {
        if (!disposed) {
          console.warn("Vaulty realtime is unavailable; periodic sync will continue:", err);
          scheduleRealtimeRetry();
        }
      } finally {
        connecting = false;
      }
    };

    const retryRealtime = async () => {
      if (disposed || !navigator.onLine) return;
      try {
        const entitlements = await getBillingEntitlements();
        if (!disposed && hasBillingSyncAccess(entitlements)) {
          await connectRealtime();
        }
      } catch {
        scheduleRealtimeRetry();
      }
    };

    const startLiveSync = async () => {
      if (disposed || starting || !navigator.onLine) return;
      starting = true;
      try {
        const entitlements = await getBillingEntitlements();
        if (disposed || !hasBillingSyncAccess(entitlements)) {
          return;
        }

        await connectRealtime();

        if (disposed) {
          unsubscribe?.();
          return;
        }

        started = true;
        await runSync("initialize");
        if (disposed) return;
        reconcileInterval = window.setInterval(() => {
          void runSync("full");
        }, FULL_RECONCILE_INTERVAL_MS);
      } catch (err) {
        console.error("Vaulty live sync failed:", err);
      } finally {
        starting = false;
      }
    };

    const handleOnline = () => {
      if (started) {
        void runSync("full");
      } else {
        void startLiveSync();
      }
      if (realtimeNeedsRetry) {
        if (retryTimer !== undefined) clearTimeout(retryTimer);
        retryTimer = undefined;
        void retryRealtime();
      }
    };
    window.addEventListener("online", handleOnline);
    void startLiveSync();

    return () => {
      disposed = true;
      subscriptionController.abort();
      if (syncTimer) {
        clearTimeout(syncTimer);
      }
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      if (reconcileInterval) {
        window.clearInterval(reconcileInterval);
      }
      window.removeEventListener("online", handleOnline);
      unsubscribe?.();
    };
  }, [accountCompatible, billingRevision, userId, accessToken]);

  return <>{children}</>;
}
