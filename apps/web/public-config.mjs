import defaults from "./public-config.json" with { type: "json" };

// These values are public client credentials, never server/service-role keys.
export function resolvePublicConfig(env = {}) {
  const url = (env.NEXT_PUBLIC_SUPABASE_URL ?? defaults.url).trim();
  const key = (env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? defaults.publishableKey).trim();
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error("Invalid NEXT_PUBLIC_SUPABASE_URL."); }
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL must be an HTTP(S) origin.");
  }
  if (!key.startsWith('sb_publishable_') || key.length <= 'sb_publishable_'.length) {
    throw new Error("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY must be a publishable key; never bundle a secret key.");
  }
  return {
    NEXT_PUBLIC_SUPABASE_URL: parsed.origin,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key,
  };
}
