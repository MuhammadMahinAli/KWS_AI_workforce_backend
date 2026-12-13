import { parentPort, workerData } from "node:worker_threads";

export type PdfRequest = { bytes: Uint8Array; maxPages: number; maxTextLength: number };
export type PdfResult = { status: "ok"; text: string } |
  { status: "invalid" | "encrypted" | "empty" | "limit" };
type TextChunk = { items: Array<{ str?: string; hasEOL?: boolean }> };

class BlockedResources {
  fetch(): Promise<never> {
    return Promise.reject(new Error("External PDF resources are unavailable"));
  }
}

async function extract({ bytes, maxPages, maxTextLength }: PdfRequest): Promise<PdfResult> {
  const { getResolvedPDFJS } = await import("unpdf");
  const { getDocument } = await getResolvedPDFJS();
  const loading = getDocument({
    data: bytes, verbosity: 0, stopAtErrors: true, useWorkerFetch: false, useSystemFonts: false,
    useWasm: false, disableFontFace: true, enableXfa: false, isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false, maxImageSize: 1, BinaryDataFactory: BlockedResources,
  });
  // An empty user password can open an encrypted PDF without requesting a password.
  try {
    const document = await loading.promise;
    if ((await document.getPermissions()) !== null) return { status: "encrypted" };
    if (document.numPages > maxPages) return { status: "limit" };

    let output = "";
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const reader = (page.streamTextContent() as ReadableStream<TextChunk>).getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const item of value.items) {
            if (typeof item.str !== "string") continue;
            const separator = item.hasEOL ? "\n" : " ";
            if (output.length + item.str.length + separator.length > maxTextLength) return { status: "limit" };
            output += item.str + separator;
          }
        }
      } finally {
        reader.releaseLock();
      }
      if (output && !output.endsWith("\n")) {
        if (output.length === maxTextLength) return { status: "limit" };
        output += "\n";
      }
    }
    const text = output.replace(/ +\n/g, "\n").trim();
    return text ? { status: "ok", text } : { status: "empty" };
  } catch (error) {
    return { status: error instanceof Error && error.name === "PasswordException" ? "encrypted" : "invalid" };
  } finally {
    await loading.destroy();
  }
}

if (parentPort) {
  const port = parentPort;
  // These options apply inside this one-use worker only.
  globalThis.fetch = async () => { throw new Error("External PDF resources are unavailable"); };
  void extract(workerData as PdfRequest).then(
    result => port.postMessage(result),
    () => port.postMessage({ status: "invalid" } satisfies PdfResult),
  );
}
