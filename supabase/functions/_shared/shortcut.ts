export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_AUDIO_BYTES = 50 * 1024 * 1024;
export const MAX_TEXT_BYTES = 64 * 1024;
export const MAX_CAPTURE_BODY_BYTES = MAX_AUDIO_BYTES + 64 * 1024;
export const SHORTCUT_TOKEN_PATTERN = /^vlt_sc_[a-f0-9]{64}$/;

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, apikey, content-type, x-idempotency-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};

export function shortcutResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json" },
  });
}

export class ShortcutError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export function shortcutFailure(error: unknown) {
  const message = error instanceof ShortcutError
    ? error.message
    : "Could not save to Vaulty. Try again.";
  return shortcutResponse(
    {
      ok: false,
      error: message,
      message,
    },
    error instanceof ShortcutError ? error.status : 500,
  );
}

export function preflight(req: Request): Response | null {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") {
    return shortcutResponse({ ok: false, error: "Method not allowed." }, 405);
  }
  return null;
}

export function bearerToken(req: Request): string | null {
  const match = req.headers.get("Authorization")?.match(/^Bearer\s+(\S+)$/i);
  return match?.[1] ?? null;
}

export async function tokenDigest(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function createShortcutToken(): string {
  return (
    "vlt_sc_" +
    Array.from(
      crypto.getRandomValues(new Uint8Array(32)),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("")
  );
}

export function hasShortcutSubscription(
  entitlement: {
    plan?: string;
    status?: string;
    active_until?: string | null;
  } | null,
  now = Date.now(),
): boolean {
  return Boolean(
    entitlement &&
      ["sync_monthly", "sync_yearly"].includes(entitlement.plan ?? "") &&
      ["active", "trialing"].includes(entitlement.status ?? "") &&
      (!entitlement.active_until || Date.parse(entitlement.active_until) > now),
  );
}

export async function readLimitedBody(
  req: Request,
  maximum: number,
  message = "The shared content is too large.",
): Promise<Uint8Array> {
  const length = Number(req.headers.get("Content-Length"));
  if (length > maximum) {
    throw new ShortcutError(message, 413);
  }
  const reader = req.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) {
        await reader.cancel();
        throw new ShortcutError(message, 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

export function safeLink(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 8192) {
    throw new ShortcutError("Share a valid http or https link.");
  }
  // Share-sheet text can include surrounding spaces or line breaks. Normalize
  // those without accepting multiple links or whitespace inside a URL.
  const candidate = raw.trim();
  if (!candidate || /[\s\u0000-\u001f\u007f]/u.test(candidate)) {
    throw new ShortcutError("Share a valid http or https link.");
  }
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new ShortcutError("Share a valid http or https link.");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password
  ) {
    throw new ShortcutError(
      "Share a valid http or https link without embedded credentials.",
    );
  }
  // No server-side URL fetching occurs, so private hostnames cannot trigger SSRF.
  return url.href;
}

export async function validateImage(
  file: File,
): Promise<{ extension: string; mimeType: string }> {
  if (file.size === 0) throw new ShortcutError("The shared photo is empty.");
  if (file.size > MAX_IMAGE_BYTES) {
    throw new ShortcutError("Photos must be 10 MB or smaller.", 413);
  }
  const bytes = new Uint8Array(await file.slice(0, 32).arrayBuffer());
  const text = new TextDecoder("ascii").decode(bytes);
  let detected: { extension: string; mimeType: string } | undefined;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    detected = { extension: "jpg", mimeType: "image/jpeg" };
  } else if (
    [137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value)
  ) {
    detected = { extension: "png", mimeType: "image/png" };
  } else if (text.startsWith("GIF87a") || text.startsWith("GIF89a")) {
    detected = { extension: "gif", mimeType: "image/gif" };
  } else if (text.startsWith("RIFF") && text.slice(8, 12) === "WEBP") {
    detected = { extension: "webp", mimeType: "image/webp" };
  }
  const supplied = file.type.toLowerCase();
  if (
    !detected ||
    (supplied &&
      supplied !== "application/octet-stream" &&
      supplied !== detected.mimeType)
  ) {
    throw new ShortcutError(
      "Share a JPEG, PNG, GIF, or WebP photo. Convert iPhone photos to JPEG in the Shortcut.",
      415,
    );
  }
  return detected;
}

function mp3Frame(bytes: Uint8Array, offset: number) {
  if (
    offset + 4 > bytes.length || bytes[offset] !== 0xff ||
    (bytes[offset + 1] & 0xe0) !== 0xe0
  ) return null;
  const version = (bytes[offset + 1] >> 3) & 3;
  const layer = (bytes[offset + 1] >> 1) & 3;
  const bitrateIndex = bytes[offset + 2] >> 4;
  const sampleRateIndex = (bytes[offset + 2] >> 2) & 3;
  // MP3 is MPEG Layer III. Reserved/free-format headers are not sufficient
  // evidence that an arbitrary file contains a supported MP3 stream.
  if (
    version === 1 || layer !== 1 || bitrateIndex === 0 ||
    bitrateIndex === 15 || sampleRateIndex === 3 ||
    (bytes[offset + 3] & 3) === 2
  ) return null;
  const bitrate =
    (version === 3
      ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
      : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160])[
        bitrateIndex
      ];
  const sampleRate = [44100, 48000, 32000][sampleRateIndex] /
    (version === 3 ? 1 : version === 2 ? 2 : 4);
  const size =
    Math.floor((version === 3 ? 144 : 72) * bitrate * 1000 / sampleRate) +
    ((bytes[offset + 2] >> 1) & 1);
  return { version, sampleRate, size };
}

