import { createClient } from "https://esm.sh/@supabase/supabase-js@2.108.2";
import { getSupabaseSecretKey } from "../_shared/supabase-env.ts";
import {
  bearerToken,
  captureFileName,
  hasShortcutSubscription,
  parseCapture,
  preflight,
  SHORTCUT_TOKEN_PATTERN,
  ShortcutError,
  shortcutFailure,
  shortcutResponse,
  tokenDigest,
  validateCaptureFile,
} from "../_shared/shortcut.ts";

Deno.serve(async (req) => {
  const early = preflight(req);
  if (early) return early;
  try {
    const token = bearerToken(req);
    if (!token || !SHORTCUT_TOKEN_PATTERN.test(token)) {
      throw new ShortcutError(
        "The Shortcut key is missing or invalid. Reconnect it in Vaulty.",
        401,
      );
    }
    const baseUrl = Deno.env.get("SUPABASE_URL");
    const secretKey = getSupabaseSecretKey();
    if (!baseUrl || !secretKey) {
      throw new ShortcutError("Shortcut uploads are not configured.", 503);
    }
    const admin = createClient(baseUrl, secretKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const digest = await tokenDigest(token);
    const { data: credential, error: tokenError } = await admin
      .from("shortcut_upload_tokens")
      .select("user_id,revoked_at")
      .eq("token_digest", digest)
      .maybeSingle();
    if (tokenError) {
      throw new ShortcutError(
        "Could not verify the Shortcut key. Try again.",
        503,
      );
    }
    if (!credential || credential.revoked_at) {
      throw new ShortcutError(
        "The Shortcut key was revoked. Reconnect it in Vaulty.",
        401,
      );
    }
    const userId = credential.user_id;
    const { data: entitlement, error: entitlementError } = await admin
      .from("sync_entitlements")
      .select("plan,status,active_until")
      .eq("user_id", userId)
      .maybeSingle();
    if (entitlementError) {
      throw new ShortcutError(
        "Could not check your Sync subscription. Try again.",
        503,
      );
    }
    if (!hasShortcutSubscription(entitlement)) {
      throw new ShortcutError(
        "An active monthly or yearly Vaulty Sync subscription is required.",
        403,
      );
    }
    const idempotencyKey = req.headers.get("X-Idempotency-Key");
    if (
      idempotencyKey &&
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
        idempotencyKey,
      )
    ) {
      throw new ShortcutError("X-Idempotency-Key must be a UUID.");
    }
    const id = `shortcut-${
      (idempotencyKey ?? crypto.randomUUID()).toLowerCase()
    }`;
    const savedResponse = (
      record: { id: string; type: string; createdAt: string },
      status = 201,
    ) =>
      shortcutResponse(
        { ok: true, message: "Saved to Vaulty", ...record },
        status,
      );
    if (idempotencyKey) {
      const { data: existing, error } = await admin
        .from("vault_records")
        .select("payload,deleted_at")
        .eq("user_id", userId)
        .eq("collection", "items")
        .eq("record_id", id)
        .maybeSingle();
      if (error) {
        throw new ShortcutError("Could not check this upload. Try again.", 503);
      }
      if (existing) {
        if (existing.deleted_at) {
          throw new ShortcutError(
            "This shared item was already deleted. Share it again to create a new copy.",
            409,
          );
        }
        return savedResponse(
          {
            id,
            type: existing.payload.type,
            createdAt: existing.payload.createdAt,
          },
          200,
        );
      }
    }
    const capture = await parseCapture(req);
    const createdAt = new Date().toISOString();
    const item: Record<string, unknown> = {
      id,
      type: capture.file
        ? "image"
        : capture.text !== undefined
        ? "note"
        : "link",
      content: capture.url ?? capture.text ?? "",
      tags: [],
      createdAt,
      updatedAt: createdAt,
    };
    let objectPath: string | null = null;
    if (capture.file) {
      const media = await validateCaptureFile(capture.file);
      const imageUrl = `${
        media.kind === "audio" ? "audios" : "images"
      }/${id}.${media.extension}`;
      objectPath = `${userId}/${imageUrl}`;
      const { error } = await admin.storage
        .from("vault-assets")
        .upload(
          objectPath,
          new File([capture.file], capture.file.name, {
            type: media.mimeType,
          }),
          {
            contentType: media.mimeType,
            upsert: false,
          },
        );
      if (error) {
        throw new ShortcutError(
          "Could not upload the shared file. Try again.",
          503,
        );
      }
      item.type = media.kind;
      item.imageUrl = imageUrl;
      item.size = capture.file.size;
      item.content = media.kind === "audio"
        ? captureFileName(capture.file.name)
        : "";
    }
    // Publish only after Storage completes. The RPC rechecks revocation and billing under locks.
    const { data: published, error: publishError } = await admin.rpc(
      "publish_shortcut_capture",
      { credential_digest: digest, item },
    );
    if (publishError || !published?.length) {
      if (objectPath) {
        await admin.storage.from("vault-assets").remove([objectPath]);
      }
      if (publishError?.code === "42501") {
        throw new ShortcutError(
          "The Shortcut key expired or Sync subscription is no longer active. Reconnect it in Vaulty.",
          403,
        );
      }
      throw new ShortcutError(
        "Could not save the shared item. Try again.",
        503,
      );
    }
    return savedResponse({
      id: published[0].id,
      type: published[0].type,
      createdAt: published[0].created_at,
    });
  } catch (error) {
    return shortcutFailure(error);
  }
});
