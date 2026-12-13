import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { ApiError } from "../errors";
import type { PdfRequest, PdfResult } from "./pdf-worker";

const maxPages = 12;
const maxWorkers = 2;
const deadlineMs = 4000;
let active = 0;

function invalid(): ApiError {
  return new ApiError(400, "INVALID_KNOWLEDGE_ATTACHMENT", "Provide a readable text-based PDF, TXT or DOCX document.");
}

async function run(bytes: Buffer, maxTextLength: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (active >= maxWorkers) throw new ApiError(503, "PDF_EXTRACT_BUSY", "PDF extraction is busy. Retry shortly.");
  active++;
  let worker: Worker | undefined;
  try {
    // The built runtime uses JavaScript. Node 24 loads the erasable TypeScript for development.
    const filename = __filename.endsWith(".ts") ? "pdf-worker.ts" : "pdf-worker.js";
    const request: PdfRequest = { bytes: new Uint8Array(bytes), maxPages, maxTextLength };
    worker = new Worker(join(__dirname, filename), {
      workerData: request, execArgv: [], env: {}, stdout: true, stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 8, stackSizeMb: 4 },
    });
    worker.stdout.resume();
    worker.stderr.resume();
    const running = worker;
    return await new Promise<PdfResult>((resolve, reject) => {
      const onAbort = () => {
        cleanup();
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new ApiError(422, "PDF_EXTRACT_TIMEOUT", "PDF extraction timed out. Try a simpler document."));
      }, deadlineMs);
      function cleanup() {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
      running.once("message", (result: PdfResult) => { cleanup(); resolve(result); });
      running.once("error", () => { cleanup(); reject(invalid()); });
      running.once("exit", () => { cleanup(); reject(invalid()); });
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  } finally {
    try {
      await worker?.terminate();
    } finally {
      active--;
    }
  }
}

export async function readPdf(bytes: Buffer, maxTextLength: number, signal?: AbortSignal) {
  if (!/^%PDF-[12]\.\d/.test(bytes.toString("ascii", 0, 8))) throw invalid();
  const result = await run(bytes, maxTextLength, signal);
  switch (result.status) {
    case "ok": return result.text;
    case "limit":
      throw new ApiError(413, "KNOWLEDGE_ATTACHMENT_LIMIT", "Use a PDF with at most 12 pages and 8000 characters.");
    case "empty":
      throw new ApiError(422, "PDF_NO_TEXT", "This PDF has no extractable text. Submit a text-based file.");
    case "encrypted":
      throw new ApiError(422, "PDF_ENCRYPTED", "Submit an unencrypted PDF that you may publish.");
    case "invalid":
      throw invalid();
  }
}
