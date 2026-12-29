// Pictures in mail, fetched by this server: the sender sees its address, never the reader's, and
// no cookies. Only once the user asked for them (see src/components/MailBody.tsx).

import { lookup } from "node:dns";
import { get as httpGet, type ClientRequest, type IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { HttpError, bad } from "./http.ts";

const MAX_BYTES = 10 * 1024 * 1024;
/** Raster formats only: an SVG can hold scripts. */
const TYPES = /^image\/(png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)$/;

// A mail must not make this server talk to its own network.
const blocked = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) blocked.addSubnet(net, bits, "ipv4");

export function isPublic(ip: string): boolean {
  if (isIP(ip) === 4) return !blocked.check(ip, "ipv4");
  // Global unicast (2000::/3), without the ranges that wrap an IPv4 address (6to4, Teredo).
  return isIP(ip) === 6 && /^[23]/.test(ip) && !/^2002:/i.test(ip) && !/^2001:0*:/i.test(ip) && !ip.startsWith("2001::");
}

/** Resolves a name to public addresses only. The connection uses this very answer, so it can't change in between. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    const ok = addresses.filter((a) => isPublic(a.address));
    if (!ok.length) return callback(Object.assign(new Error("Not a public address"), { code: "EBLOCKED" }), "", 0);
    if (options.all) (callback as unknown as (e: null, a: typeof ok) => void)(null, ok);
    else callback(null, ok[0].address, ok[0].family);
  });
};

function request(url: URL, timeout: number): Promise<IncomingMessage> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if ((url.protocol !== "https:" && url.protocol !== "http:") || (isIP(host) && !isPublic(host))) throw bad("This picture can't be loaded");
  return new Promise((resolve, reject) => {
    const get = url.protocol === "https:" ? httpsGet : httpGet;
    get(url, { lookup: publicLookup, timeout, headers: { "User-Agent": "Mozilla/5.0 (compatible; MailImageProxy)", Accept: "image/*,text/html;q=0.5" } }, resolve)
      .on("timeout", function (this: ClientRequest) {
        this.destroy(new Error("Timed out"));
      })
      .on("error", reject);
  });
}

/** Something small from the internet, of an expected type, never from this server's own network. */
export async function download(address: string, types: RegExp, max: number, timeout = 15_000): Promise<{ type: string; data: Buffer; url: string }> {
  try {
    let url = new URL(address);
    for (let hops = 0; hops < 5; hops++) {
      const res = await request(url, timeout);
      // However slowly it comes.
      const late = setTimeout(() => res.destroy(new Error("Timed out")), timeout * 2);
      try {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.destroy();
          url = new URL(res.headers.location, url);
          continue;
        }
        const type = (res.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
        if (res.statusCode !== 200 || !types.test(type)) {
          res.destroy();
          break;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of res as AsyncIterable<Buffer>) {
          size += chunk.length;
          if (size > max) break;
          chunks.push(chunk);
        }
        if (size > max) break;
        return { type, data: Buffer.concat(chunks), url: url.href };
      } finally {
        clearTimeout(late);
      }
    }
  } catch (e) {
    if (e instanceof HttpError) throw e;
  }
  throw new HttpError(404, "This picture can't be loaded");
}

export const fetchImage = (address: string, max = MAX_BYTES, timeout?: number) => download(address, TYPES, max, timeout);
