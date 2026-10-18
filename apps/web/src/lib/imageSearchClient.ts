export interface ImageAnalysis {
  embedding?: number[];
  text?: string;
  error?: string;
}
interface Job {
  id: number;
  payload: Record<string, unknown>;
  resolve: (result: ImageAnalysis) => void;
  reject: (error: Error) => void;
}
let worker: Worker | undefined;
let active: Job | undefined;
let serial = 0;
const queue: Job[] = [];
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let jobTimer: ReturnType<typeof setTimeout> | undefined;

function fail(error: Error) {
  worker?.terminate();
  worker = undefined;
  clearTimeout(jobTimer);
  active?.reject(error);
  active = undefined;
  for (const job of queue.splice(0)) job.reject(error);
}

function pump() {
  if (active) return;
  clearTimeout(idleTimer);
  const job = queue.shift();
  if (!job) {
    // Reclaim both ONNX sessions and the nested OCR worker after a batch/search.
    idleTimer = setTimeout(() => {
      worker?.terminate();
      worker = undefined;
    }, 60_000);
    return;
  }
  active = job;
  try {
    if (!worker) {
      worker = new Worker(new URL("./imageSearch.worker.ts", import.meta.url), {
        type: "module",
      });
      worker.onmessage = ({ data }) => {
        if (data.id !== active?.id) return;
        clearTimeout(jobTimer);
        if (data.error) active!.reject(new Error(data.error));
        else active!.resolve(data.result);
        active = undefined;
        pump();
      };
      worker.onerror = () =>
        fail(new Error("Image search worker could not start"));
    }
    jobTimer = setTimeout(
      () => fail(new Error("Image processing timed out. Please retry.")),
      180_000,
    );
    worker.postMessage({ id: job.id, ...job.payload });
  } catch (error) {
    fail(error instanceof Error ? error : new Error(String(error)));
  }
}

function request(
  payload: Record<string, unknown>,
  priority = false,
): Promise<ImageAnalysis> {
  return new Promise((resolve, reject) => {
    const job = { id: ++serial, payload, resolve, reject };
    if (priority) queue.unshift(job);
    else queue.push(job);
    pump();
  });
}
export const analyzeImage = (
  blob: Blob,
  needsEmbedding: boolean,
  needsText: boolean,
) => request({ kind: "image", blob, needsEmbedding, needsText });
export const embedImageQuery = (query: string) =>
  request({ kind: "query", query }, true);

export function stopImageSearch(): void {
  clearTimeout(idleTimer);
  fail(new Error("Image search stopped"));
}
