// Keeping every account in step with its mail server, over IMAP.
//
// Each account has a worker with one connection. It pushes the user's changes (moves, flags,
// deletions), then compares each folder with the server: the UIDs that are gone are dropped, the new
// ones fetched (newest first), the flags updated. Then it downloads recent bodies, and waits on the
// inbox (IDLE) until something happens. Whatever is interrupted simply starts again: the state is in
// the database, never only in memory.
//
// Opening a message or an attachment uses a second connection, so it never waits for a long sync.

import type { FetchMessageObject, FetchQueryObject, ImapFlow, ListResponse } from "imapflow";
import { BODY_DAYS, SYNC_MINUTES } from "./config.ts";
import { credentials, getAccount, imapClient, reason, type Account } from "./accounts.ts";
import { sha256 } from "./crypto.ts";
import { sql } from "./db.ts";
import { syncPhotos } from "./photos.ts";
import { describe } from "./quantum.ts";
import { publish } from "./events.ts";
import { decodeText, decodeTransfer, htmlToText, makeSnippet, readStructure, searchable, type Parts } from "./mime.ts";
import { SignInExpired } from "./providers.ts";

export type Role = "inbox" | "sent" | "drafts" | "trash" | "junk" | "archive" | "all";

export interface Folder {
  id: string;
  accountId: string;
  path: string;
  name: string;
  role: Role | null;
  uidValidity: string | null;
  uidNext: string | null;
  highestModseq: string | null;
  serverTotal: number | null;
  serverUnseen: number | null;
}

export interface Address {
  name: string;
  address: string;
}

export interface Recipients {
  to: Address[];
  cc: Address[];
  bcc: Address[];
  replyTo: Address[];
}

const ROLES: Record<string, Role> = { "\\Inbox": "inbox", "\\Sent": "sent", "\\Drafts": "drafts", "\\Trash": "trash", "\\Junk": "junk", "\\Archive": "archive", "\\All": "all" };
/** The order folders are synced in: what the user looks at first. */
const ORDER: (Role | null)[] = ["inbox", "sent", "drafts", "archive", null, "all", "junk", "trash"];
const CHUNK = 200;
/** A text part larger than this is cut: no one reads further, and it would only slow the app. */
const MAX_TEXT = 2 * 1024 * 1024;

const isAuthError = (e: unknown) => e instanceof SignInExpired || !!(e as { authenticationFailed?: boolean }).authenticationFailed;

class Worker {
  accountId: string;
  userId: string;
  /** Asked for since the last pass: only a push, the inbox too, or every folder. */
  wants = new Set<"push" | "inbox" | "sent" | "all">(["all"]);
  stopped = false;
  private client: ImapFlow | null = null;
  private wakeUp: (() => void) | null = null;
  private failures = 0;
  private aux: ImapFlow | null = null;
  private auxQueue: Promise<unknown> = Promise.resolve();
  private auxTimer: NodeJS.Timeout | undefined;
  readonly done: Promise<void>;

  constructor(account: Account) {
    this.accountId = account.id;
    this.userId = account.userId;
    this.done = this.run();
  }

  wake(want: "push" | "inbox" | "sent" | "all") {
    this.wants.add(want);
    this.wakeUp?.();
  }

  async stop() {
    this.stopped = true;
    this.wakeUp?.();
    this.client?.close();
    this.aux?.close();
    await this.done;
  }

  private changed() {
    publish(this.userId, { type: "changed" });
  }

