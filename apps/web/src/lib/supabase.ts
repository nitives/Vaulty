import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { AuthSession } from "@/lib/auth";

export interface SupabaseConfig {
  url: string;
  publishableKey: string;
  isConfigured: boolean;
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
const supabasePublishableKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "";

export const supabaseConfig: SupabaseConfig = {
  url: supabaseUrl.replace(/\/+$/, ""),
  publishableKey: supabasePublishableKey,
  isConfigured: Boolean(supabaseUrl && supabasePublishableKey),
};

export const VAULT_ASSETS_BUCKET = "vault-assets";

// Keep a small cache for overlapping work during a token refresh. Each client's
// token stays immutable, so an older operation cannot switch to another account.
const authenticatedClients = new Map<string, SupabaseClient>();
const MAX_AUTHENTICATED_CLIENTS = 4;

export function createSupabaseBrowserClient(
  accessToken?: string,
): SupabaseClient {
  if (!supabaseConfig.isConfigured) {
    throw new Error("Supabase is not configured.");
  }

  return createClient(supabaseConfig.url, supabaseConfig.publishableKey, {
    // Vaulty's AuthProvider already owns sign-in and token refresh. Passing
    // its token directly avoids setSession's GET /auth/v1/user for every asset.
    accessToken: accessToken ? async () => accessToken : undefined,
    realtime: {
      // Dispose the socket immediately when live sync removes its last channel.
      disconnectOnEmptyChannelsAfterMs: 0,
    },
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });
}

export async function createAuthedSupabaseBrowserClient(
  session: Pick<AuthSession, "accessToken" | "refreshToken">,
): Promise<SupabaseClient> {
  if (!session.accessToken) {
    throw new Error("Sign in before accessing Supabase.");
  }

  const cached = authenticatedClients.get(session.accessToken);
  if (cached) return cached;

  const client = createSupabaseBrowserClient(session.accessToken);
  authenticatedClients.set(session.accessToken, client);
  if (authenticatedClients.size > MAX_AUTHENTICATED_CLIENTS) {
    const oldestToken = authenticatedClients.keys().next().value;
    if (oldestToken) authenticatedClients.delete(oldestToken);
  }

  return client;
}

export function getSupabaseHeaders(accessToken?: string): HeadersInit {
  const headers: HeadersInit = {
    apikey: supabaseConfig.publishableKey,
    "Content-Type": "application/json",
  };

  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  return headers;
}

export async function readSupabaseError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as {
      msg?: string;
      message?: string;
      error?: string;
      error_description?: string;
      hint?: string;
    };

    return (
      body.error_description ||
      body.message ||
      body.msg ||
      body.error ||
      body.hint ||
      `${response.status} ${response.statusText}`
    );
  } catch {
    return `${response.status} ${response.statusText}`;
  }
}
