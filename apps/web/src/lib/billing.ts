"use client";

import { getActiveSession } from "@/lib/auth";
import {
  getSupabaseHeaders,
  readSupabaseError,
  supabaseConfig,
} from "@/lib/supabase";
import { safeExternalHref } from "@/lib/urls";

export interface SyncEntitlement {
  plan?: BillingPlanId | string | null;
  status: string;
  active_until?: string | null;
  provider_price_id?: string | null;
  provider_subscription_id?: string | null;
}

export interface SupporterEntitlement {
  status: string;
  active_until?: string | null;
  provider_price_id?: string | null;
  provider_subscription_id?: string | null;
}

export interface BillingEntitlements {
  sync: SyncEntitlement | null;
  supporter: SupporterEntitlement | null;
}

export type BillingPlanId = "sync_monthly" | "sync_yearly" | "supporter";

const ACTIVE_ENTITLEMENT_STATUSES = new Set(["active", "trialing"]);
const ENTITLEMENT_CACHE_TTL_MS = 60_000;
type Entitlement = SyncEntitlement | SupporterEntitlement | null;
interface EntitlementRequest {
  promise: Promise<Entitlement>;
  expiresAt: number;
}
const entitlementRequests = new Map<string, EntitlementRequest>();

export interface BillingEntitlementOptions {
  forceRefresh?: boolean;
}

export const VAULTY_BILLING_CHANGED_EVENT =
  "vaulty:billing-entitlements-changed";

export function notifyBillingEntitlementsChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(VAULTY_BILLING_CHANGED_EVENT));
}

function edgeFunctionUrl(name: string): string {
  return `${supabaseConfig.url}/functions/v1/${name}`;
}

export function isBillingEntitlementActive(
  entitlement?: { status?: string | null; active_until?: string | null } | null,
): boolean {
  if (!entitlement?.status) return false;
  if (!ACTIVE_ENTITLEMENT_STATUSES.has(entitlement.status)) return false;
  if (!entitlement.active_until) return true;

  const activeUntil = Date.parse(entitlement.active_until);
  return !Number.isNaN(activeUntil) && activeUntil > Date.now();
}

export function hasBillingSyncAccess(
  entitlements: BillingEntitlements,
): boolean {
  return (
    isBillingEntitlementActive(entitlements.sync) ||
    isBillingEntitlementActive(entitlements.supporter)
  );
}

async function invokeBillingFunction(
  name: string,
  payload: Record<string, unknown> = {},
): Promise<string> {
  if (!supabaseConfig.isConfigured) {
    throw new Error("Supabase is not configured.");
  }

  const session = await getActiveSession();
  if (!session) {
    throw new Error("Sign in before opening billing.");
  }

  const response = await fetch(edgeFunctionUrl(name), {
    method: "POST",
    headers: getSupabaseHeaders(session.accessToken),
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new Error(await readSupabaseError(response));
  }

  const body = (await response.json()) as { url?: string };
  if (!body.url) {
    throw new Error("Billing did not return a checkout URL.");
  }

  return body.url;
}

function openExternalUrl(url: string): void {
  const safeUrl = safeExternalHref(url);
  if (!safeUrl) {
    throw new Error("Billing returned an invalid URL.");
  }

  window.open(safeUrl, "_blank", "noopener,noreferrer");
}

const ENTITLEMENT_COLUMNS =
  "status,active_until,provider_price_id,provider_subscription_id";

async function getEntitlement<T extends Entitlement>(
  table: "sync_entitlements" | "supporter_entitlements",
  select: string,
  options: BillingEntitlementOptions = {},
): Promise<T | null> {
  if (!supabaseConfig.isConfigured) return null;
  const session = await getActiveSession();
  if (!session) return null;

  const key = `${session.user.id}:${table}`;
  const cached = entitlementRequests.get(key);
  // Concurrent callers share a request, including explicit refreshes. A failed
  // check is never cached, so an online retry can recover immediately.
  if (
    cached &&
    (cached.expiresAt === 0 ||
      (!options.forceRefresh && cached.expiresAt > Date.now()))
  ) {
    return cached.promise as Promise<T | null>;
  }

  const request: EntitlementRequest = {
    expiresAt: 0,
    promise: Promise.resolve(null),
  };
  request.promise = (async () => {
    const search = new URLSearchParams({
      select,
      user_id: `eq.${session.user.id}`,
      limit: "1",
    });
    const response = await fetch(
      `${supabaseConfig.url}/rest/v1/${table}?${search}`,
      {
        headers: getSupabaseHeaders(session.accessToken),
      },
    );
    if (!response.ok) throw new Error(await readSupabaseError(response));
    const rows = (await response.json()) as T[];
    request.expiresAt = Date.now() + ENTITLEMENT_CACHE_TTL_MS;
    return rows[0] ?? null;
  })().catch((error) => {
    if (entitlementRequests.get(key) === request) {
      entitlementRequests.delete(key);
    }
    throw error;
  });
  entitlementRequests.set(key, request);
  return request.promise as Promise<T | null>;
}

export function getSyncEntitlement(
  options?: BillingEntitlementOptions,
): Promise<SyncEntitlement | null> {
  return getEntitlement(
    "sync_entitlements",
    `plan,${ENTITLEMENT_COLUMNS}`,
    options,
  );
}

export function getSupporterEntitlement(
  options?: BillingEntitlementOptions,
): Promise<SupporterEntitlement | null> {
  return getEntitlement("supporter_entitlements", ENTITLEMENT_COLUMNS, options);
}

export async function getBillingEntitlements(
  options?: BillingEntitlementOptions,
): Promise<BillingEntitlements> {
  const [sync, supporter] = await Promise.all([
    getSyncEntitlement(options),
    getSupporterEntitlement(options),
  ]);

  return { sync, supporter };
}

export async function openCheckout(plan: BillingPlanId): Promise<void> {
  const url = await invokeBillingFunction("create-checkout-session", { plan });
  entitlementRequests.clear();
  openExternalUrl(url);
}

export async function openCustomerPortal(): Promise<void> {
  const url = await invokeBillingFunction("customer-portal");
  entitlementRequests.clear();
  openExternalUrl(url);
}