  /** Until something is asked for, or `ms` went by. */
  private sleep(ms: number) {
    if (this.stopped) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.wakeUp = () => {
        clearTimeout(timer);
        resolve();
      };
    }).finally(() => (this.wakeUp = null));
  }

  private async run() {
    while (!this.stopped) {
      try {
        const account = await getAccount(this.accountId);
        if (!account) return;
        await this.session(account);
      } catch (e) {
        if (this.stopped) return;
        this.failures++;
        const auth = isAuthError(e);
        console.warn(`Account ${this.accountId}: ${reason(e)}`);
        // One dropped connection is nothing to worry anyone about.
        if (auth || this.failures > 1) {
          await sql`UPDATE accounts SET status = ${auth ? "auth" : "error"}, error = ${reason(e)} WHERE id = ${this.accountId}`.catch(() => {});
          this.changed();
        }
        this.wants.add("all");
        await this.sleep(auth ? 30 * 60_000 : Math.min(5000 * 2 ** (this.failures - 1), 5 * 60_000));
      } finally {
        this.client?.close();
        this.client = null;
      }
    }
  }

  private async session(account: Account) {
    const client = imapClient(account, await credentials(account));
    this.client = client;
    client.on("close", () => this.wakeUp?.());
    const inboxEvent = (e: { path: string }) => e.path.toUpperCase() === "INBOX" && this.wake("inbox");
    client.on("exists", inboxEvent);
    client.on("expunge", inboxEvent);
    client.on("flags", inboxEvent);
    await client.connect();
    const encryption = describe((client as unknown as { socket: unknown }).socket);
    if (encryption !== account.encryption) await sql`UPDATE accounts SET encryption = ${encryption} WHERE id = ${this.accountId}`;

    let lastFull = 0;
    let rechecked = "";
    while (!this.stopped) {
      if (!client.usable) throw new Error("The connection was closed");
      const wants = this.wants;
      this.wants = new Set();
      const full = wants.has("all") || Date.now() - lastFull > SYNC_MINUTES * 60_000 - 1000;
      const folders = full ? await this.syncFolderList(client) : await this.folders();
      await this.push(client);
      for (const folder of folders) {
        if (this.stopped) return;
        if (!full && !(folder.role === "inbox" && wants.has("inbox")) && !(folder.role === "sent" && wants.has("sent"))) continue;
        await this.syncFolder(client, folder);
        if (folder.role === "inbox") await this.fillBodies(client, 200);
      }
      await this.fillBodies(client, Infinity);
      if (full) lastFull = Date.now();
      if (full && account.provider === "google") void this.photos();
      this.failures = 0;
      await sql`UPDATE accounts SET status = 'ok', error = '', synced_at = now() WHERE id = ${this.accountId}`;
      if (full) this.changed();
      if (this.wants.size) continue;
      const inbox = folders.find((f) => f.role === "inbox");
      if (inbox) {
        const opened = await client.mailboxOpen(inbox.path);
        // What changed since this pass looked is part of the opened state, and never announced.
        const [seen] = await sql<Folder[]>`SELECT * FROM folders WHERE id = ${inbox.id}`;
        const state = `${opened.uidNext}/${opened.exists}`;
        const missed = !!seen && state !== `${seen.uidNext}/${seen.serverTotal}`;
        // Once per state: a server could count differently in the two answers.
        if (this.wants.size || (missed && state !== rechecked)) {
          if (missed) rechecked = state;
          this.wants.add("inbox");
          continue;
        }
        // Right away: by itself the library waits 15 seconds. The next command ends it.
        void client.idle().catch(() => {});
      }
      await this.sleep(SYNC_MINUTES * 60_000);
    }
  }

  /** Beside the mail: whatever happens here doesn't matter to it. */
  private async photos() {
    try {
      const account = await getAccount(this.accountId);
      const auth = account && (await credentials(account));
      if (auth && "accessToken" in auth) await syncPhotos(account, auth.accessToken);
    } catch (e) {
      console.warn(`Account ${this.accountId}: contact photos: ${reason(e)}`);
    }
  }

  private folders() {
    return sql<Folder[]>`SELECT * FROM folders WHERE account_id = ${this.accountId}`.then((rows) =>
      [...rows].sort((a, b) => ORDER.indexOf(a.role) - ORDER.indexOf(b.role)),
    );
  }

  private async syncFolderList(client: ImapFlow): Promise<Folder[]> {
    const list = (await client.list()).filter((f) => !f.flags.has("\\Noselect") && !f.flags.has("\\NonExistent"));
    // Gmail's "Important" and "Starred" are views of All Mail, not folders.
    const real = list.filter((f) => !f.flags.has("\\Important") && f.specialUse !== "\\Flagged" && f.specialUse !== "\\Important");
    const taken = new Set<Role>();
    const roles = new Map<ListResponse, Role>();
    // A role the server declares wins over one guessed from the folder's name.
    for (const f of [...real].sort((a, b) => Number(a.specialUseSource === "name") - Number(b.specialUseSource === "name"))) {
      const role = f.path.toUpperCase() === "INBOX" ? "inbox" : ROLES[f.specialUse ?? ""];
      if (role && !taken.has(role)) {
        taken.add(role);
        roles.set(f, role);
      }
    }
    const before = await this.folders();
    for (const f of real) {
      const role = roles.get(f) ?? null;
      const name = f.parent.filter((p) => !/^\[(gmail|google mail)\]$|^inbox$/i.test(p)).concat(f.name).join(" / ");
      await sql`
        INSERT INTO folders (account_id, path, name, role) VALUES (${this.accountId}, ${f.path}, ${name}, ${role})
        ON CONFLICT (account_id, path) DO UPDATE SET name = excluded.name, role = excluded.role`;
    }
    const paths = new Set(real.map((f) => f.path));
    const gone = before.filter((f) => !paths.has(f.path)).map((f) => f.id);
    if (gone.length) await sql`DELETE FROM folders WHERE id = ANY(${gone})`;
    return this.folders();
  }

  // --- The user's changes, to the server ---

  /** Brings the server in line with what the user did. Safe to run again after an interruption. */
  private async push(client: ImapFlow) {
    interface Pending {
      id: string;
      folderId: string;
      remoteFolderId: string;
      uid: string;
      seen: boolean;
      flagged: boolean;
      flagsDirty: boolean;
      removed: boolean;
      path: string;
      target: string;
      role: Role | null;
    }
    const rows = await sql<Pending[]>`
      SELECT m.id, m.folder_id, m.remote_folder_id, m.uid, m.seen, m.flagged, m.flags_dirty, m.removed, r.path, r.role, f.path AS target
      FROM messages m JOIN folders r ON r.id = m.remote_folder_id JOIN folders f ON f.id = m.folder_id
      WHERE m.account_id = ${this.accountId} AND m.uid IS NOT NULL AND (m.flags_dirty OR m.removed OR m.folder_id <> m.remote_folder_id)
      ORDER BY m.id`;
    if (!rows.length) return;
    // The inbox first: on Gmail the same message is also in All Mail, and moving either moves both.
    const byFolder = Map.groupBy([...rows].sort((a, b) => Number(b.role === "inbox") - Number(a.role === "inbox")), (r) => r.path);

    for (const [path, inFolder] of byFolder) {
      await client.mailboxOpen(path);
      const uids = (list: Pending[]) => list.map((r) => r.uid).join(",");
      const ids = (list: Pending[]) => list.map((r) => r.id);

      const dirty = inFolder.filter((r) => r.flagsDirty && !r.removed);
      for (const [flag, value] of [["\\Seen", (r: Pending) => r.seen], ["\\Flagged", (r: Pending) => r.flagged]] as const) {
        const on = dirty.filter(value);
        const off = dirty.filter((r) => !value(r));
        if (on.length) await client.messageFlagsAdd(uids(on), [flag], { uid: true });
        if (off.length) await client.messageFlagsRemove(uids(off), [flag], { uid: true });
      }
      // Changed again in the meantime: still dirty, for the next pass.
      for (const r of dirty) await sql`UPDATE messages SET flags_dirty = false WHERE id = ${r.id} AND seen = ${r.seen} AND flagged = ${r.flagged}`;

      const removed = inFolder.filter((r) => r.removed);
      if (removed.length && (await client.messageDelete(uids(removed), { uid: true }))) await sql`DELETE FROM messages WHERE id = ANY(${ids(removed)})`;

      const moves = Map.groupBy(inFolder.filter((r) => !r.removed && r.folderId !== r.remoteFolderId), (r) => r.target);
      for (const [target, list] of moves) {
        const result = await client.messageMove(uids(list), target, { uid: true });
        if (!result) {
          // Refused: put them back where the server has them.
          await sql`UPDATE messages SET folder_id = remote_folder_id WHERE id = ANY(${ids(list)})`;
          publish(this.userId, { type: "actionFailed", error: `The server refused to move to ${target}` });
          this.changed();
          continue;
        }
        for (const r of list) {
          const uid = result.uidMap?.get(Number(r.uid));
          await sql.begin(async (tx) => {
            if (uid) {
              // Gmail: the copy already in the target (All Mail) and this one are now the same message.
              await tx`DELETE FROM messages WHERE remote_folder_id = ${r.folderId} AND uid = ${uid} AND id <> ${r.id}`;
              await tx`UPDATE messages SET remote_folder_id = ${r.folderId}, uid = ${uid} WHERE id = ${r.id}`;
            } else {
              // The server doesn't tell the new UID (or the message had already left): the next look
              // at the target folder finds it.
              await tx`DELETE FROM messages WHERE id = ${r.id}`;
            }
          });
        }
        if (!result.uidMap?.size) this.wants.add("all");
      }
    }
  }

  // --- The server's changes, to here ---

  private async syncFolder(client: ImapFlow, folder: Folder) {
    const status = await client.status(folder.path, { messages: true, uidNext: true, uidValidity: true, unseen: true, highestModseq: true });
    if (!status) return;
    const modseq = status.highestModseq ? String(status.highestModseq) : null;
    const uidsSame = String(status.uidNext) === folder.uidNext && status.messages === folder.serverTotal && String(status.uidValidity) === folder.uidValidity;
    const flagsSame = modseq !== null ? modseq === folder.highestModseq : false;
    if (uidsSame && flagsSame) return;

    // Read-only: looking at a message doesn't mark it as read.
    await client.mailboxOpen(folder.path, { readOnly: true });
    if (folder.uidValidity && String(status.uidValidity) !== folder.uidValidity) {
      // The server renumbered the folder: nothing known about it holds anymore.
      await sql`DELETE FROM messages WHERE remote_folder_id = ${folder.id}`;
      folder.highestModseq = null;
    }

    if (!uidsSame || folder.serverTotal === null) {
      const remote = status.messages ? ((await client.search({ all: true }, { uid: true })) as number[] | false | undefined) : [];
      if (!Array.isArray(remote)) throw new Error(`Couldn't list ${folder.path}`);
      const local = new Set((await sql<{ uid: string }[]>`SELECT uid FROM messages WHERE remote_folder_id = ${folder.id}`).map((r) => Number(r.uid)));
      const known = new Set(remote);
      const gone = [...local].filter((uid) => !known.has(uid));
      if (gone.length) {
        await sql`DELETE FROM messages WHERE remote_folder_id = ${folder.id} AND uid = ANY(${gone})`;
        this.changed();
      }
      const missing = remote.filter((uid) => !local.has(uid)).sort((a, b) => b - a);
      for (let i = 0; i < missing.length; i += CHUNK) {
        if (this.stopped) return;
        const messages = await client.fetchAll(missing.slice(i, i + CHUNK).join(","), {
          uid: true, envelope: true, flags: true, internalDate: true, size: true, bodyStructure: true, threadId: true,
          headers: ["references", "list-unsubscribe", "list-unsubscribe-post"],
        }, { uid: true });
        const fresh = await this.store(folder, messages);
        this.changed();
        // The first sync of a mailbox isn't "new mail".
        if (folder.role === "inbox" && folder.serverTotal !== null && fresh.length) this.announce(fresh);
        // A long first sync still answers to what the user does.
        if (this.wants.has("push")) {
          this.wants.delete("push");
          await this.push(client);
          await client.mailboxOpen(folder.path, { readOnly: true });
        }
      }
    }

    await this.syncFlags(client, folder, modseq, status.unseen);
    await sql`
      UPDATE folders SET uid_validity = ${String(status.uidValidity)}, uid_next = ${String(status.uidNext)}, highest_modseq = ${modseq},
        server_total = ${status.messages ?? 0}, server_unseen = ${status.unseen ?? 0}
      WHERE id = ${folder.id}`;
  }

  private async syncFlags(client: ImapFlow, folder: Folder, modseq: string | null, unseen: number | undefined) {
    const apply = async (messages: FetchMessageObject[]) => {
      if (!messages.length) return;
      const flags = messages.map((m) => ({ uid: m.uid, seen: !!m.flags?.has("\\Seen"), flagged: !!m.flags?.has("\\Flagged"), answered: !!m.flags?.has("\\Answered") }));
      const rows = await sql`
        UPDATE messages m SET seen = v.seen, flagged = v.flagged, answered = v.answered
        FROM jsonb_to_recordset(${sql.json(flags)}) AS v(uid bigint, seen boolean, flagged boolean, answered boolean)
        WHERE m.remote_folder_id = ${folder.id} AND m.uid = v.uid AND NOT m.flags_dirty
          AND (m.seen, m.flagged, m.answered) IS DISTINCT FROM (v.seen, v.flagged, v.answered)
        RETURNING 1`;
      if (rows.length) this.changed();
    };
    if (modseq && folder.highestModseq) {
      if (modseq !== folder.highestModseq) await apply(await client.fetchAll("1:*", { uid: true, flags: true }, { uid: true, changedSince: BigInt(folder.highestModseq) }));
      return;
    }
    // A folder just fetched for the first time has its flags already.
    if (folder.serverTotal === null) return;
    // Without CONDSTORE (Outlook): the latest messages each time, all of them when the counts disagree.
    const recent = await sql<{ uid: string }[]>`SELECT uid FROM messages WHERE remote_folder_id = ${folder.id} ORDER BY uid DESC LIMIT 300`;
    if (!recent.length) return;
    await apply(await client.fetchAll(recent.map((r) => r.uid).join(","), { uid: true, flags: true }, { uid: true }));
    const [{ count }] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM messages WHERE remote_folder_id = ${folder.id} AND NOT seen AND NOT flags_dirty`;
    if (unseen !== undefined && count !== unseen && recent.length === 300) await apply(await client.fetchAll("1:*", { uid: true, flags: true }, { uid: true }));
  }

  /** Saves fetched messages; returns the unread ones that weren't known. */
  private async store(folder: Folder, messages: FetchMessageObject[]) {
    const rows = messages.filter((m) => m.envelope).map((m) => toRow(this.accountId, folder.id, m));
    if (!rows.length) return [];
    await this.assignThreads(rows);
    const inserted = await sql<{ id: string; threadId: string; fromName: string; fromAddress: string; subject: string; seen: boolean }[]>`
      INSERT INTO messages ${sql(rows.map((r) => ({ ...r, recipients: sql.json(r.recipients as never), parts: sql.json(r.parts as never) })) as never)}
      ON CONFLICT (remote_folder_id, uid) DO NOTHING
      RETURNING id, thread_id, from_name, from_address, subject, seen`;
    // Subject and people are searchable at once, the text once its body is here.
    await indexMessages(inserted.map((r) => r.id));
    await saveContacts(this.userId, this.accountId, folder, rows);
    return inserted.filter((r) => !r.seen);
  }

  /**
   * Which conversation each message belongs to: Gmail says so itself; elsewhere a conversation is
   * named after its first message, which References start with. A reply that only has In-Reply-To
   * joins its parent, whichever of the two arrives first.
   */
  private async assignThreads(rows: Row[]) {
    const open = rows.filter((r) => !r.threadId);
    if (!open.length) return;
    const wanted = [...new Set(open.flatMap((r) => [...r.refs, r.messageId]))];
    const threads = new Map((await sql<{ messageId: string; threadId: string }[]>`
      SELECT DISTINCT ON (message_id) message_id, thread_id FROM messages WHERE account_id = ${this.accountId} AND message_id = ANY(${wanted})`).map((r) => [r.messageId, r.threadId]));
    const named = (messageId: string) => `${this.accountId}-${sha256(messageId).slice(0, 24)}`;
    for (const r of open.sort((a, b) => a.date.getTime() - b.date.getTime())) {
      r.threadId = threads.get(r.messageId) ?? r.refs.map((ref) => threads.get(ref)).find(Boolean) ?? named(r.refs[0] ?? r.messageId);
      threads.set(r.messageId, r.threadId);
      // Replies that came first, and named the conversation after this message.
      const provisional = named(r.messageId);
      if (provisional !== r.threadId) {
        await sql`UPDATE messages SET thread_id = ${r.threadId} WHERE thread_id = ${provisional}`;
        for (const other of rows) if (other.threadId === provisional) other.threadId = r.threadId;
      }
    }
  }

  private announce(fresh: { threadId: string; fromName: string; fromAddress: string; subject: string }[]) {
    const m = fresh[0];
    publish(this.userId, { type: "mail", accountId: this.accountId, threadId: m.threadId, from: m.fromName || m.fromAddress, subject: m.subject, count: fresh.length });
  }

  // --- Bodies ---

  private async fillBodies(client: ImapFlow, max: number) {
    if (!BODY_DAYS) return;
    for (let done = 0; done < max && !this.stopped; ) {
      const rows = await sql<BodyRow[]>`
        SELECT m.id, m.uid, m.parts, m.remote_folder_id, m.message_id, f.path FROM messages m JOIN folders f ON f.id = m.remote_folder_id
        WHERE m.account_id = ${this.accountId} AND NOT m.body_loaded AND m.uid IS NOT NULL AND m.date > now() - ${`${BODY_DAYS} days`}::interval
          AND (f.role IS NULL OR f.role NOT IN ('junk', 'trash'))
        ORDER BY m.date DESC LIMIT 40`;
      if (!rows.length) return;
      await fetchBodies(client, this.accountId, rows);
      done += rows.length;
      this.changed();
      // Something was asked for: this can wait, except on the way to the end of a short pass.
      if (this.wants.size) return void this.wants.add("push");
    }
  }

  /** Runs with the second connection, one request at a time. */
  withAux<T>(run: (client: ImapFlow) => Promise<T>): Promise<T> {
    const result = this.auxQueue.then(async () => {
      clearTimeout(this.auxTimer);
      if (!this.aux?.usable) {
        const account = await getAccount(this.accountId);
        if (!account) throw new Error("This account was removed");
        const client = imapClient(account, await credentials(account), { disableAutoIdle: true });
        await client.connect();
        this.aux = client;
      }
      return run(this.aux);
    });
    this.auxQueue = result
      .catch(() => {})
      .finally(() => {
        this.auxTimer = setTimeout(() => {
          void this.aux?.logout().catch(() => {});
          this.aux = null;
        }, 2 * 60_000);
      });
    return result;
  }
}

// --- Messages ---

interface Row {
  accountId: string;
  folderId: string;
  remoteFolderId: string;
  uid: number;
  messageId: string;
  threadId: string;
  refs: string[];
  subject: string;
  fromName: string;
  fromAddress: string;
  recipients: Recipients;
  date: Date;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  size: number;
  parts: Parts;
  hasAttachments: boolean;
  unsubscribe: string;
}

const clean = (s: string | undefined, max = 1000) => (s ?? "").replace(/\0/g, "").replace(/\s+/g, " ").trim().slice(0, max);

function toRow(accountId: string, folderId: string, m: FetchMessageObject): Row {
  const e = m.envelope!;
  const people = (list: { name?: string; address?: string }[] | undefined) =>
    (list ?? []).filter((a) => a.address).slice(0, 500).map((a) => ({ name: clean(a.name, 200), address: clean(a.address, 320).toLowerCase() }));
  // Header lines can be folded over several lines.
  const headers = (m.headers?.toString("latin1") ?? "").replace(/\r?\n[ \t]+/g, " ");
  const header = (name: string) => headers.match(new RegExp(`^${name}:(.*)$`, "im"))?.[1].trim() ?? "";
  const references = header("references").match(/<[^<>\s]+>/g) ?? [];
  const parent = e.inReplyTo?.match(/<[^<>\s]+>/)?.[0];
  const valid = (d: Date | string | undefined) => (d && !Number.isNaN(new Date(d).getTime()) ? new Date(d) : null);
  const received = valid(m.internalDate) ?? new Date();
  const sent = valid(e.date);
  const parts = readStructure(m.bodyStructure);
  const from = people(e.from)[0] ?? { name: "", address: "" };
  // One-click unsubscribing (RFC 8058), else the page or address given.
  const links = header("list-unsubscribe").match(/<[^<>]+>/g)?.map((l) => l.slice(1, -1)) ?? [];
  const page = links.find((l) => /^https:\/\//i.test(l));
  return {
    accountId,
    folderId,
    remoteFolderId: folderId,
    uid: m.uid,
    // Without a Message-ID, something that is the same in every folder.
    messageId: e.messageId?.trim() || `<${sha256(`${e.date}${e.subject}${from.address}${m.size}`).slice(0, 32)}@no-id>`,
    threadId: m.threadId ? `${accountId}-g${m.threadId}` : "",
    refs: [...new Set(references.length ? references : parent ? [parent] : [])].slice(-50),
    subject: clean(e.subject),
    fromName: from.name,
    fromAddress: from.address,
    recipients: { to: people(e.to), cc: people(e.cc), bcc: people(e.bcc), replyTo: people(e.replyTo) },
    // When it was received, except for imported mail, whose arrival date is the day of the import.
    date: sent && sent < received ? sent : received,
    seen: m.flags?.has("\\Seen") ?? false,
    flagged: m.flags?.has("\\Flagged") ?? false,
    answered: m.flags?.has("\\Answered") ?? false,
    size: m.size ?? 0,
    parts,
    hasAttachments: parts.attachments.some((a) => !a.inline),
    unsubscribe: clean(page ?? links.find((l) => /^mailto:/i.test(l)), 2000),
  };
}

/** Rebuilds the search index of messages, from what's stored of them. */
export async function indexMessages(ids: string[]) {
  if (!ids.length) return;
  const rows = await sql<{ id: string; subject: string; fromName: string; fromAddress: string; recipients: Recipients; parts: Parts; bodyText: string }[]>`
    SELECT id, subject, from_name, from_address, recipients, parts, left(body_text, 100000) AS body_text FROM messages WHERE id = ANY(${ids})`;
  const texts = rows.map((r) => {
    const people = [...(r.recipients.to ?? []), ...(r.recipients.cc ?? [])].slice(0, 50).map((a) => `${a.name} ${a.address}`);
    return searchable([r.subject, r.fromName, r.fromAddress, ...people, ...(r.parts.attachments ?? []).map((a) => a.name), r.bodyText].join(" "));
  });
  await sql`
    UPDATE messages m SET search = to_tsvector('simple', v.text)
    FROM unnest(${rows.map((r) => r.id)}::bigint[], ${texts}::text[]) AS v(id, text) WHERE m.id = v.id`;
}

async function saveContacts(userId: string, accountId: string, folder: Folder, rows: Row[]) {
  if (folder.role === "junk" || folder.role === "trash" || folder.role === "drafts" || folder.role === "all") return;
  const account = await getAccount(accountId);
  const found = new Map<string, { name: string; sent: number; received: number; last: Date }>();
  for (const r of rows) {
    const mine = r.fromAddress === account?.email;
    for (const a of mine ? [...r.recipients.to, ...r.recipients.cc] : [{ name: r.fromName, address: r.fromAddress }]) {
      if (!a.address.includes("@") || a.address === account?.email) continue;
      const c = found.get(a.address) ?? { name: "", sent: 0, received: 0, last: r.date };
      if (a.name && (!c.name || r.date >= c.last)) c.name = a.name;
      if (r.date > c.last) c.last = r.date;
      if (mine) c.sent++;
      else c.received++;
      found.set(a.address, c);
    }
  }
  if (!found.size) return;
  await sql`
    INSERT INTO contacts ${sql([...found].map(([address, c]) => ({ userId, address, name: c.name, sent: c.sent, received: c.received, lastAt: c.last })) as never)}
    ON CONFLICT (user_id, address) DO UPDATE SET
      name = CASE WHEN excluded.name <> '' AND (contacts.name = '' OR excluded.last_at > contacts.last_at) THEN excluded.name ELSE contacts.name END,
      sent = contacts.sent + excluded.sent, received = contacts.received + excluded.received, last_at = greatest(contacts.last_at, excluded.last_at)`;
}

interface BodyRow {
  id: string;
  uid: string;
  parts: Parts;
  remoteFolderId: string;
  messageId: string;
  path: string;
}

/** Downloads the text of messages and stores it. */
async function fetchBodies(client: ImapFlow, accountId: string, rows: BodyRow[]) {
  const texts = new Map<string, { text: string; html: string }>();
  // Gmail has the same message in several folders: one that's already here is copied.
  const twins = await sql<{ messageId: string; bodyText: string; bodyHtml: string }[]>`
    SELECT DISTINCT ON (message_id) message_id, body_text, body_html FROM messages
    WHERE account_id = ${accountId} AND body_loaded AND message_id = ANY(${rows.map((r) => r.messageId)})`;
  const known = new Map(twins.map((t) => [t.messageId, { text: t.bodyText, html: t.bodyHtml }]));

  for (const [path, inFolder] of Map.groupBy(rows, (r) => r.path)) {
    // Messages with the same shape are fetched together.
    const shapes = Map.groupBy(inFolder, (r) => [...(r.parts.text ?? []), ...(r.parts.html ?? [])].map((p) => p.part).join(","));
    for (const [shape, list] of shapes) {
      const missing: BodyRow[] = [];
      for (const r of list) {
        const twin = known.get(r.messageId);
        if (twin) texts.set(r.id, twin);
        else if (!shape) texts.set(r.id, { text: "", html: "" });
        else missing.push(r);
      }
      if (!missing.length) continue;
      if (!client.mailbox || client.mailbox.path !== path) await client.mailboxOpen(path, { readOnly: true });
      const bodyParts = shape.split(",").map((key) => ({ key, start: 0, maxLength: MAX_TEXT }));
      const byUid = new Map(missing.map((r) => [Number(r.uid), r]));
      for (const m of await client.fetchAll(missing.map((r) => r.uid).join(","), { uid: true, bodyParts }, { uid: true })) {
        const r = byUid.get(m.uid);
        if (!r) continue;
        const read = (parts: Parts["text"]) => parts.map((p) => decodeText(m.bodyParts?.get(p.part) ?? Buffer.alloc(0), p));
        const body = { text: read(r.parts.text).join("\n\n"), html: read(r.parts.html).join("<hr>") };
        texts.set(r.id, body);
        known.set(r.messageId, body);
      }
    }
  }
  // One that didn't come back has left the server: marked too, or it would be asked for forever.
  const ids = rows.map((r) => r.id);
  const html = ids.map((id) => texts.get(id)?.html ?? "");
  const text = ids.map((id, i) => texts.get(id)?.text.trim() || htmlToText(html[i]));
  await sql`
    UPDATE messages m SET body_text = v.text, body_html = v.html, snippet = v.snippet, body_loaded = true
    FROM unnest(${ids}::bigint[], ${text}::text[], ${html}::text[], ${text.map(makeSnippet)}::text[]) AS v(id, text, html, snippet) WHERE m.id = v.id`;
  await indexMessages(ids);
}

// --- What the rest of the server uses ---

const workers = new Map<string, Worker>();

export async function startSync() {
  for (const a of await sql<Account[]>`SELECT * FROM accounts WHERE provider <> 'demo'`) startAccount(a);
}

export const stopSync = () => Promise.all([...workers.values()].map((w) => w.stop()));

/** Starts syncing an account, or starts over with its new settings. */
export async function startAccount(account: Account) {
  await stopAccount(account.id);
  if (account.provider !== "demo") workers.set(account.id, new Worker(account));
}

export async function stopAccount(id: string) {
  const worker = workers.get(id);
  workers.delete(id);
  await worker?.stop();
}

export const wake = (accountId: string, want: "push" | "inbox" | "sent" | "all") => workers.get(accountId)?.wake(want);

function aux<T>(accountId: string, run: (client: ImapFlow) => Promise<T>): Promise<T> {
  const worker = workers.get(accountId);
  if (!worker) return Promise.reject(new Error("This account isn't connected"));
  return worker.withAux(run);
}

/** Makes sure these messages have their text, downloading what's missing. */
export async function loadBodies(accountId: string, ids: string[]) {
  const rows = await sql<BodyRow[]>`
    SELECT m.id, m.uid, m.parts, m.remote_folder_id, m.message_id, f.path FROM messages m JOIN folders f ON f.id = m.remote_folder_id
    WHERE m.id = ANY(${ids}) AND m.account_id = ${accountId} AND NOT m.body_loaded AND m.uid IS NOT NULL`;
  if (rows.length) await aux(accountId, (client) => fetchBodies(client, accountId, [...rows]));
}

type Remote = { accountId: string; uid: string | null; remoteFolderId: string };

/** Asks the mail server about one message. */
async function fetchMessage(message: Remote, query: FetchQueryObject): Promise<FetchMessageObject & { path: string }> {
  const [folder] = await sql<{ path: string }[]>`SELECT path FROM folders WHERE id = ${message.remoteFolderId}`;
  if (!folder || !message.uid) throw new Error("This message is being moved. Try again in a moment.");
  return aux(message.accountId, async (client) => {
    if (!client.mailbox || client.mailbox.path !== folder.path) await client.mailboxOpen(folder.path, { readOnly: true });
    const m = await client.fetchOne(message.uid!, { uid: true, ...query }, { uid: true });
    if (!m) throw new Error("The server no longer has this message");
    return Object.assign(m, { path: folder.path });
  });
}

/** Downloads one MIME part of a message, decoded. */
export async function downloadPart(message: Remote, part: { part: string; encoding: string }): Promise<Buffer> {
  const raw = (await fetchMessage(message, { bodyParts: [part.part] })).bodyParts?.get(part.part);
  if (!raw) throw new Error("The server no longer has this message");
  return decodeTransfer(raw, part.encoding);
}

/** The headers as they arrived, and what the mail server knows of the message. */
export const fetchHeaders = (message: Remote) => fetchMessage(message, { headers: true, internalDate: true, size: true, flags: true, labels: true });

/** The whole message, as it arrived. */
export async function downloadSource(message: Remote): Promise<Buffer> {
  const { source } = await fetchMessage(message, { source: true });
  if (!source) throw new Error("The server no longer has this message");
  return source;
}

/** After sending: files the message in Sent (when the provider doesn't) and marks the original as answered. */
export async function afterSend(account: Account, raw: Buffer, sourceId: string | null, replied: boolean) {
  let created = false;
  await aux(account.id, async (client) => {
    if (account.provider === "imap") {
      const [sent] = await sql<{ path: string }[]>`SELECT path FROM folders WHERE account_id = ${account.id} AND role = 'sent'`;
      let path = sent?.path;
      if (!path) {
        path = (await client.mailboxCreate("Sent")).path;
        created = true;
      }
      // Gmail connected with an app password files it by itself, as with OAuth.
      if (!/(^|\.)(gmail|googlemail)\.com$/.test(account.imapHost)) await client.append(path, raw, ["\\Seen"]);
    }
    if (sourceId && replied) {
      const [m] = await sql<{ uid: string | null; path: string }[]>`
        UPDATE messages m SET answered = true FROM folders f WHERE m.id = ${sourceId} AND f.id = m.remote_folder_id RETURNING m.uid, f.path`;
      if (m?.uid) {
        await client.mailboxOpen(m.path);
        await client.messageFlagsAdd(m.uid, ["\\Answered"], { uid: true });
      }
    }
  });
  // A new folder is only found by a full pass.
  wake(account.id, created ? "all" : "sent");
}

/** The folder with this role, created on the server when an account has none (Archive, usually). */
export async function ensureFolder(accountId: string, role: "archive" | "trash" | "junk"): Promise<string> {
  // Gmail has no archive: a message out of the inbox is simply in All Mail.
  const [found] = await sql<{ id: string }[]>`
    SELECT id FROM folders WHERE account_id = ${accountId} AND role IN (${role}, ${role === "archive" ? "all" : role}) ORDER BY role = 'all' DESC LIMIT 1`;
  if (found) return found.id;
  const name = { archive: "Archive", trash: "Trash", junk: "Junk" }[role];
  const created = await aux(accountId, (client) => client.mailboxCreate(name));
  const [folder] = await sql<{ id: string }[]>`
    INSERT INTO folders (account_id, path, name, role) VALUES (${accountId}, ${created.path}, ${name}, ${role})
    ON CONFLICT (account_id, path) DO UPDATE SET role = excluded.role RETURNING id`;
  return folder.id;
}

/** Searches on the server too, for the text of older mail that isn't downloaded. Returns our ids. */
export async function searchServer(accountId: string, query: string): Promise<string[]> {
  const folders = await sql<Folder[]>`SELECT * FROM folders WHERE account_id = ${accountId}`;
  const all = folders.filter((f) => f.role === "all");
  const targets = all.length ? all : folders.filter((f) => f.role !== "junk" && f.role !== "trash" && f.role !== "drafts").slice(0, 30);
  return aux(accountId, async (client) => {
    const ids: string[] = [];
    for (const f of targets) {
      await client.mailboxOpen(f.path, { readOnly: true });
      const uids = await client.search(client.capabilities.has("X-GM-EXT-1") ? { gmraw: query } : { text: query }, { uid: true });
      if (!Array.isArray(uids) || !uids.length) continue;
      const rows = await sql<{ id: string }[]>`SELECT id FROM messages WHERE remote_folder_id = ${f.id} AND uid = ANY(${uids.slice(-500)})`;
      ids.push(...rows.map((r) => r.id));
    }
    return ids;
  });
}
