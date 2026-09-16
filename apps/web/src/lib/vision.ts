import Tesseract from "tesseract.js";
import {
  Florence2ForConditionalGeneration,
  Florence2Processor,
  Tensor,
  RawImage,
} from "@huggingface/transformers";

const FLORENCE_MODEL_ID = "onnx-community/Florence-2-base-ft";
const OCR_MIN_CONFIDENCE = 60;

async function initializeFlorence() {
  const processor = await Florence2Processor.from_pretrained(FLORENCE_MODEL_ID);
  const model = await Florence2ForConditionalGeneration.from_pretrained(
    FLORENCE_MODEL_ID,
    { dtype: { embed_tokens: "fp16", vision_encoder: "fp16", encoder_model: "q4", decoder_model_merged: "q4" } },
  );
  return { model, processor };
}

let florencePromise: ReturnType<typeof initializeFlorence> | null = null;

function loadFlorence() {
  // Concurrent callers share one load; failed loads remain retryable.
  florencePromise ??= initializeFlorence().catch((error) => {
    florencePromise = null;
    throw error;
  });
  return florencePromise;
}

export interface VisionResult {
  text: string;
  labels: string[];
}

/**
 * Extracts text and classification labels from an image data URL.
 *
 * @param imageData Base64 encoded image data URL
 * @param useFlorence Whether to use the advanced VLM for image descriptions instead of basic tags
 * @returns Promise with recognized text and image classification labels
 */
export async function processImage(
  imageData: string,
  useFlorence: boolean = false,
): Promise<VisionResult> {
  const result: VisionResult = { text: "", labels: [] };

  try {
    // 1. Extract text using Tesseract.js (Always runs)
    // recognize accepts the Data URL directly
    const tesseractResult = await Tesseract.recognize(imageData, "eng", {
      // logger: m => console.log(m) // Optional logging
    });

    // Clean up extracted text (remove extra whitespace and low-confidence gibberish)
    if (tesseractResult.data) {
      const data = tesseractResult.data;
      const lines = data.blocks?.flatMap((block) =>
        block.paragraphs.flatMap((paragraph) => paragraph.lines),
      );
      if (lines?.length) {
        result.text = lines
          .filter((line) => line.confidence > OCR_MIN_CONFIDENCE)
          .map((line) => line.text.trim())
          .filter(Boolean)
          .join("\n");
      } else if (data.confidence > OCR_MIN_CONFIDENCE) {
        result.text = data.text.trim();
      }
    }
  } catch (error) {
    console.error("OCR failed:", error);
  }

  // 2. Generate Image Description (if Florence is enabled)
  if (useFlorence) {
    try {
      const { model, processor } = await loadFlorence();
      if (model && processor) {
        // Load the image into the format the model expects
        const image = await RawImage.fromURL(imageData);

        // Specify the task (Florence-2 uses specific prompt tags like <MORE_DETAILED_CAPTION> or <OD>)
        const task = "<MORE_DETAILED_CAPTION>";

        // Prepare inputs
        const inputs = await processor(image, task);

        // Generate text
        const generatedIds = await model.generate({
          ...inputs,
          max_new_tokens: 100,
        });

        if (!(generatedIds instanceof Tensor)) {
          throw new Error("Florence returned an unexpected generation result.");
        }

        // Decode the output back into a readable string
        const generatedText = processor.batch_decode(generatedIds, {
          skip_special_tokens: false,
        })[0];

        // Clean up the output and append it to your OCR text
        const cleanText = generatedText.replace(task, "").trim();
        if (cleanText) {
          result.text = result.text
            ? `${result.text}\n\n[Description]: ${cleanText}`
            : cleanText;
        }
      }
    } catch (error) {
      console.error("Florence failed:", error);
    }
  }

  return result;
}
