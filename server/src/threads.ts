// Conversations: the lists (inbox, folders, search), opening one, and acting on them.

import { Hono } from "hono";
import type postgres from "postgres";
import type { AppEnv } from "./auth.ts";
import { sql } from "./db.ts";
import { publish } from "./events.ts";
import { HttpError, bad, body, rateLimit, str } from "./http.ts";
import { faceOf } from "./faces.ts";
import { fetchImage } from "./images.ts";
import { searchable, type Parts } from "./mime.ts";
import { downloadPart, downloadSource, ensureFolder, fetchHeaders, loadBodies, searchServer, wake, type Recipients, type Role } from "./sync.ts";
import { technical } from "./technical.ts";

export const threads = new Hono<AppEnv>();

const PAGE = 50;
export const isId = (v: unknown): v is string => typeof v === "string" && /^\d{1,18}$/.test(v);
const isThreadId = (v: unknown): v is string => typeof v === "string" && /^\d{1,18}-[\w-]{1,64}$/.test(v);
const HIDDEN: Role[] = ["junk", "trash"];
type Fragment = postgres.Fragment;

/** The user's folders, by what a list needs them for. */
const foldersOf = (userId: string, accountId?: string) =>
  sql<{ id: string; accountId: string; role: Role | null }[]>`
    SELECT f.id, f.account_id, f.role FROM folders f JOIN accounts a ON a.id = f.account_id
    WHERE a.user_id = ${userId} ${accountId ? sql`AND a.id = ${accountId}` : sql``}`;

/** "from:ada has:attachment lease" → conditions on a message (its table alias is `m`). */
function parseSearch(q: string): (m: string) => Fragment {
  const conditions: ((m: string) => Fragment)[] = [];
  const words: string[] = [];
  const like = (v: string) => `%${v.replace(/[\\%_]/g, "\\$&")}%`;
  for (const [, key, quoted, plain, word] of q.matchAll(/(?:(from|to|subject|has|is|before|after):)(?:"([^"]*)"|(\S+))|("[^"]*"|\S+)/gi)) {
    const value = quoted ?? plain ?? "";
    switch (key?.toLowerCase()) {
      case "from": conditions.push((m) => sql`(${sql(m)}.from_address ILIKE ${like(value)} OR ${sql(m)}.from_name ILIKE ${like(value)})`); break;
      case "to": conditions.push((m) => sql`${sql(m)}.recipients::text ILIKE ${like(value)}`); break;
      case "subject": conditions.push((m) => sql`${sql(m)}.subject ILIKE ${like(value)}`); break;
      case "has": conditions.push((m) => sql`${sql(m)}.has_attachments`); break;
      case "is":
        if (/^unread$/i.test(value)) conditions.push((m) => sql`NOT ${sql(m)}.seen`);
        else if (/^starred$/i.test(value)) conditions.push((m) => sql`${sql(m)}.flagged`);
        break;
      case "before":
      case "after": {
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) break;
        conditions.push((m) => (key!.toLowerCase() === "before" ? sql`${sql(m)}.date < ${date}` : sql`${sql(m)}.date >= ${date}`));
        break;
      }
      default: words.push(...searchable(word ?? "").split(" ").filter(Boolean));
    }
  }
  // Every word, the end of each left open: results as you type.
  if (words.length) {
    const query = words.slice(0, 20).map((w) => `${w}:*`).join(" & ");
    conditions.push((m) => sql`${sql(m)}.search @@ to_tsquery('simple', ${query})`);
  }
  return (m) => conditions.reduce((all, c) => sql`${all} AND ${c(m)}`, sql`true`);
}

interface Summary {
  threadId: string;
  accountId: string;
  subject: string;
  snippet: string;
  date: Date;
  id: string;
  count: number;
  unread: boolean;
  flagged: boolean;
  hasAttachments: boolean;
  fromNames: string[];
  fromAddresses: string[];
  recipients: Recipients;
}