export async function validateMp3(
  file: File,
): Promise<{ extension: string; mimeType: string }> {
  if (file.size === 0) throw new ShortcutError("The shared MP3 file is empty.");
  if (file.size > MAX_AUDIO_BYTES) {
    throw new ShortcutError("MP3 files must be 50 MB or smaller.", 413);
  }
  if (
    ![
      "",
      "audio/mpeg",
      "audio/mp3",
      "audio/x-mp3",
      "audio/x-mpeg",
      "application/octet-stream",
    ].includes(file.type.toLowerCase())
  ) {
    throw new ShortcutError("Share an MP3 audio file.", 415);
  }
  const header = new Uint8Array(await file.slice(0, 10).arrayBuffer());
  let offset = 0;
  if (header[0] === 0x49 && header[1] === 0x44 && header[2] === 0x33) {
    const version = header[3];
    const allowedFlags = version === 2 ? 0xc0 : version === 3 ? 0xe0 : 0xf0;
    if (
      header.length !== 10 || version < 2 || version > 4 ||
      header[4] === 0xff ||
      (header[5] & ~allowedFlags) !== 0 || header.slice(6).some((byte) =>
        byte > 127
      )
    ) {
      throw new ShortcutError("The MP3 file has an invalid ID3 header.", 415);
    }
    offset = 10 + header.slice(6).reduce((size, byte) => size * 128 + byte, 0);
    if (version === 4 && (header[5] & 0x10)) offset += 10;
  }
  // Two complete, adjacent frames also validate ID3-tagged files; an ID3
  // prefix or a filename alone must never turn a different file into audio.
  const frames = new Uint8Array(
    await file.slice(offset, offset + 8192).arrayBuffer(),
  );
  const first = mp3Frame(frames, 0);
  const next = first ? mp3Frame(frames, first.size) : null;
  if (
    !first || !next || next.version !== first.version ||
    next.sampleRate !== first.sampleRate ||
    offset + first.size + next.size > file.size
  ) {
    throw new ShortcutError("Share a valid MP3 audio file.", 415);
  }
  return { extension: "mp3", mimeType: "audio/mpeg" };
}

export async function validateCaptureFile(file: File) {
  const type = file.type.toLowerCase();
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const looksLikeImage = header[0] === 0xff && header[1] === 0xd8 ||
    header[0] === 137 && header[1] === 80 ||
    new TextDecoder("ascii").decode(header).match(/^(GIF8|RIFF)/);
  if (
    type.startsWith("image/") ||
    ((!type || type === "application/octet-stream") && looksLikeImage)
  ) {
    return { kind: "image" as const, ...await validateImage(file) };
  }
  return { kind: "audio" as const, ...await validateMp3(file) };
}

