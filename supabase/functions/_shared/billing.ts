export function readAppUrl(): string | null {
  const rawValue = Deno.env.get("APP_URL")?.trim();
  if (!rawValue) return null;
  try {
    const url = new URL(rawValue);
    if (
      !["http:", "https:"].includes(url.protocol) || url.username ||
      url.password
    ) return null;
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export const BILLING_PLANS = [
  "sync_monthly",
  "sync_yearly",
  "supporter",
] as const;
export type BillingPlanId = typeof BILLING_PLANS[number];

export function parseBillingPlan(body: unknown): BillingPlanId | null {
  if (!body || typeof body !== "object" || !("plan" in body)) return null;
  return BILLING_PLANS.find((plan) => plan === body.plan) ?? null;
}