threads.get("/threads", async (c) => {
  const userId = c.get("user").id;
  const { view = "inbox", folder, account, unread, cursor, server, starred, files, direct, from, since } = c.req.query();
  const q = str(c.req.query("q"), 300);
  if ((folder && !isId(folder)) || (account && !isId(account))) throw bad();
  const folders = await foldersOf(userId, account);
  const pick = (test: (f: (typeof folders)[number]) => boolean) => folders.filter(test).map((f) => f.id);
  const visible = pick((f) => !HIDDEN.includes(f.role!) && f.role !== "drafts");

  let ids: string[];
  let extra: (m: string) => Fragment = () => sql`true`;
  if (q) {
    ids = visible;
    extra = parseSearch(q);
    if (server === "1") {
      rateLimit(c, "server-search", 30, 60_000);
      const accounts = [...new Set(folders.map((f) => f.accountId))];
      const found = (await Promise.all(accounts.map((a) => searchServer(a, q).catch(() => [])))).flat();
      const local = extra;
      extra = (m) => sql`(${sql(m)}.id = ANY(${found}) OR (${local(m)}))`;
    }
  } else if (folder) ids = pick((f) => f.id === folder);
  else if (view === "starred") {
    ids = visible;
    extra = (m) => sql`${sql(m)}.flagged`;
  } else if (view === "all") ids = visible;
  else if (view === "inbox" || view === "sent" || view === "junk" || view === "trash") ids = pick((f) => f.role === view);
  else throw bad();

  const start = since ? new Date(since) : null;
  if ((start && Number.isNaN(start.getTime())) || (from && !["known", "news", "nonews"].includes(from))) throw bad();
  // Each one narrows the others (src/lib/filters.ts).
  const filters = (m: string) => sql`
    ${unread === "1" ? sql`AND NOT ${sql(m)}.seen` : sql``}
    ${starred === "1" ? sql`AND ${sql(m)}.flagged` : sql``}
    ${files === "1" ? sql`AND ${sql(m)}.has_attachments` : sql``}
    ${start ? sql`AND ${sql(m)}.date >= ${start}` : sql``}
    ${from === "news" ? sql`AND ${sql(m)}.unsubscribe <> ''` : from === "nonews" ? sql`AND ${sql(m)}.unsubscribe = ''` : sql``}
    ${from === "known" ? sql`AND EXISTS (SELECT 1 FROM contacts k WHERE k.user_id = ${userId} AND k.address = ${sql(m)}.from_address AND k.sent > 0)` : sql``}
    ${direct === "1" ? sql`AND EXISTS (SELECT 1 FROM accounts o, jsonb_array_elements(coalesce(${sql(m)}.recipients->'to', '[]')) r WHERE o.id = ${sql(m)}.account_id AND lower(r->>'address') = lower(o.email))` : sql``}`;

  const scope = (m: string) => sql`${sql(m)}.folder_id = ANY(${ids}) AND NOT ${sql(m)}.removed AND ${extra(m)} ${filters(m)}`;
  const [at, atId] = (cursor ?? "").split("_");
  const after = cursor && isId(atId) && !Number.isNaN(Number(at)) ? sql`AND (m.date, m.id) < (${new Date(Number(at))}, ${atId})` : sql``;
  const hidden = folders.filter((f) => HIDDEN.includes(f.role!)).map((f) => f.id);

  // The latest message of each conversation in this list, then what its whole conversation holds.
  const rows = await sql<Summary[]>`
    SELECT p.*, t.* FROM (
      SELECT m.id, m.thread_id, m.account_id, m.subject, m.snippet, m.date, m.recipients, m.folder_id = ANY(${hidden}) AS hidden FROM messages m
      WHERE ${scope("m")} ${after}
        AND NOT EXISTS (SELECT 1 FROM messages n WHERE n.thread_id = m.thread_id AND ${scope("n")} AND (n.date, n.id) > (m.date, m.id))
      ORDER BY m.date DESC, m.id DESC LIMIT ${PAGE + 1}
    ) p JOIN LATERAL (
      SELECT count(DISTINCT x.message_id)::int AS count, bool_or(NOT x.seen) AS unread, bool_or(x.flagged) AS flagged, bool_or(x.has_attachments) AS has_attachments,
        array_agg(x.from_name ORDER BY x.date) AS from_names, array_agg(x.from_address ORDER BY x.date) AS from_addresses
      FROM messages x WHERE x.thread_id = p.thread_id AND NOT x.removed AND (x.folder_id = ANY(${hidden})) = p.hidden
    ) t ON true
    ORDER BY p.date DESC, p.id DESC`;
  const page = rows.slice(0, PAGE);
  const last = page.at(-1);
  return c.json({
    threads: page.map(({ fromNames, fromAddresses, recipients, ...t }) => {
      const people = new Map<string, string>();
      fromAddresses.forEach((a, i) => people.set(a, fromNames[i] || people.get(a) || ""));
      return { ...t, hidden: undefined, people: [...people].slice(0, 20).map(([address, name]) => ({ address, name })), to: (recipients.to ?? []).slice(0, 5) };
    }),
    next: rows.length > PAGE && last ? `${last.date.getTime()}_${last.id}` : null,
  });
});

