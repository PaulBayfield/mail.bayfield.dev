// Reading mail: which MIME parts hold the text, decoding them, and plain text out of HTML.

import type { MessageStructureObject } from "imapflow";

export interface TextPart {
  part: string;
  encoding: string;
  charset: string;
  flowed: boolean;
}

export interface Attachment {
  part: string;
  name: string;
  type: string;
  /** Bytes, once decoded (an estimate: the server gives the encoded size). */
  size: number;
  encoding: string;
  /** Content-ID, for the pictures the HTML refers to (cid:…). */
  cid: string;
  inline: boolean;
}

export interface Parts {
  text: TextPart[];
  html: TextPart[];
  attachments: Attachment[];
}

export function readStructure(root: MessageStructureObject | undefined): Parts {
  const out: Parts = { text: [], html: [], attachments: [] };
  const walk = (n: MessageStructureObject) => {
    const type = n.type.toLowerCase();
    if (n.childNodes?.length && type !== "message/rfc822") return n.childNodes.forEach(walk);
    if (type.startsWith("multipart/")) return;
    const part = n.part || "1";
    const encoding = (n.encoding ?? "").toLowerCase();
    const name = n.dispositionParameters?.filename || n.parameters?.name || "";
    if ((type === "text/plain" || type === "text/html") && n.disposition !== "attachment" && !name) {
      const text = { part, encoding, charset: n.parameters?.charset ?? "utf-8", flowed: n.parameters?.format?.toLowerCase() === "flowed" };
      (type === "text/html" ? out.html : out.text).push(text);
      return;
    }
    const cid = (n.id ?? "").replace(/^<|>$/g, "");
    out.attachments.push({
      part,
      name: name || defaultName(type, n),
      type,
      size: Math.round((n.size ?? 0) * (encoding === "base64" ? 0.73 : 1)),
      encoding,
      cid,
      inline: n.disposition !== "attachment" && !!cid && type.startsWith("image/"),
    });
  };
  if (root) walk(root);
  return out;
}

function defaultName(type: string, n: MessageStructureObject) {
  if (type === "message/rfc822") return `${n.envelope?.subject || "message"}.eml`;
  if (type === "text/calendar") return "invite.ics";
  const ext = type.split("/")[1]?.replace(/^x-|\+.*$/g, "");
  return ext && ext !== "octet-stream" ? `attachment.${ext}` : "attachment";
}

export function decodeTransfer(raw: Buffer, encoding: string): Buffer {
  if (encoding === "base64") return Buffer.from(raw.toString("latin1"), "base64");
  if (encoding !== "quoted-printable") return raw;
  const s = raw.toString("latin1").replace(/[ \t]+(?=\r?\n|$)/g, "").replace(/=\r?\n/g, "");
  return Buffer.from(
    s.replace(/=([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))),
    "latin1",
  );
}

export function decodeText(raw: Buffer, p: TextPart): string {
  const bytes = decodeTransfer(raw, p.encoding);
  let text: string;
  try {
    text = new TextDecoder(p.charset || "utf-8").decode(bytes);
  } catch {
    // A charset nobody has heard of.
    text = bytes.toString("utf8");
  }
  // PostgreSQL can't store NUL.
  text = text.replace(/\0/g, "").replace(/\r\n/g, "\n");
  // format=flowed (RFC 3676): a line ending with a space goes on on the next one ("-- " is the signature).
  if (p.flowed) text = text.replace(/^(?!-- $)(.*) \n(?!>)/gm, "$1 ").replace(/^ (?=[ >]|From )/gm, "");
  return text;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", euro: "€", hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", eacute: "é", egrave: "è", ecirc: "ê", agrave: "à", acirc: "â", ccedil: "ç", ocirc: "ô", ugrave: "ù", ucirc: "û", icirc: "î", iuml: "ï", zwnj: "", zwj: "", shy: "" };

export function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/\s+/g, " ")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|h[1-6]|blockquote|ul|ol|table)\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
      if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? all;
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The start of a message for the list: no quotes, links or the invisible padding newsletters add. */
export const makeSnippet = (text: string) =>
  text
    .replace(/^>.*$/gm, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);

/** Text as it's indexed and searched: no accents, no case, only words ("paul@x.fr" is paul, x and fr). */
export const searchable = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** "Re: Fwd: Hello" → "Hello". */
export const bareSubject = (s: string) => s.replace(/^\s*((re|fwd?|tr|aw|wg|sv|rif|antw)\s*(\[\d+\])?\s*:\s*)+/i, "").trim();
