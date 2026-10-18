"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { type BillingEntitlements } from "@/lib/billing";
import {
  hasShortcutSubscription,
  manageShortcut,
  type ShortcutConnection,
} from "@/lib/shortcuts";
import { Button } from "../ui/Button";

interface Props {
  userId: string;
  entitlements: BillingEntitlements;
  billingLoading: boolean;
  accountConflict: boolean;
}

export function IPhoneShortcutSettings({
  userId,
  entitlements,
  billingLoading,
  accountConflict,
}: Props) {
  const subscribed = hasShortcutSubscription(entitlements);
  const [connection, setConnection] = useState<ShortcutConnection | null>(null);
  const [secret, setSecret] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const revision = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++revision.current;
    setLoading(true);
    setMessage("");
    try {
      const result = await manageShortcut("status", userId);
      if (revision.current === request) setConnection(result);
    } catch (error) {
      if (revision.current === request)
        setMessage(
          error instanceof Error
            ? error.message
            : "Could not load Shortcut setup.",
        );
    } finally {
      if (revision.current === request) setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    if (!billingLoading) void refresh();
    return () => {
      revision.current += 1;
    };
  }, [billingLoading, subscribed, refresh]);

  const updateConnection = async (action: "create" | "rotate" | "revoke") => {
    const request = ++revision.current;
    setBusy(true);
    setMessage("");
    // Never keep an old key visible while replacing or revoking it.
    setSecret("");
    try {
      const result = await manageShortcut(action, userId);
      if (revision.current !== request) return;
      setConnection(result);
      setSecret(result.token ?? "");
      setMessage(
        action === "revoke"
          ? "Shortcut disconnected. Its key can no longer upload."
          : "Key created. Copy it into the Shortcut on your iPhone.",
      );
    } catch (error) {
      if (revision.current === request)
        setMessage(
          error instanceof Error
            ? error.message
            : "Could not update the Shortcut.",
        );
    } finally {
      if (revision.current === request) setBusy(false);
    }
  };

  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setMessage(`${label} copied.`);
    } catch {
      setMessage(
        `Could not copy. Select and copy the ${label.toLowerCase()} below.`,
      );
    }
  };

  const enabled =
    subscribed && connection?.enabled && !accountConflict && !billingLoading;
  const buttonClass =
    "px-3 py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-50";
  const fieldClass =
    "min-w-0 flex-1 rounded-lg border border-neutral-300 bg-transparent px-3 py-2 text-xs dark:border-white/15";

  return (
    <section className="space-y-3" aria-label="iPhone Shortcut">
      <h3 className="px-1 text-xs font-semibold text-neutral-500 dark:text-neutral-400">
        iPhone Shortcut
      </h3>
      <div className="space-y-4 rounded-xl bg-neutral-100/90 px-4 py-4 dark:bg-white/[0.04]">
        <div className="space-y-1">
          <p className="text-sm font-medium">Save to Vaulty</p>
          <p className="text-xs leading-5 text-neutral-500 dark:text-neutral-400">
            Share photos, MP3 files, links, and text from your iPhone. They
            arrive in Recent automatically while Vaulty is open and signed in on
            your computer.
          </p>
        </div>

        {!subscribed && !billingLoading && (
          <p className="text-xs text-amber-700 dark:text-amber-300">
            Requires an active monthly or yearly Vaulty Sync subscription.
          </p>
        )}
        {accountConflict && (
          <p className="text-xs text-amber-700 dark:text-amber-300">
            Link this vault to your current account above before connecting your
            iPhone.
          </p>
        )}

        {loading || billingLoading ? (
          <p className="text-xs text-neutral-500">Checking Shortcut setup...</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button
              className={buttonClass}
              variant="primary"
              disabled={!enabled || busy}
              onClick={() =>
                void updateConnection(
                  connection?.credential ? "rotate" : "create",
                )
              }
            >
              {busy
                ? "Working..."
                : connection?.credential
                  ? "Replace shortcut key"
                  : "Create shortcut key"}
            </Button>
            {connection?.credential && (
              <Button
                className={buttonClass}
                disabled={busy}
                onClick={() => void updateConnection("revoke")}
              >
                Disconnect shortcut
              </Button>
            )}
            <Button
              className={buttonClass}
              disabled={busy}
              onClick={() => void refresh()}
            >
              Refresh
            </Button>
          </div>
        )}

        {connection?.credential && !secret && (
          <p className="text-xs leading-5 text-neutral-500 dark:text-neutral-400">
            A shortcut key is connected. Replacing it disconnects any shortcuts
            using the previous key.
            {connection.credential.lastUsedAt &&
              ` Last upload: ${new Date(connection.credential.lastUsedAt).toLocaleString()}.`}
          </p>
        )}

        {secret && enabled && (
          <div className="space-y-3">
            <label className="block space-y-1 text-xs">
              <span>Shortcut key · shown only this time</span>
              <div className="flex gap-2">
                <input
                  className={fieldClass}
                  aria-label="Shortcut key"
                  readOnly
                  value={secret}
                  spellCheck={false}
                  onFocus={(event) => event.target.select()}
                />
                <Button
                  className={buttonClass}
                  onClick={() => void copy(secret, "Shortcut key")}
                >
                  Copy key
                </Button>
              </div>
            </label>
            <p className="text-xs leading-5 text-neutral-500 dark:text-neutral-400">
              Keep this key private. It can add photos and links to your
              account; disconnect it here at any time.
            </p>
          </div>
        )}

        {enabled && connection && (
          <div className="space-y-3 border-t border-neutral-200 pt-4 dark:border-white/10">
            <label className="block space-y-1 text-xs">
              <span>Upload address</span>
              <div className="flex gap-2">
                <input
                  className={fieldClass}
                  aria-label="Shortcut upload address"
                  readOnly
                  value={connection.captureUrl}
                  onFocus={(event) => event.target.select()}
                />
                <Button
                  className={buttonClass}
                  onClick={() =>
                    void copy(connection.captureUrl, "Upload address")
                  }
                >
                  Copy address
                </Button>
              </div>
            </label>
            <ol className="list-decimal space-y-1 pl-4 text-xs leading-5 text-neutral-600 dark:text-neutral-400">
              <li>Create a key above, then download the Shortcut.</li>
              <li>
                Send the file to your iPhone with AirDrop or iCloud Drive and
                open it in Shortcuts.
              </li>
              <li>
                Enter the upload address and shortcut key when prompted, then
                add it.
              </li>
              <li>
                Share a photo, MP3 file, link, or text from Photos, Files,
                Safari, or another app, then choose Save to Vaulty. Content is
                detected automatically.
              </li>
            </ol>
            <a
              href="/shortcuts/Save-to-Vaulty.shortcut"
              download="Save to Vaulty.shortcut"
              className="inline-flex rounded-lg bg-neutral-900 px-3 py-2 text-xs font-medium text-white dark:bg-white dark:text-neutral-950"
            >
              Download Save to Vaulty
            </a>
            <p className="text-xs text-neutral-500">
              Photos are converted to JPEG. Photos support up to 10 MB, MP3
              files up to 50 MB, and text up to 64 KB; your computer can catch
              up later when it is offline.
            </p>
          </div>
        )}
        <p
          role="status"
          aria-live="polite"
          className="text-xs leading-5 text-neutral-500 dark:text-neutral-400"
        >
          {message}
        </p>
      </div>
    </section>
  );
}
