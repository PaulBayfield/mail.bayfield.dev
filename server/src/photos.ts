// The Google photos of the people a Gmail account knows (its contacts, and those it has written to),
// through the People API. Only addresses and photo links are kept, for this account's owner alone.

import type { Account } from "./accounts.ts";
import { sql } from "./db.ts";
import { publish } from "./events.ts";

/** denied: the permission wasn't given (or the account was connected before it was asked). disabled: the People API is off. */
export type PhotosState = "" | "ok" | "denied" | "disabled";

interface Person {
  emailAddresses?: { value?: string }[];
  photos?: { url?: string; default?: boolean }[];
}

const API = "https://people.googleapis.com/v1";
const LISTS = [
  { url: `${API}/people/me?personFields=emailAddresses,photos`, key: "" },
  // The contacts come last: a photo the user chose for someone wins.
  { url: `${API}/otherContacts?readMask=emailAddresses,photos&sources=READ_SOURCE_TYPE_CONTACT&sources=READ_SOURCE_TYPE_PROFILE&pageSize=1000`, key: "otherContacts" },
  { url: `${API}/people/me/connections?personFields=emailAddresses,photos&pageSize=1000`, key: "connections" },
];

/** Every address with a photo of its own: Google's coloured initials aren't one. */
export function photosOf(people: Person[], into = new Map<string, string>()) {
  for (const p of people) {
    const url = p.photos?.find((x) => x.url && !x.default)?.url;
    if (!url || !/^https:\/\/[a-z0-9.-]+\.(googleusercontent|ggpht)\.com\//i.test(url)) continue;
    for (const e of p.emailAddresses ?? []) if (e.value?.includes("@")) into.set(e.value.trim().toLowerCase(), url);
  }
  return into;
}

async function get(url: string, token: string) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok) return { json, refused: null };
  if (res.status === 403 || res.status === 401) return { json, refused: /SERVICE_DISABLED|accessNotConfigured/.test(JSON.stringify(json)) ? ("disabled" as const) : ("denied" as const) };
  throw new Error(`The People API answered ${res.status}`);
}

export async function collect(token: string): Promise<{ state: PhotosState; photos: Map<string, string> }> {
  const photos = new Map<string, string>();
  let state: PhotosState = "ok";
  for (const { url, key } of LISTS) {
    let page = "";
    // 20 000 people at most.
    for (let i = 0; i < 20; i++) {
      const { json, refused } = await get(page ? `${url}&pageToken=${encodeURIComponent(page)}` : url, token);
      if (refused) {
        // One list refused doesn't lose the other.
        state = refused;
        break;
      }
      photosOf(key ? ((json[key] as Person[] | undefined) ?? []) : [json as Person], photos);
      page = typeof json.nextPageToken === "string" ? json.nextPageToken : "";
      if (!page) break;
    }
  }
  return { state, photos };
}

const checked = new Map<string, number>();

/** Once a day, or an hour after a refusal; at once for an account that was just connected. */
export async function syncPhotos(account: Account, token: string) {
  const wait = account.photos === "ok" ? 24 * 60 * 60_000 : 60 * 60_000;
  if (account.photos !== "" && Date.now() - (checked.get(account.id) ?? 0) < wait) return;
  checked.set(account.id, Date.now());
  const { state, photos } = await collect(token);
  const rows = [...photos].map(([address, url]) => ({ accountId: account.id, address, url }));
  await sql.begin(async (tx) => {
    // What couldn't be read this time stays as it was.
    if (state === "ok") await tx`DELETE FROM google_photos WHERE account_id = ${account.id}`;
    for (let i = 0; i < rows.length; i += 1000) await tx`INSERT INTO google_photos ${tx(rows.slice(i, i + 1000))} ON CONFLICT (account_id, address) DO UPDATE SET url = excluded.url`;
    await tx`UPDATE accounts SET photos = ${state} WHERE id = ${account.id}`;
  });
  if (state !== account.photos) publish(account.userId, { type: "changed" });
}

/** The photo of an address, as one of this user's Google accounts knows it. */
export async function googlePhoto(address: string, userId: string): Promise<string | null> {
  const [row] = await sql<{ url: string }[]>`
    SELECT p.url FROM google_photos p JOIN accounts a ON a.id = p.account_id WHERE a.user_id = ${userId} AND p.address = ${address} ORDER BY a.position, a.id LIMIT 1`;
  return row ? `${row.url}${row.url.includes("?") ? "&" : "?"}sz=160` : null;
}
