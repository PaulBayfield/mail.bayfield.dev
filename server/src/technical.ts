// What a message's headers say about its journey: the servers it went through with their IPs, the
// SPF, DKIM and DMARC results, the software that wrote it.

import { isIP } from "node:net";
import { isPublic } from "./images.ts";

export interface Hop {
  from: string;
  by: string;
  ip: string;
  protocol: string;
  tls: string;
  date: string | null;
  /** Seconds since the hop before. */
  delay: number | null;
}

export interface Technical {
  /** The server that handed the message to the reader's provider: seen by the provider itself. */
  senderIp: string;
  senderHost: string;
  /** Where the message says it was written: the sender can make it up. */
  originIp: string;
  returnPath: string;
  replyTo: string;
  mailer: string;
  listId: string;
  spam: string;
  auth: { method: string; result: string; detail: string }[];
  signatures: { domain: string; selector: string; algorithm: string }[];
  /** The oldest first. */
  hops: Hop[];
}

/** The header lines in order, unfolded. */
export function parseHeaders(raw: string): [name: string, value: string][] {
  const out: [string, string][] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (/^[ \t]/.test(line)) {
      const last = out.at(-1);
      if (last) last[1] = `${last[1]} ${line.trim()}`.trim();
      continue;
    }
    const at = line.indexOf(":");
    if (at > 0) out.push([line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()]);
  }
  return out;
}

const ipsIn = (text: string) => text.split(/[\s()[\]<>,;=]+/).map((x) => x.replace(/^IPv6:/i, "")).filter((x) => isIP(x) !== 0);

export function parseReceived(value: string): Omit<Hop, "delay"> {
  const semi = value.lastIndexOf(";");
  const date = new Date(semi < 0 ? "" : value.slice(semi + 1).replace(/\([^()]*\)/g, " ").trim());
  const text = ` ${semi < 0 ? value : value.slice(0, semi)} `;
  const by = text.search(/\sby\s/i);
  const before = by < 0 ? text : text.slice(0, by);
  const after = by < 0 ? "" : text.slice(by);
  const from = /^\s*from\s+(\S+)/i.exec(before)?.[1] ?? "";
  // "from hello (real.name [1.2.3.4])": the name the receiving server looked up says more than the greeting.
  const real = /\(\s*([a-z0-9-]+(?:\.[a-z0-9-]+)+)\.?\s/i.exec(before)?.[1] ?? "";
  const ips = from ? ipsIn(before) : ipsIn(after.slice(0, 80));
  const version = /TLS\s?v?_?(1)[._]([0-3])/i.exec(text);
  return {
    from: real && isIP(real) === 0 ? real : from,
    by: /^\s*by\s+(\S+)/i.exec(after)?.[1] ?? "",
    ip: ips.find(isPublic) ?? ips[0] ?? "",
    protocol: /\swith\s+(Microsoft SMTP Server|[\w-]+)/i.exec(after)?.[1] ?? "",
    tls: version ? `TLS ${version[1]}.${version[2]}` : "",
    date: Number.isNaN(date.getTime()) ? null : date.toISOString(),
  };
}

export function technical(raw: string): Technical {
  const headers = parseHeaders(raw);
  const all = (name: string) => headers.filter(([n]) => n === name).map(([, v]) => v);
  const one = (...names: string[]) => names.map((n) => all(n)[0]).find(Boolean) ?? "";

  // Each server adds its line on top.
  const hops: Hop[] = [];
  for (const value of all("received").slice(0, 50).reverse()) {
    const hop = parseReceived(value);
    const last = hops.findLast((h) => h.date)?.date;
    hops.push({ ...hop, delay: last && hop.date ? Math.round((Date.parse(hop.date) - Date.parse(last)) / 1000) : null });
  }

  // Only what the reader's own provider wrote: the first ones, under one name. Lower ones came with the message.
  const results = all("authentication-results");
  const server = (v: string) => v.split(";")[0].trim().split(/\s/)[0].toLowerCase();
  const trusted: string[] = [];
  for (const v of results) {
    if (trusted.length && server(v) !== server(trusted[0])) break;
    trusted.push(v);
  }
  const auth: Technical["auth"] = [];
  for (const v of trusted) {
    for (const part of v.split(";")) {
      const m = /^\s*(spf|dkim|dmarc|arc|compauth|bimi)\s*=\s*(\w+)\s*(.*)$/i.exec(part);
      if (m && auth.length < 20) auth.push({ method: m[1].toUpperCase(), result: m[2].toLowerCase(), detail: m[3].trim().slice(0, 500) });
    }
  }
  const spf = one("received-spf");
  if (spf && !auth.some((a) => a.method === "SPF")) auth.unshift({ method: "SPF", result: spf.split(/\s/)[0].toLowerCase(), detail: spf.slice(spf.indexOf(" ") + 1).slice(0, 500) });

  const seen = [/client-ip=([^;\s]+)/i.exec(spf)?.[1], /sender IP is ([^\s)]+)/i.exec(trusted.join(" "))?.[1], /designates ([^\s]+) as permitted/i.exec(trusted.join(" "))?.[1]].find((x) => x && isIP(x));
  const entry = hops.findLast((h) => (seen ? h.ip === seen : h.from && h.ip && isPublic(h.ip)));
  const origin = ipsIn(one("x-originating-ip", "x-sender-ip", "x-client-ip"))[0];
  const tag = (v: string, k: string) => new RegExp(`(?:^|;)\\s*${k}\\s*=\\s*([^;\\s]+)`, "i").exec(v)?.[1] ?? "";
  return {
    senderIp: seen ?? entry?.ip ?? "",
    senderHost: entry?.from ?? "",
    originIp: origin ?? hops.find((h) => h.from && h.ip && isPublic(h.ip))?.ip ?? "",
    returnPath: one("return-path").replace(/^<|>$/g, ""),
    replyTo: one("reply-to"),
    mailer: one("x-mailer", "user-agent"),
    listId: one("list-id"),
    spam: one("x-spam-status", "x-spam-score", "x-microsoft-antispam", "x-forefront-antispam-report").slice(0, 500),
    auth,
    signatures: all("dkim-signature").slice(0, 10).map((v) => ({ domain: tag(v, "d"), selector: tag(v, "s"), algorithm: tag(v, "a") })),
    hops,
  };
}
