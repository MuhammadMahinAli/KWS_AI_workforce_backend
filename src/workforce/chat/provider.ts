export interface Evidence {
  source: string;
  version: number;
  text: string;
}

export interface ChatTurn {
  instructions: string;
  history: Array<{ role: "user" | "assistant"; text: string }>;
  message: string;
  signal: AbortSignal;
}

export interface ChatAdapter {
  /** Different embedding spaces must never be ranked together. */
  readonly embeddingSpace: string;
  embed(text: string, purpose: "query" | "document", signal: AbortSignal): Promise<number[]>;
  stream(input: ChatTurn & { evidence: Evidence[] }): AsyncIterable<string>;
}

const stopWords = new Set(
  "a an and are at be by can do does for from how i in is it me my of on or our s that the to what when where which who will with you your".split(" "),
);

export function terms(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.filter((word) => !stopWords.has(word)));
}

// Small, deterministic semantic fixtures. No external model or tenant data.
const concepts = [
  ["cost", "costs", "price", "pricing", "fee", "fees", "rates"],
  ["schedule", "reserve", "book", "booking", "appointment"],
  ["demo", "demonstration", "demos"],
  ["phone", "telephone", "voice", "calls", "call"],
  ["chat", "messages", "messaging", "chatbot"],
  ["hours", "open", "opening", "availability"],
  ["help", "support", "assistance"],
];

export class OfflineChatAdapter implements ChatAdapter {
  readonly embeddingSpace = "offline-concepts-v1";

  async embed(text: string, _purpose: "query" | "document", signal: AbortSignal) {
    signal.throwIfAborted();
    const tokens = terms(text.replace(/how much/gi, "price"));
    return concepts.map((group) => Number(group.some((word) => tokens.has(word))));
  }

  async *stream({ evidence, signal }: ChatTurn & { evidence: Evidence[] }) {
    const best = evidence[0];
    signal.throwIfAborted();
    if (!best) {
      yield "I don't have that information in my approved sources. ";
      yield "Would you like to speak with a person?";
      return;
    }
    yield best.text;
    signal.throwIfAborted();
    yield ` [${best.source} v${best.version}]`;
  }
}
