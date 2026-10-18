import {
  AutoProcessor,
  AutoTokenizer,
  CLIPTextModelWithProjection,
  CLIPVisionModelWithProjection,
  RawImage,
  env,
} from "@huggingface/transformers";
import Tesseract from "tesseract.js";
import {
  CLIP_MODEL_ID,
  CLIP_MODEL_REVISION,
  normalizeEmbedding,
} from "./imageSearch";

// Quantized CPU execution works on machines without WebGPU. Keep CPU use bounded.
env.allowLocalModels = false;
if (env.backends.onnx.wasm) {
  env.backends.onnx.wasm.numThreads = 1;
  env.backends.onnx.wasm.wasmPaths = new URL(
    "/vision-runtime/",
    self.location.origin,
  ).href;
}
const options = {
  dtype: "q8",
  device: "wasm",
  revision: CLIP_MODEL_REVISION,
} as const;
let vision: Promise<Awaited<ReturnType<typeof loadVision>>> | undefined;
let text: Promise<Awaited<ReturnType<typeof loadText>>> | undefined;
let ocr: ReturnType<typeof Tesseract.createWorker> | undefined;

async function loadVision() {
  const processor = await AutoProcessor.from_pretrained(CLIP_MODEL_ID, {
    revision: CLIP_MODEL_REVISION,
  });
  const model = await CLIPVisionModelWithProjection.from_pretrained(
    CLIP_MODEL_ID,
    options,
  );
  return { processor, model };
}
async function loadText() {
  const tokenizer = await AutoTokenizer.from_pretrained(CLIP_MODEL_ID, {
    revision: CLIP_MODEL_REVISION,
  });
  const model = await CLIPTextModelWithProjection.from_pretrained(
    CLIP_MODEL_ID,
    options,
  );
  return { tokenizer, model };
}

async function recognize(blob: Blob): Promise<string> {
  ocr ??= Tesseract.createWorker("eng", Tesseract.OEM.LSTM_ONLY, {
    workerPath: new URL("/vision-runtime/worker.min.js", self.location.origin)
      .href,
    corePath: new URL("/vision-runtime/", self.location.origin).href,
  })
    .then(async (worker) => {
      // Screenshots and photos often contain scattered labels rather than a single paragraph.
      await worker.setParameters({
        tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT,
      });
      return worker;
    })
    .catch((error) => {
      ocr = undefined;
      throw error;
    });
  const worker = await ocr;
  // Bound OCR work on large photos, while preserving more detail than CLIP's thumbnail.
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(
    Math.max(1, Math.round(bitmap.width * scale)),
    Math.max(1, Math.round(bitmap.height * scale)),
  );
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    throw new Error("Image canvas unavailable");
  }
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  // Request blocks explicitly: recent Tesseract versions only output plain text by default.
  const { data } = await worker.recognize(
    await canvas.convertToBlob(),
    {},
    { blocks: true, text: true },
  );
  const lines = data.blocks?.flatMap((block) =>
    block.paragraphs.flatMap((p) => p.lines),
  );
  return lines?.length
    ? lines
        .filter((line) => line.confidence >= 45)
        .map((line) => line.text.trim())
        .filter(Boolean)
        .join("\n")
    : data.confidence >= 45
      ? data.text.trim()
      : "";
}

self.onmessage = async (event: MessageEvent) => {
  const { id, kind, blob, query, needsEmbedding, needsText } = event.data;
  try {
    if (kind === "query") {
      text ??= loadText().catch((error) => {
        text = undefined;
        throw error;
      });
      const { tokenizer, model } = await text;
      const inputs = await tokenizer(query, {
        padding: true,
        truncation: true,
        max_length: 77,
      });
      const { text_embeds } = await model(inputs);
      self.postMessage({
        id,
        result: { embedding: normalizeEmbedding(text_embeds.data) },
      });
    } else {
      const result: { embedding?: number[]; text?: string; error?: string } =
        {};
      // Independent failures: OCR still works when CLIP weights aren't downloaded yet.
      if (needsText) {
        try {
          result.text = await recognize(blob);
        } catch {
          result.error =
            "Text recognition unavailable. Check your connection for the initial download.";
        }
      }
      if (needsEmbedding) {
        try {
          vision ??= loadVision().catch((error) => {
            vision = undefined;
            throw error;
          });
          const { processor, model } = await vision;
          const image = await RawImage.fromBlob(blob);
          const inputs = await processor(image);
          const { image_embeds } = await model(inputs);
          result.embedding = normalizeEmbedding(image_embeds.data);
        } catch {
          result.error =
            "Visual search unavailable. Check your connection for the initial model download.";
        }
      }
      self.postMessage({ id, result });
    }
  } catch (error) {
    self.postMessage({
      id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