export function captureFileName(raw: string | null): string {
  // The display name never becomes a Storage path. Remove path components,
  // control characters and unbounded metadata supplied by a shared file.
  const clean = (raw ?? "").split(/[\\/]/).pop()
    ?.replace(/[\u0000-\u001f\u007f]/g, "").trim() ?? "";
  return (clean.replace(/\.mp3$/i, "").slice(0, 251) || "Audio") + ".mp3";
}

function sharedText(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim() || raw.includes("\0")) {
    throw new ShortcutError("Share some text to save a note.");
  }
  if (new TextEncoder().encode(raw).byteLength > MAX_TEXT_BYTES) {
    throw new ShortcutError("Text must be 64 KB or smaller.", 413);
  }
  return raw;
}

export async function parseCapture(
  req: Request,
): Promise<{ url?: string; text?: string; file?: File }> {
  const contentType = req.headers.get("Content-Type") ?? "";
  const mimeType = contentType.split(";")[0].trim().toLowerCase();
  const multipart = mimeType === "multipart/form-data";
  const rawImage = mimeType.startsWith("image/");
  const rawFile = rawImage || mimeType.startsWith("audio/") ||
    mimeType === "application/octet-stream";
  const bytes = await readLimitedBody(
    req,
    rawImage
      ? MAX_IMAGE_BYTES
      : rawFile
      ? MAX_AUDIO_BYTES
      : multipart
      ? MAX_CAPTURE_BODY_BYTES
      : MAX_TEXT_BYTES * 6 + 1024,
    rawImage
      ? "Photos must be 10 MB or smaller."
      : rawFile || multipart
      ? "MP3 files must be 50 MB or smaller; photos must be 10 MB or smaller."
      : "The shared text or link is too large.",
  );
  if (rawFile) {
    return {
      file: new File(
        [bytes.buffer as ArrayBuffer],
        rawImage
          ? "photo.jpg"
          : captureFileName(new URL(req.url).searchParams.get("filename")),
        {
          type: mimeType,
        },
      ),
    };
  }
  if (mimeType === "text/plain") {
    try {
      return {
        text: sharedText(
          new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        ),
      };
    } catch (error) {
      if (error instanceof ShortcutError) throw error;
      throw new ShortcutError("The shared text must use UTF-8 encoding.");
    }
  }
  let url: unknown;
  let text: unknown;
  let file: File | undefined;
  try {
    if (multipart) {
      const form = await new Response(bytes.buffer as ArrayBuffer, {
        headers: { "Content-Type": contentType },
      }).formData();
      const files = form.getAll("file");
      const urls = form.getAll("url");
      const texts = form.getAll("text");
      if (files.length + urls.length + texts.length > 1) {
        throw new ShortcutError(
          "Share one photo, MP3, link, or text item at a time.",
        );
      }
      if (files.length) {
        if (!(files[0] instanceof File)) {
          throw new ShortcutError(
            "The file field must contain a photo or MP3.",
          );
        }
        file = files[0];
      }
      url = urls[0];
      text = texts[0];
    } else if (mimeType === "application/json") {
      const value = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new ShortcutError("Send a url or text field.");
      }
      if (Object.hasOwn(value, "url") && Object.hasOwn(value, "text")) {
        throw new ShortcutError("Share one link or text item at a time.");
      }
      url = value?.url;
      text = value?.text;
    } else if (mimeType === "application/x-www-form-urlencoded") {
      const form = new URLSearchParams(new TextDecoder().decode(bytes));
      if (form.getAll("url").length + form.getAll("text").length > 1) {
        throw new ShortcutError("Share one link or text item at a time.");
      }
      url = form.get("url") ?? undefined;
      text = form.get("text") ?? undefined;
    } else {
      throw new ShortcutError(
        "Send a photo or MP3 file, or a url or text field.",
        415,
      );
    }
  } catch (error) {
    if (error instanceof ShortcutError) throw error;
    throw new ShortcutError("Could not read the shared item.");
  }
  if (file) return { file };
  if (url !== undefined) return { url: safeLink(url) };
  if (text !== undefined) return { text: sharedText(text) };
  throw new ShortcutError("No photo, MP3, link, or text was shared.");
}