interface MessageRow {
  id: string;
  accountId: string;
  threadId: string;
  folderId: string;
  remoteFolderId: string;
  uid: string | null;
  messageId: string;
  subject: string;
  fromName: string;
  fromAddress: string;
  recipients: Recipients;
  date: Date;
  seen: boolean;
  flagged: boolean;
  parts: Parts;
  unsubscribe: string;
  bodyText: string;
  bodyHtml: string;
  bodyLoaded: boolean;
  snippet: string;
  role: Role | null;
  folderName: string;
  showImages: boolean;
}

threads.get("/threads/:id", async (c) => {
  const userId = c.get("user").id;
  const id = c.req.param("id");
  if (!isThreadId(id)) throw bad();
  const load = () => sql<MessageRow[]>`
    SELECT m.id, m.account_id, m.thread_id, m.folder_id, m.message_id, m.subject, m.from_name, m.from_address, m.recipients, m.date, m.seen, m.flagged,
      m.parts, m.unsubscribe, m.body_text, m.body_html, m.body_loaded, m.snippet, f.role, f.name AS folder_name, coalesce(k.show_images, false) AS show_images
    FROM messages m JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id
    LEFT JOIN contacts k ON k.user_id = a.user_id AND k.address = m.from_address
    WHERE m.thread_id = ${id} AND a.user_id = ${userId} AND NOT m.removed ORDER BY m.date, m.id`;
  let rows = [...(await load())];
  if (!rows.length) throw new HttpError(404, "This conversation is gone");
  let error: string | undefined;
  const missing = rows.filter((r) => !r.bodyLoaded);
  if (missing.length) {
    try {
      await loadBodies(rows[0].accountId, missing.map((r) => r.id));
      rows = [...(await load())];
    } catch (e) {
      // The headers are here: show them, and why the text isn't.
      error = (e as Error).message;
    }
  }
  // Out of the trash, what was thrown away isn't shown; from the trash, only that.
  const hidden = (r: MessageRow) => HIDDEN.includes(r.role!);
  const fromTrash = c.req.query("hidden") === "1";
  const kept = rows.filter((r) => hidden(r) === fromTrash);
  if (kept.length) rows = kept;

  // The same message can be in several folders (Gmail): shown once, saying where.
  const byMessage = Map.groupBy(rows, (r) => r.messageId);
  const messages = [...byMessage.values()].map((copies) => {
    const best = copies.find((r) => r.role === "inbox") ?? copies.find((r) => r.role !== "all") ?? copies[0];
    const { parts, role, folderName, remoteFolderId: _r, uid: _u, messageId: _m, ...m } = best;
    return {
      ...m,
      attachments: (parts.attachments ?? []).map(({ part, name, type, size, cid, inline }) => ({ part, name, type, size, cid, inline })),
      folders: copies.filter((r) => r.role !== "all" || copies.length === 1).map((r) => ({ id: r.folderId, name: r.folderName, role: r.role })),
    };
  });
  return c.json({ id, accountId: rows[0].accountId, subject: rows[0].subject, messages, error });
});

