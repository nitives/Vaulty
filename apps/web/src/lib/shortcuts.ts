"use client";

import { getActiveSession } from "@/lib/auth";
import {
  isBillingEntitlementActive,
  type BillingEntitlements,
} from "@/lib/billing";
import {
  getSupabaseHeaders,
  readSupabaseError,
  supabaseConfig,
} from "@/lib/supabase";

export interface ShortcutConnection {
  enabled: boolean;
  credential: { createdAt: string; lastUsedAt: string | null } | null;
  captureUrl: string;
  maxImageBytes: number;
  maxAudioBytes: number;
  maxTextBytes: number;
  token?: string;
}

export function hasShortcutSubscription(
  entitlements: BillingEntitlements,
): boolean {
  return (
    isBillingEntitlementActive(entitlements.sync) &&
    ["sync_monthly", "sync_yearly"].includes(entitlements.sync?.plan ?? "")
  );
}

export async function manageShortcut(
  action: "status" | "create" | "rotate" | "revoke",
  expectedUserId: string,
): Promise<ShortcutConnection> {
  const session = await getActiveSession();
  if (!session || session.user.id !== expectedUserId) {
    throw new Error("Your account changed. Reopen Sync settings to continue.");
  }
  if (!supabaseConfig.isConfigured)
    throw new Error("Shortcut setup is unavailable.");
  const response = await fetch(
    `${supabaseConfig.url}/functions/v1/shortcut-tokens`,
    {
      method: "POST",
      headers: getSupabaseHeaders(session.accessToken),
      body: JSON.stringify({ action }),
    },
  );
  if (!response.ok) {
    if (response.status === 404)
      throw new Error("Shortcut setup is unavailable. Please try again later.");
    throw new Error(await readSupabaseError(response));
  }
  const result = (await response.json()) as ShortcutConnection;
  if (
    typeof result.enabled !== "boolean" ||
    result.captureUrl !==
      `${supabaseConfig.url}/functions/v1/shortcut-capture` ||
    (result.token !== undefined && !/^vlt_sc_[a-f0-9]{64}$/.test(result.token))
  ) {
    throw new Error("Could not load Shortcut setup. Please try again.");
  }
  return result;
}
