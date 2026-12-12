import { Response } from "express";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { Principal, stillActive } from "./identity";
import { ApiError } from "./errors";

function sse(res: Response) {
  const abort = new AbortController();
  res.once("close", () => abort.abort());
  res.set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store, no-transform",
    "X-Accel-Buffering": "no",
  });
  return abort.signal;
}

async function emit(res: Response, signal: AbortSignal, event: string, data: unknown) {
  signal.throwIfAborted();
  if (!res.write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n")) {
    await once(res, "drain", { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
  }
}

export async function statusStream(res: Response, who: Principal, read: () => Promise<unknown>) {
  const snapshot = await read();
  const signal = sse(res);
  try {
    await emit(res, signal, "snapshot", snapshot);
    // Short-lived streams bound occupied connections. Clients may reconnect.
    for (let n = 0; n < 14; n++) {
      await delay(2000, undefined, { signal });
      if (!(await stillActive(who))) break;
      await emit(res, signal, "snapshot", await read());
    }
    res.end();
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

export async function chatStream(res: Response, id: string, run: (signal: AbortSignal) => AsyncIterable<string>) {
  return replyStream(res, id, async (signal, delta) => {
    for await (const text of run(signal)) await delta(text);
  });
}

export async function replyStream(res: Response, id: string,
  run: (signal: AbortSignal, delta: (text: string) => Promise<void>) => Promise<unknown>) {
  const signal = sse(res);
  try {
    const task = await run(signal, text => emit(res, signal, "delta", { text }));
    if (task !== undefined) await emit(res, signal, "task", task);
    await emit(res, signal, "done", { conversationId: id });
    res.end();
  } catch (error) {
    if (signal.aborted) return;
    if (!res.headersSent) {
      res.removeHeader("Content-Type");
      throw error;
    }
    const code = error instanceof ApiError ? error.code : "STREAM_FAILED";
    res.end("event: error\ndata: " + JSON.stringify({ code }) + "\n\n");
  }
}