async function getMessage(id: string, userId: string) {
  if (!isId(id)) throw bad();
  const [m] = await sql<MessageRow[]>`SELECT m.* FROM messages m JOIN accounts a ON a.id = m.account_id WHERE m.id = ${id} AND a.user_id = ${userId}`;
  if (!m) throw new HttpError(404, "This message is gone");
  return m;
}

/** An attachment, or a picture inside the text. */
threads.get("/messages/:id/parts/:part", async (c) => {
  const m = await getMessage(c.req.param("id"), c.get("user").id);
  const a = (m.parts.attachments ?? []).find((x) => x.part === c.req.param("part"));
  if (!a) throw new HttpError(404, "This attachment doesn't exist");
  const data = await downloadPart(m, a).catch((e) => {
    throw new HttpError(503, (e as Error).message);
  });
  // Only pictures are ever shown in place; anything else a sender chose is a download.
  const picture = c.req.query("download") !== "1" && /^image\/(png|jpe?g|gif|webp|avif|bmp)$/.test(a.type);
  return c.body(new Uint8Array(data), 200, {
    "Content-Type": picture ? a.type : "application/octet-stream",
    "Content-Disposition": `${picture ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(a.name).replace(/['()*]/g, (x) => `%${x.charCodeAt(0).toString(16)}`)}`,
    "Cache-Control": "private, max-age=86400",
  });
});

const unavailable = (e: unknown) => {
  throw new HttpError(503, (e as Error).message);
};

/** Its journey, the checks on its sender and its raw headers: read from the mail server each time, not kept. */
threads.get("/messages/:id/technical", async (c) => {
  rateLimit(c, "technical", 120, 60_000);
  const m = await getMessage(c.req.param("id"), c.get("user").id);
  const found = await fetchHeaders(m).catch(unavailable);
  const headers = found.headers?.toString("utf8").trim() ?? "";
  return c.json({
    ...technical(headers),
    messageId: m.messageId,
    folder: found.path,
    uid: String(found.uid),
    internalDate: found.internalDate ? new Date(found.internalDate) : null,
    size: found.size ?? 0,
    flags: [...(found.flags ?? [])],
    labels: [...(found.labels ?? [])],
    headers: headers.slice(0, 500_000),
  });
});

/** The original message, as a .eml file. */
threads.get("/messages/:id/source", async (c) => {
  rateLimit(c, "source", 60, 60_000);
  const m = await getMessage(c.req.param("id"), c.get("user").id);
  const data = await downloadSource(m).catch(unavailable);
  return c.body(new Uint8Array(data), 200, { "Content-Type": "application/octet-stream", "Content-Disposition": 'attachment; filename="message.eml"', "Cache-Control": "no-store" });
});

/** A picture the sender hosts, once the user wants to see them. */
threads.get("/image", async (c) => {
  rateLimit(c, "images", 1500, 10 * 60_000);
  const { type, data } = await fetchImage(str(c.req.query("u"), 4000));
  return c.body(new Uint8Array(data), 200, { "Content-Type": type, "Cache-Control": "private, max-age=604800" });
});

