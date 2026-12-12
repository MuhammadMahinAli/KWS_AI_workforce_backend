import createClient, { type ClientOptions } from "openapi-fetch";
import type { paths } from "./schema";

export type { paths, components, operations } from "./schema";

export function createKwsClient(options: ClientOptions & { baseUrl: string }) {
  return createClient<paths>({ credentials: "omit", redirect: "error", ...options });
}

export interface KwsEvent {
  event: string;
  data: unknown;
}

// Cap one event, not the lifetime of a status stream. Keep split UTF-8 and
// CRLF sequences intact across network reads.
const MAX_EVENT_CHARS = 256 * 1024;

export async function* streamEvents(response: Response): AsyncGenerator<KwsEvent> {
  const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (!response.ok || !response.body || mime !== "text/event-stream") {
    throw new Error(`Expected a KWS event stream (HTTP ${response.status})`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  let skipLF = false;
  let name = "";
  let size = 0;
  const lines: string[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      const text = decoder.decode(value, { stream: !done });
      let start = 0;
      for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (skipLF) {
          skipLF = false;
          if (char === "\n") {
            start = i + 1;
            continue;
          }
        }
        if (++size > MAX_EVENT_CHARS) throw new Error("KWS event too large");
        if (char !== "\n" && char !== "\r") continue;
        skipLF = char === "\r";
        const line = pending + text.slice(start, i);
        pending = "";
        start = i + 1;
        if (line === "") {
          if (lines.length) {
            let data: unknown;
            try {
              data = JSON.parse(lines.join("\n"));
            } catch {
              throw new Error("Invalid KWS event JSON");
            }
            yield { event: name || "message", data };
          }
          name = "";
          size = 0;
          lines.length = 0;
          continue;
        }
        const colon = line.indexOf(":");
        const field = colon < 0 ? line : line.slice(0, colon);
        const content = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
        if (field === "event") name = content;
        if (field === "data") lines.push(content);
      }
      pending += text.slice(start);
      if (done) break;
    }
    if (pending || lines.length || name) throw new Error("Incomplete KWS event");
  } finally {
    try {
      await reader.cancel();
    } finally {
      reader.releaseLock();
    }
  }
}
