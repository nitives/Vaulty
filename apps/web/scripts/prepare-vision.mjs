import { mkdir, copyFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Ship executable runtimes with Vaulty; only model/language data needs downloading.
const require = createRequire(import.meta.url);
const destination = resolve(dirname(fileURLToPath(import.meta.url)), "../public/vision-runtime");
await mkdir(destination, { recursive: true });
const transformersDist = dirname(require.resolve("@huggingface/transformers"));
for (const file of await readdir(transformersDist)) {
  if (/^ort-.*\.(wasm|mjs)$/.test(file)) {
    await copyFile(join(transformersDist, file), join(destination, file));
  }
}
const tesseractDist = resolve(dirname(require.resolve("tesseract.js")), "../dist");
await copyFile(join(tesseractDist, "worker.min.js"), join(destination, "worker.min.js"));
const coreDir = dirname(require.resolve("tesseract.js-core/package.json"));
for (const file of await readdir(coreDir)) {
  if (/^tesseract-core.*-lstm\.wasm(\.js)?$/.test(file)) {
    await copyFile(join(coreDir, file), join(destination, file));
  }
}
await copyFile(join(coreDir, "LICENSE"), join(destination, "TESSERACT-LICENSE"));
await copyFile(resolve(tesseractDist, "../LICENSE.md"), join(destination, "TESSERACT-JS-LICENSE.md"));
await copyFile(resolve(transformersDist, "../LICENSE"), join(destination, "TRANSFORMERS-LICENSE"));
await copyFile(join(tesseractDist, "worker.min.js.LICENSE.txt"), join(destination, "worker.min.js.LICENSE.txt"));
