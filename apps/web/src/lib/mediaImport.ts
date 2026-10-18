// The browser bundle avoids jsmediatags' Node filesystem reader in Electron.
// @ts-expect-error - The browser distribution has no declaration file.
import jsmediatags from "jsmediatags/dist/jsmediatags.min.js";
import type { TagType } from "jsmediatags/types";

export interface AudioMetadata {
  title?: string;
  artist?: string;
  album?: string;
  year?: string;
  image?: string;
}

export interface ImportedMediaFile {
  dataUrl: string;
  name: string;
  audioMetadata?: AudioMetadata;
}

const AUDIO_MIME_TYPES: Record<string, string> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  m4b: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  flac: "audio/flac",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  aiff: "audio/aiff",
  aif: "audio/aiff",
};

function audioMimeType(file: File): string | undefined {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  return (
    AUDIO_MIME_TYPES[extension] ||
    (file.type.toLowerCase().startsWith("audio/") ? file.type : undefined)
  );
}

export function isAudioFile(file: File): boolean {
  return Boolean(audioMimeType(file));
}

function tagText(value: unknown): string | undefined {
  return typeof value === "string"
    ? value.replace(/\0/g, "").trim() || undefined
    : undefined;
}

export function readAudioMetadata(file: Blob): Promise<AudioMetadata> {
  return new Promise((resolve) => {
    try {
      jsmediatags.read(file, {
        onSuccess: ({ tags }: TagType) => {
          const metadata: AudioMetadata = {
            title: tagText(tags.title),
            artist: tagText(tags.artist),
            album: tagText(tags.album),
            year: tagText(tags.year) || tagText(tags.TDRC?.data),
          };
          // Invalid artwork should never discard otherwise valid song tags.
          try {
            const picture = tags.picture;
            if (
              picture &&
              typeof picture.format === "string" &&
              /^image\/[a-z0-9.+-]+$/i.test(picture.format) &&
              picture.data?.length &&
              picture.data.every(
                (byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255,
              )
            ) {
              const chunks: string[] = [];
              for (
                let offset = 0;
                offset < picture.data.length;
                offset += 32768
              ) {
                chunks.push(
                  String.fromCharCode(
                    ...picture.data.slice(offset, offset + 32768),
                  ),
                );
              }
              metadata.image = `data:${picture.format};base64,${btoa(chunks.join(""))}`;
            }
          } catch {
            // Keep the text tags when an embedded image cannot be decoded.
          }
          resolve(metadata);
        },
        onError: () => resolve({}),
      });
    } catch {
      // Untagged or unsupported files can still be imported and played.
      resolve({});
    }
  });
}

function readFileDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Could not read this media file."));
    };
    reader.onerror = () =>
      reject(reader.error ?? new Error("Could not read this media file."));
    reader.onabort = () =>
      reject(new Error("Reading this media file was canceled."));
    reader.readAsDataURL(file);
  });
}

export async function importMediaFile(file: File): Promise<ImportedMediaFile> {
  const mimeType = audioMimeType(file);
  // Either reader may finish first. Publish one complete attachment after both
  // finish, instead of trying to patch tags into an attachment not yet added.
  const [rawDataUrl, audioMetadata] = await Promise.all([
    readFileDataUrl(file),
    mimeType ? readAudioMetadata(file) : Promise.resolve(undefined),
  ]);
  const dataUrl = mimeType
    ? rawDataUrl.replace(/^data:[^;,]*;base64,/, `data:${mimeType};base64,`)
    : rawDataUrl;
  return { dataUrl, name: file.name || file.type.split("/")[0], audioMetadata };
}
