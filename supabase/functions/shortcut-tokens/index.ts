import { createClient } from "https://esm.sh/@supabase/supabase-js@2.108.2";
import {
  getSupabasePublishableKey,
  getSupabaseSecretKey,
} from "../_shared/supabase-env.ts";
import {
  bearerToken,
  createShortcutToken,
  hasShortcutSubscription,
  MAX_AUDIO_BYTES,
  MAX_IMAGE_BYTES,
  MAX_TEXT_BYTES,
  preflight,
  readLimitedBody,
  ShortcutError,
  shortcutFailure,
  shortcutResponse,
  tokenDigest,
} from "../_shared/shortcut.ts";

Deno.serve(async (req) => {
  const early = preflight(req);
  if (early) return early;
  try {
    const jwt = bearerToken(req);
    if (!jwt) throw new ShortcutError("Sign in to Vaulty first.", 401);
    const baseUrl = Deno.env.get("SUPABASE_URL");
    const publicKey = getSupabasePublishableKey();
    const secretKey = getSupabaseSecretKey();
    if (!baseUrl || !publicKey || !secretKey)
      throw new ShortcutError("Shortcut uploads are not configured.", 503);
    const userClient = createClient(baseUrl, publicKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: auth, error: authError } = await userClient.auth.getUser(jwt);
    if (authError || !auth.user)
      throw new ShortcutError("Your session expired. Sign in again.", 401);
    const userId = auth.user.id;
    const admin = createClient(baseUrl, secretKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const bytes = await readLimitedBody(req, 4096);
    let action: string;
    try {
      action = JSON.parse(new TextDecoder().decode(bytes)).action;
    } catch {
      throw new ShortcutError("Invalid shortcut action.");
    }
    if (!["status", "create", "rotate", "revoke"].includes(action))
      throw new ShortcutError("Invalid shortcut action.");
    const { data: entitlement, error: entitlementError } = await admin
      .from("sync_entitlements")
      .select("plan,status,active_until")
      .eq("user_id", userId)
      .maybeSingle();
    if (entitlementError)
      throw new ShortcutError(
        "Could not check your Sync subscription. Try again.",
        503,
      );
    const enabled = hasShortcutSubscription(entitlement);
    const common = {
      enabled,
      captureUrl: `${baseUrl.replace(/\/$/, "")}/functions/v1/shortcut-capture`,
      maxImageBytes: MAX_IMAGE_BYTES,
      maxAudioBytes: MAX_AUDIO_BYTES,
      maxTextBytes: MAX_TEXT_BYTES,
    };
    if (action === "revoke") {
      const { error } = await admin
        .from("shortcut_upload_tokens")
        .update({ revoked_at: new Date().toISOString() })
        .eq("user_id", userId);
      if (error)
        throw new ShortcutError(
          "Could not revoke the Shortcut. Try again.",
          503,
        );
      return shortcutResponse({ ...common, credential: null });
    }
    const { data: credential, error: credentialError } = await admin
      .from("shortcut_upload_tokens")
      .select("created_at,last_used_at,revoked_at")
      .eq("user_id", userId)
      .maybeSingle();
    if (credentialError)
      throw new ShortcutError("Could not load your Shortcut. Try again.", 503);
    if (action === "status") {
      return shortcutResponse({
        ...common,
        credential:
          credential && !credential.revoked_at
            ? {
                createdAt: credential.created_at,
                lastUsedAt: credential.last_used_at,
              }
            : null,
      });
    }
    if (!enabled)
      throw new ShortcutError(
        "An active monthly or yearly Vaulty Sync subscription is required.",
        403,
      );
    if (action === "create" && credential && !credential.revoked_at) {
      throw new ShortcutError(
        "A Shortcut is already connected. Replace its key to create a new one.",
        409,
      );
    }
    const token = createShortcutToken();
    const createdAt = new Date().toISOString();
    const { error } = await admin.from("shortcut_upload_tokens").upsert(
      {
        user_id: userId,
        token_digest: await tokenDigest(token),
        created_at: createdAt,
        last_used_at: null,
        revoked_at: null,
      },
      { onConflict: "user_id" },
    );
    if (error)
      throw new ShortcutError(
        "Could not connect the Shortcut. Try again.",
        503,
      );
    return shortcutResponse(
      { ...common, token, credential: { createdAt, lastUsedAt: null } },
      201,
    );
  } catch (error) {
    return shortcutFailure(error);
  }
});
