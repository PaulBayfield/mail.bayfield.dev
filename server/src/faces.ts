// Pictures for the people and companies who write: their Google photo when one of the user's accounts
// knows them (photos.ts), their Gravatar, else their company's icon (from its
// own website). Looked up by this server and kept, so a sender can't tell when a mail is read; Gravatar
// gets a hash of the address.

import { sha256 } from "./crypto.ts";
import { sql } from "./db.ts";
import { download, fetchImage } from "./images.ts";
import { googlePhoto } from "./photos.ts";

/** Mail providers: their icon says nothing about who writes. */
const PROVIDERS = /^((gmail|googlemail|icloud|me|mac|aol|fastmail|hey|proton|protonmail|pm|zoho|mail|web|t-online|laposte|free|orange|wanadoo|sfr|bbox|neuf)\.(com|me|ch|net|fr|de|fm|ru)|(outlook|hotmail|live|msn|yahoo|ymail|gmx|yandex)\.[a-z.]+)$/;

/** The company's own domain: "mail.notifications.example.co.uk" → "example.co.uk". */
export function companyDomain(address: string): string | null {
  const domain = address.split("@").at(-1)!.toLowerCase();
  if (!/^([a-z0-9-]+\.)+[a-z][a-z0-9-]+$/.test(domain) || PROVIDERS.test(domain)) return null;
  const labels = domain.split(".");
  const own = labels.slice(/\.(co|com|org|net|ac|gov|edu|gouv|asso)\.[a-z]{2}$/.test(domain) ? -3 : -2).join(".");
  return PROVIDERS.test(own) ? null : own;
}

/** The icons a page declares, the best first: for phones, then the largest. */
export function iconsOf(html: string, page: string): string[] {
  const found: { url: string; score: number }[] = [];
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const get = (name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)?.slice(1).find((x) => x !== undefined) ?? "";
    const rel = get("rel").toLowerCase();
    const href = get("href").replaceAll("&amp;", "&");
    if (!/\bicon\b|apple-touch-icon/.test(rel) || /mask-icon/.test(rel) || !href || /\.svg(\?|$)/i.test(href) || /svg/i.test(get("type"))) continue;
    const size = Number(/^(\d+)x/i.exec(get("sizes"))?.[1] ?? 0);
    if (URL.canParse(href, page)) found.push({ url: new URL(href, page).href, score: rel.includes("apple") ? 1000 : Math.min(size, 512) });
  }
  return found.sort((a, b) => b.score - a.score).map((x) => x.url).slice(0, 3);
}

interface Face {
  type: string;
  data: Buffer | null;
}
const NONE: Face = { type: "", data: null };

const first = async (urls: string[]): Promise<Face | null> => {
  for (const url of urls) {
    const found = await fetchImage(url, 512 * 1024, 5000).catch(() => null);
    if (found && found.data.length > 70) return found;
  }
  return null;
};

async function companyIcon(domain: string): Promise<Face> {
  for (const host of [domain, `www.${domain}`]) {
    const page = await download(`https://${host}/`, /^text\/html$/, 2 * 1024 * 1024, 5000).catch(() => null);
    if (!page) continue;
    const found = await first([...iconsOf(page.data.toString("utf8"), page.url), `https://${host}/apple-touch-icon.png`, `https://${host}/favicon.ico`]);
    if (found) return found;
  }
  return (await first([`https://${domain}/favicon.ico`])) ?? NONE;
}

const pending = new Map<string, Promise<Face>>();
let running = 0;
const waiting: (() => void)[] = [];

/** From the database, or looked up: found ones are kept a month, missing ones asked again after a week. */
async function kept(key: string, look: () => Promise<Face>): Promise<Face> {
  const [row] = await sql<Face[]>`
    SELECT type, data FROM faces WHERE key = ${key} AND fetched_at > now() - CASE WHEN data IS NULL THEN interval '7 days' ELSE interval '30 days' END`;
  if (row) return row;
  let p = pending.get(key);
  if (!p) {
    p = (async () => {
      if (running >= 6) await new Promise<void>((r) => waiting.push(r));
      running++;
      try {
        const face = await look().catch(() => NONE);
        await sql`INSERT INTO faces (key, type, data) VALUES (${key}, ${face.type}, ${face.data}) ON CONFLICT (key) DO UPDATE SET type = excluded.type, data = excluded.data, fetched_at = now()`;
        return face;
      } finally {
        running--;
        waiting.shift()?.();
      }
    })().finally(() => pending.delete(key));
    pending.set(key, p);
  }
  return p;
}

export async function faceOf(address: string, userId: string): Promise<Face> {
  const hash = sha256(address);
  const photo = await googlePhoto(address, userId);
  if (photo) {
    const face = await kept(`photo:${sha256(photo)}`, async () => (await first([photo])) ?? NONE);
    if (face.data) return face;
  }
  const own = await kept(`person:${hash}`, async () => (await first([`https://gravatar.com/avatar/${hash}?s=160&d=404`])) ?? NONE);
  if (own.data) return own;
  const domain = companyDomain(address);
  return domain ? kept(`domain:${domain}`, () => companyIcon(domain)) : NONE;
}
