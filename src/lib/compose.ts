// The first version of a message being written: who it goes to, its subject, and what it quotes.

import { bareSubject } from "./subject";
import type { Account, Address, Message } from "./api";
import { escapeHtml, quotable } from "./mailHtml";
import type { F, T } from "./settings";

export interface Content {
  accountId: string;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  bodyHtml: string;
  quoteHtml: string;
  mode: "new" | "reply" | "forward";
  sourceId: string | null;
}

export const signatureHtml = (a: Account | undefined) => (a?.signature.trim() ? `<div class="signature">-- <br>${escapeHtml(a.signature.trim()).replace(/\n/g, "<br>")}</div>` : "");
/** An empty line to write on, then the signature. */
export const blankBody = (a: Account | undefined) => `<div><br></div>${signatureHtml(a) && `<div><br></div>${signatureHtml(a)}`}`;

const full = (a: Address) => (a.name ? `${escapeHtml(a.name)} &lt;${escapeHtml(a.address)}&gt;` : escapeHtml(a.address));

export function answer(kind: "reply" | "replyAll" | "forward", m: Message, account: Account | undefined, isMe: (address: string) => boolean, t: T, f: F): Content {
  const from = { name: m.fromName, address: m.fromAddress };
  const { to = [], cc = [], replyTo = [] } = m.recipients;
  const mine = isMe(m.fromAddress);
  const base = { accountId: m.accountId, bcc: [], bodyHtml: blankBody(account), sourceId: m.id };

  if (kind === "forward") {
    const head = [[t("from"), full(from)], [t("date"), escapeHtml(f.fullDate(m.date))], [t("subject"), escapeHtml(m.subject)], [t("to"), to.map(full).join(", ")]];
    return {
      ...base,
      to: [],
      cc: [],
      subject: `Fwd: ${bareSubject(m.subject)}`,
      mode: "forward",
      quoteHtml: `<br><div class="gmail_quote"><div>---------- ${t("forwarded")} ----------<br>${head.map(([k, v]) => `${k}: ${v}`).join("<br>")}</div><br>${quotable(m, true)}</div>`,
    };
  }

  // Following up on one's own message goes to the same people again.
  const first = mine ? to : replyTo.length ? replyTo : [from];
  const seen = new Set(first.map((a) => a.address));
  const others = kind === "replyAll" ? [...(mine ? [] : to), ...cc].filter((a) => !isMe(a.address) && !seen.has(a.address) && seen.add(a.address)) : [];
  return {
    ...base,
    to: first,
    cc: others,
    subject: `Re: ${bareSubject(m.subject)}`,
    mode: "reply",
    quoteHtml: `<br><div class="gmail_quote"><div>${t("onDate", { date: escapeHtml(f.fullDate(m.date)), who: full(from) })}</div><blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${quotable(m, false)}</blockquote></div>`,
  };
}

/** "Ada Lovelace <ada@x.org>, tom@y.org" → addresses. */
export function parseAddresses(text: string): Address[] {
  return text
    .split(/[,;\n](?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = /^(.*?)<([^<>]+)>$/.exec(s);
      return m ? { name: m[1].trim().replace(/^"|"$/g, ""), address: m[2].trim() } : { name: "", address: s };
    });
}

export function parseMailto(href: string): { to: Address[]; subject?: string; body?: string } {
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  const [to, query = ""] = href.replace(/^mailto:/i, "").split("?");
  const fields = new Map(query.split("&").map((p) => [p.split("=")[0].toLowerCase(), decode(p.slice(p.indexOf("=") + 1))]));
  return { to: parseAddresses(decode(to)), subject: fields.get("subject"), body: fields.get("body") };
}

export const isEmail = (s: string) => /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+$/.test(s);