/** Someone's picture. Looking one up can take a while: then it's there the next time. */
threads.get("/face", async (c) => {
  rateLimit(c, "faces", 3000, 10 * 60_000);
  const address = str(c.req.query("a"), 320).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(address)) throw bad();
  const face = await Promise.race([faceOf(address, c.get("user").id), new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
  if (!face) return c.body(null, 204, { "Cache-Control": "no-store" });
  if (!face.data) return c.body(null, 204, { "Cache-Control": "private, max-age=3600" });
  return c.body(new Uint8Array(face.data), 200, { "Content-Type": face.type, "Cache-Control": "private, max-age=604800" });
});

threads.put("/senders/images", async (c) => {
  const b = await body(c);
  const address = str(b.address, 320).toLowerCase();
  if (!address.includes("@")) throw bad();
  await sql`
    INSERT INTO contacts (user_id, address, last_at, show_images) VALUES (${c.get("user").id}, ${address}, now(), ${b.show === true})
    ON CONFLICT (user_id, address) DO UPDATE SET show_images = excluded.show_images`;
  return c.json({ ok: true });
});

// --- Acting on conversations ---

const ACTIONS = ["archive", "trash", "junk", "inbox", "move", "read", "unread", "star", "unstar", "delete"] as const;

/**
 * Changes what the user sees at once and wakes the sync, which tells the mail server. Answers with
 * how the messages were before, for Undo.
 */
threads.post("/threads/actions", async (c) => {
  const userId = c.get("user").id;
  const b = await body(c);
  const action = ACTIONS.find((a) => a === b.action);
  const ids = Array.isArray(b.threads) ? b.threads.filter(isThreadId).slice(0, 500) : [];
  if (!action || !ids.length) throw bad();
  const from = isId(b.from) ? b.from : null;

  interface Target {
    id: string;
    threadId: string;
    accountId: string;
    folderId: string;
    messageId: string;
    seen: boolean;
    flagged: boolean;
    date: Date;
    role: Role | null;
    provider: string;
  }
  const rows = await sql<Target[]>`
    SELECT m.id, m.thread_id, m.account_id, m.folder_id, m.message_id, m.seen, m.flagged, m.date, f.role, a.provider
    FROM messages m JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id
    WHERE m.thread_id = ANY(${ids}) AND a.user_id = ${userId} AND NOT m.removed`;
  const hidden = (r: Target) => HIDDEN.includes(r.role!);
  /** Every copy of the last message of each conversation. */
  const latest = () =>
    [...Map.groupBy(rows.filter((r) => !hidden(r) || rows.every(hidden)), (r) => r.threadId).values()].flatMap((list) => {
      const last = list.reduce((x, y) => (y.date > x.date ? y : x));
      return list.filter((r) => r.messageId === last.messageId);
    });
  /** What leaves this list: the folder's messages, or everything received. */
  const here = () => {
    const inFolder = rows.filter((r) => (from ? r.folderId === from : r.role === "inbox"));
    return inFolder.length ? inFolder : rows.filter((r) => r.role !== "sent" && r.role !== "drafts" && !hidden(r));
  };

  let changed: Target[] = [];
  const flag = async (list: Target[], patch: { seen?: boolean; flagged?: boolean }) => {
    changed = list.filter((r) => (patch.seen !== undefined ? r.seen !== patch.seen : r.flagged !== patch.flagged));
    if (changed.length) await sql`UPDATE messages SET ${sql(patch)}, flags_dirty = true WHERE id = ANY(${changed.map((r) => r.id)})`;
  };
  const move = async (list: Target[], target: (accountId: string) => Promise<string>) => {
    for (const [accountId, mine] of Map.groupBy(list, (r) => r.accountId)) {
      const to = await target(accountId);
      const moving = mine.filter((r) => r.folderId !== to);
      if (moving.length) await sql`UPDATE messages SET folder_id = ${to} WHERE id = ANY(${moving.map((r) => r.id)})`;
      changed.push(...moving);
    }
  };

  switch (action) {
    case "read": await flag(rows, { seen: true }); break;
    case "unread": await flag(latest(), { seen: false }); break;
    case "star": await flag(latest(), { flagged: true }); break;
    case "unstar": await flag(rows, { flagged: false }); break;
    case "archive": await move(here(), (a) => ensureFolder(a, "archive")); break;
    // The whole conversation; what the user wrote stays in Sent, except on Gmail, where both are one.
    case "trash": await move(rows.filter((r) => r.role !== "trash" && (r.role !== "sent" || r.provider === "google")), (a) => ensureFolder(a, "trash")); break;
    case "junk": await move(rows.filter((r) => !hidden(r) && r.role !== "sent" && r.role !== "drafts"), (a) => ensureFolder(a, "junk")); break;
    case "inbox":
    case "move": {
      const list = rows.some(hidden) && (!from || rows.some((r) => r.folderId === from && hidden(r))) ? rows.filter(hidden) : here();
      await move(list, async (accountId) => {
        const [f] = action === "inbox"
          ? await sql<{ id: string }[]>`SELECT id FROM folders WHERE account_id = ${accountId} AND role = 'inbox'`
          : await sql<{ id: string }[]>`SELECT id FROM folders WHERE account_id = ${accountId} AND id = ${isId(b.to) ? b.to : "0"}`;
        if (!f) throw bad("Conversations can only move within their own account");
        return f.id;
      });
      break;
    }
    case "delete": {
      // For good: only from the trash or spam.
      changed = rows.filter(hidden);
      if (changed.length) await sql`UPDATE messages SET removed = true WHERE id = ANY(${changed.map((r) => r.id)})`;
      break;
    }
  }
  for (const accountId of new Set(changed.map((r) => r.accountId))) wake(accountId, "push");
  publish(userId, { type: "changed" });
  return c.json({ undo: action === "delete" ? [] : changed.map((r) => ({ id: r.id, folderId: r.folderId, seen: r.seen, flagged: r.flagged })) });
});

/** Everything unread in a folder, read. */
threads.post("/folders/:id/read", async (c) => {
  const userId = c.get("user").id;
  const id = c.req.param("id");
  if (!isId(id)) throw bad();
  const rows = await sql<{ id: string; folderId: string; flagged: boolean; accountId: string }[]>`
    UPDATE messages m SET seen = true, flags_dirty = true FROM folders f JOIN accounts a ON a.id = f.account_id
    WHERE m.folder_id = f.id AND f.id = ${id} AND a.user_id = ${userId} AND NOT m.seen AND NOT m.removed
    RETURNING m.id, m.folder_id, m.flagged, m.account_id`;
  if (rows.length) wake(rows[0].accountId, "push");
  publish(userId, { type: "changed" });
  // Undo takes 5000 at most: past that, there's none rather than half of one.
  return c.json({ count: rows.length, undo: rows.length > 5000 ? [] : rows.map((r) => ({ id: r.id, folderId: r.folderId, seen: false, flagged: r.flagged })) });
});

/** Puts messages back as an action found them. */
threads.post("/threads/undo", async (c) => {
  const userId = c.get("user").id;
  const { undo } = await body(c);
  if (!Array.isArray(undo) || undo.length > 5000) throw bad();
  const accounts = new Set<string>();
  for (const u of undo as Record<string, unknown>[]) {
    if (!isId(u?.id) || !isId(u.folderId)) throw bad();
    const [m] = await sql<{ accountId: string }[]>`
      UPDATE messages m SET folder_id = f.id, seen = ${u.seen === true}, flagged = ${u.flagged === true},
        flags_dirty = m.flags_dirty OR m.seen <> ${u.seen === true} OR m.flagged <> ${u.flagged === true}
      FROM folders f JOIN accounts a ON a.id = f.account_id
      WHERE m.id = ${u.id} AND f.id = ${u.folderId} AND a.user_id = ${userId} AND m.account_id = f.account_id
      RETURNING m.account_id`;
    if (m) accounts.add(m.accountId);
  }
  for (const a of accounts) wake(a, "push");
  publish(userId, { type: "changed" });
  return c.json({ ok: true });
});
