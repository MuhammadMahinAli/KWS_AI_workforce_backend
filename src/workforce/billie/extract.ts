import { SaxesParser } from "saxes";
import { fromBufferPromise, type Entry, type ZipFile } from "yauzl";
import { ApiError } from "../errors";
import { readPdf } from "./pdf";

const maxUploadBytes = 30 * 1024;
const maxArchiveEntries = 100;
const maxXmlBytes = 128 * 1024;
const maxTextLength = 8000;
const maxDepth = 64;
export const maxAttachmentBase64Length = maxUploadBytes * 4 / 3;

const wordNamespaces = new Set([
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  "http://purl.oclc.org/ooxml/wordprocessingml/main",
]);

function invalid(): never {
  throw new ApiError(400, "INVALID_KNOWLEDGE_ATTACHMENT", "Provide a supported TXT, DOCX or text-based PDF document.");
}

function tooLarge(): never {
  throw new ApiError(413, "KNOWLEDGE_ATTACHMENT_LIMIT", "Use a smaller document with at most 8000 characters of text.");
}

function utf8(bytes: Buffer) {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function xmlParser() {
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", invalid);
  parser.on("error", invalid);
  return parser;
}

function assertDocumentType(contentTypes: string) {
  const parser = xmlParser();
  const namespace = "http://schemas.openxmlformats.org/package/2006/content-types";
  let main = false;
  let depth = 0;
  parser.on("opentag", tag => {
    if (++depth > maxDepth) tooLarge();
    if (depth === 1 && (tag.local !== "Types" || tag.uri !== namespace)) invalid();
    if (depth !== 2 || tag.local !== "Override" || tag.uri !== namespace) return;
    if (tag.attributes.PartName?.value !== "/word/document.xml") return;
    if (main || tag.attributes.ContentType?.value !==
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml") invalid();
    main = true;
  });
  parser.on("closetag", () => { depth--; });
  parser.write(contentTypes).close();
  if (!main) invalid();
}

function wordText(xml: string) {
  const parser = xmlParser();
  const elements: string[] = [];
  let body = false;
  let output = "";

  function add(text: string) {
    if (output.length + text.length > maxTextLength) tooLarge();
    output += text;
  }

  parser.on("opentag", tag => {
    const local = wordNamespaces.has(tag.uri) ? tag.local : "";
    if (elements.length === 0 && local !== "document") invalid();
    if (elements.length >= maxDepth) tooLarge();
    if (elements.length === 1 && local === "body") body = true;
    elements.push(local);
    if (!body || !elements.includes("p") || elements.includes("del") || elements.includes("moveFrom")) return;
    if (local === "tab") add("\t");
    if (local === "br" || local === "cr") add("\n");
  });
  parser.on("text", text => {
    if (body && elements.at(-1) === "t" && elements.includes("p") &&
        !elements.includes("del") && !elements.includes("moveFrom")) add(text);
  });
  parser.on("closetag", () => {
    const local = elements.pop();
    if (body && local === "p" && output && !output.endsWith("\n")) add("\n");
    if (elements.length === 1 && local === "body") body = false;
  });
  parser.write(xml).close();
  return output;
}

async function readPart(zip: ZipFile, entry: Entry) {
  if (entry.uncompressedSize > maxXmlBytes) tooLarge();
  const stream = await zip.openReadStreamPromise(entry);
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    if (length > maxXmlBytes) tooLarge();
    chunks.push(bytes);
  }
  return utf8(Buffer.concat(chunks, length));
}

async function docx(bytes: Buffer) {
  const zip = await fromBufferPromise(bytes, { strictFileNames: true, validateEntrySizes: true, autoClose: false });
  try {
    if (zip.entryCount > maxArchiveEntries) tooLarge();
    const entries = new Map<string, Entry>();
    for await (const entry of zip.eachEntry()) {
      const key = entry.fileName.toLowerCase();
      if (entries.size >= maxArchiveEntries) tooLarge();
      if (entries.has(key) || (entry.generalPurposeBitFlag & 1) || key.endsWith("vbaproject.bin")) invalid();
      entries.set(key, entry);
    }
    const contentTypes = entries.get("[content_types].xml");
    const document = entries.get("word/document.xml");
    if (!contentTypes || !document) invalid();
    assertDocumentType(await readPart(zip, contentTypes));
    return wordText(await readPart(zip, document));
  } finally {
    zip.close();
  }
}

export async function extractKnowledgeAttachment(filename: string, base64: string, signal?: AbortSignal): Promise<{
  text: string;
  origin: { filename: string; format: "docx" | "txt" | "pdf"; bytes: number };
}> {
  try {
    const bytes = Buffer.from(base64, "base64");
    if (bytes.length > maxUploadBytes) tooLarge();
    if (!bytes.length || bytes.toString("base64") !== base64) invalid();
    const extension = filename.toLowerCase().split(".").at(-1);
    if (extension !== "docx" && extension !== "txt" && extension !== "pdf") invalid();
    const extract = extension === "pdf" ? await readPdf(bytes, maxTextLength, signal)
      : extension === "docx" ? await docx(bytes) : utf8(bytes);
    const text = extract.replace(/\r\n?/g, "\n").trim();
    if (text.length > maxTextLength) tooLarge();
    if (!text || Array.from(text).some(char => {
      const point = char.codePointAt(0) ?? 0;
      return (point < 32 && point !== 9 && point !== 10) || point === 127;
    })) invalid();
    return { text, origin: { filename, format: extension, bytes: bytes.length } };
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ApiError) throw error;
    return invalid();
  }
}
