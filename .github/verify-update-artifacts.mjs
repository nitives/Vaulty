import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { parse } from "yaml";

const directory = path.resolve(process.argv[2] || "release-assets");
for (const name of ["latest.yml", "latest-mac.yml"]) {
  const manifest = parse(await readFile(path.join(directory, name), "utf8"));
  if (process.env.RELEASE_TAG && manifest.version !== process.env.RELEASE_TAG.slice(1)) {
    throw new Error(`${name}: version does not match ${process.env.RELEASE_TAG}`);
  }
  if (!manifest.files?.length) throw new Error(`${name}: no update files listed`);
  for (const file of manifest.files) {
    const filename = decodeURIComponent(file.url);
    if (path.basename(filename) !== filename || /[\\/]/.test(filename)) {
      throw new Error(`${name}: invalid artifact path`);
    }
    const artifact = path.join(directory, filename);
    const info = await stat(artifact);
    if (!info.isFile() || (file.size !== undefined && file.size !== info.size)) {
      throw new Error(`${filename}: incorrect artifact size`);
    }
    const hash = createHash("sha512");
    for await (const chunk of createReadStream(artifact)) hash.update(chunk);
    if (hash.digest("base64") !== file.sha512) throw new Error(`${filename}: checksum mismatch`);
  }
  const urls = manifest.files.map((file) => file.url);
  if (name === "latest.yml" && !urls.some((url) => url.endsWith(".exe"))) {
    throw new Error("Windows update manifest must reference the NSIS installer");
  }
  if (name === "latest-mac.yml" && !["x64", "arm64"].every((arch) => urls.some((url) => url.endsWith(`-${arch}.zip`)))) {
    throw new Error("macOS update manifest must reference both architecture ZIP files");
  }
}
console.log("Update manifests reference matching versions, sizes and checksums for all update files.");
