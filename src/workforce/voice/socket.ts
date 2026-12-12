import type { IncomingMessage, Server } from "node:http";
import WebSocket, { WebSocketServer } from "ws";
import { z } from "zod";
import { VoiceBridge } from "./bridge";
import type { VoiceEvent, VoiceProvider } from "./provider";

export interface Session {
  signal?: AbortSignal;
  reply(message: string, signal: AbortSignal, speechInstructions: string): AsyncIterable<string>;
  record(event: VoiceEvent): Promise<void>;
}

interface Options {
  origin: string;
  provider(): VoiceProvider;
  consume(ticket: string): Promise<Session>;
}

const auth = z.strictObject({ type: z.literal("auth"), ticket: z.string().min(1).max(4096) });
const control = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("interrupt") }),
  z.strictObject({ type: z.literal("mockTurn"), text: z.string().trim().min(1).max(2000) }),
]);

/** One single-use ticket per connection. The upgrade itself grants no access. */
export function attachVoiceSocket(server: Server, options: Options): WebSocketServer {
  const sockets: WebSocketServer = new WebSocketServer({
    server,
    perMessageDeflate: false,
    maxPayload: 8192,
    maxFragments: 16,
    maxBufferedChunks: 128,
    verifyClient: ({ req }: { req: IncomingMessage }) => req.url === "/v1/voice/stream"
      && req.headers["sec-websocket-protocol"] === undefined
      && (req.headers.origin === undefined || req.headers.origin === options.origin)
      && sockets.clients.size < 32,
  });
  sockets.on("connection", socket => handleClient(socket, options));
  return sockets;
}

function handleClient(socket: WebSocket, options: Options) {
  let bridge: VoiceBridge | undefined;
  let session: Session | undefined;
  let authenticating = false;
  let controls = 0;
  let closing = false;
  let writes = Promise.resolve();
  let failed = false;
  const deadline = setTimeout(() => close(1008), 5_000).unref();

  function close(code: number) {
    if (closing) return;
    closing = true;
    clearTimeout(deadline);
    bridge?.close();
    if (socket.readyState === WebSocket.OPEN) {
      socket.close(code);
      const linger = setTimeout(() => socket.terminate(), 2_000).unref();
      socket.once("close", () => clearTimeout(linger));
    }
  }

  // Never persist PCM. The bridge bounds the number of turns and the session lifetime.
  function record(event: VoiceEvent) {
    writes = writes.then(async () => {
      if (!failed || event.type === "closed") await session?.record(event);
    }).catch(() => {
      failed = true;
      close(1011);
    });
  }

  function emit(event: VoiceEvent) {
    if (event.type !== "audio") record(event);
    if (closing) return;
    if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 256 * 1024) {
      return close(1013);
    }
    socket.send(event.type === "audio" ? event.data : JSON.stringify(event), err => {
      if (err) close(1011);
    });
    if (event.type === "error") return close(1011);
    if (event.type === "closed") close(1000);
  }

  async function authorize(ticket: string) {
    try {
      session = await options.consume(ticket);
    } catch {
      return close(1008);
    }
    if (closing || session.signal?.aborted || socket.readyState !== WebSocket.OPEN) {
      // A ticket may have been consumed while the client was disconnecting.
      close(1000);
      return record({ type: "closed" });
    }
    clearTimeout(deadline);
    try {
      session.signal?.addEventListener("abort", () => close(1008), { once: true });
      bridge = new VoiceBridge({
        provider: options.provider(),
        emit,
        async *reply(message, signal, style) {
          await writes;
          if (!signal.aborted && session) yield* session.reply(message, signal, style);
        },
      });
      bridge.start();
    } catch {
      if (!bridge) record({ type: "closed" });
      close(1011);
    }
  }

  socket.on("error", () => close(1011));
  socket.once("close", () => close(1000));
  socket.on("message", (data, binary) => {
    if (closing) return;
    if (!Buffer.isBuffer(data)) return close(1008);
    if (binary) return bridge ? bridge.audio(data) : close(1008);
    if (++controls > 129) return close(1008);
    try {
      const frame: unknown = JSON.parse(data.toString("utf8"));
      if (!bridge) {
        if (authenticating) return close(1008);
        authenticating = true;
        void authorize(auth.parse(frame).ticket);
        return;
      }
      const command = control.parse(frame);
      if (command.type === "interrupt") bridge.interrupt();
      else bridge.mockTurn(command.text);
    } catch {
      close(1008);
    }
  });
}
