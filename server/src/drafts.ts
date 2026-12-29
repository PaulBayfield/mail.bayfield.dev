// Writing: drafts, their attachments, and handing them to the outbox.

import { Hono, type Context } from "hono";
import type { AppEnv } from "./auth.ts";
import { MAX_ATTACHMENTS_MB } from "./config.ts";
import { sql } from "./db.ts";
import { publish } from "./events.ts";
import { HttpError, bad, body, str } from "./http.ts";
import type { Parts } from "./mime.ts";
import type { Draft } from "./outbox.ts";
import { downloadPart, type Address } from "./sync.ts";
import { isId } from "./threads.ts";

export const drafts = new Hono<AppEnv>();

const MAX_BYTES = MAX_ATTACHMENTS_MB * 1024 * 1024;
const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+$/;

const filesOf = (draftId: string) => sql`SELECT id, name, type, size, cid FROM draft_files WHERE draft_id = ${draftId} ORDER BY id`;

async function view(d: Draft) {
  const { userId: _, inReplyTo: _i, refs: _r, ...rest } = d;
  return { ...rest, files: await filesOf(d.id) };
}

async function getDraft(c: Context<AppEnv>): Promise<Draft> {
  const id = c.req.param("id");
  if (!isId(id)) throw bad();
  const [d] = await sql<Draft[]>`SELECT * FROM drafts WHERE id = ${id} AND user_id = ${c.get("user").id}`;
  if (!d) throw new HttpError(404, "This draft is gone");
  return d;
}

/** A draft on its way out can't change: undo first. */
function editable(d: Draft) {
  if (d.state === "queued" || d.state === "sending") throw new HttpError(409, "This message is being sent");
  return d;
}

function addresses(v: unknown): Address[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 200).map((a) => ({ name: str(a?.name, 200).replace(/[\r\n]+/g, " "), address: str(a?.address, 320) })).filter((a) => a.address);
}

async function fields(b: Record<string, unknown>, userId: string) {
  const out: Record<string, unknown> = {};
  if (b.accountId !== undefined) {
    const [a] = isId(b.accountId) ? await sql`SELECT 1 FROM accounts WHERE id = ${b.accountId} AND user_id = ${userId}` : [];
    if (!a) throw bad("Pick the account to send from");
    out.accountId = b.accountId;
  }
  if (b.recipients !== undefined) {
    const r = (b.recipients ?? {}) as Record<string, unknown>;
    out.recipients = sql.json({ to: addresses(r.to), cc: addresses(r.cc), bcc: addresses(r.bcc) } as never);
  }
  if (b.subject !== undefined) out.subject = str(b.subject, 1000).replace(/[\r\n]+/g, " ");
  for (const k of ["bodyHtml", "quoteHtml"] as const) if (typeof b[k] === "string") out[k] = (b[k] as string).replace(/\0/g, "");
  return out;
}

drafts.get("/drafts", async (c) =>
  c.json(await sql`
    SELECT d.id, d.account_id, d.recipients, d.subject, left(d.body_html, 2000) AS body_html, d.mode, d.state, d.send_at, d.error, d.updated_at,
      EXISTS (SELECT 1 FROM draft_files f WHERE f.draft_id = d.id AND f.cid = '') AS has_attachments
    FROM drafts d WHERE d.user_id = ${c.get("user").id} ORDER BY d.updated_at DESC LIMIT 200`),
);

drafts.get("/drafts/:id", async (c) => c.json(await view(await getDraft(c))));

drafts.post("/drafts", async (c) => {
  const userId = c.get("user").id;
  const b = await body(c);
  const patch = await fields(b, userId);
  if (!patch.accountId) throw bad("Pick the account to send from");
  const mode = b.mode === "reply" || b.mode === "forward" ? b.mode : "new";
  const [source] = isId(b.sourceId)
    ? await sql<{ id: string; accountId: string; uid: string | null; remoteFolderId: string; messageId: string; refs: string[]; parts: Parts }[]>`
        SELECT m.* FROM messages m JOIN accounts a ON a.id = m.account_id WHERE m.id = ${b.sourceId} AND a.user_id = ${userId}`
    : [];
  const thread = source && mode === "reply" && !source.messageId.endsWith("@no-id>") ? { inReplyTo: source.messageId, refs: [...source.refs, source.messageId].slice(-50) } : {};
  const [d] = await sql<Draft[]>`INSERT INTO drafts ${sql({ ...patch, ...thread, userId, mode, sourceId: source?.id ?? null } as never)} RETURNING *`;

  let error: string | undefined;
  if (source && mode === "forward") {
    // A forwarded message goes with its attachments and pictures.
    let total = 0;
    for (const a of source.parts.attachments ?? []) {
      total += a.size;
      if (total > MAX_BYTES) {
        error = "The attachments are too large to forward";
        break;
      }
      try {
        const data = await downloadPart(source, a);
        await sql`INSERT INTO draft_files (draft_id, name, type, size, cid, data) VALUES (${d.id}, ${a.name}, ${a.type}, ${data.length}, ${a.inline ? a.cid : ""}, ${data})`;
      } catch (e) {
        error = (e as Error).message;
        break;
      }
    }
  }
  publish(userId, { type: "changed" });
  return c.json({ ...(await view(d)), warning: error }, 201);
});

drafts.patch("/drafts/:id", async (c) => {
  const d = editable(await getDraft(c));
  const patch = await fields(await body(c), d.userId);
  const [saved] = await sql<Draft[]>`UPDATE drafts SET ${sql({ ...patch, state: "draft", error: "" } as never)}, updated_at = now() WHERE id = ${d.id} AND state IN ('draft', 'failed') RETURNING *`;
  if (!saved) throw new HttpError(409, "This message is being sent");
  return c.json(await view(saved));
});

drafts.delete("/drafts/:id", async (c) => {
  const d = editable(await getDraft(c));
  await sql`DELETE FROM drafts WHERE id = ${d.id} AND state IN ('draft', 'failed')`;
  publish(d.userId, { type: "changed" });
  return c.json({ ok: true });
});

drafts.post("/drafts/:id/files", async (c) => {
  const d = editable(await getDraft(c));
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) throw bad("Pick a file");
  const [{ total }] = await sql<{ total: number }[]>`SELECT coalesce(sum(size), 0)::int AS total FROM draft_files WHERE draft_id = ${d.id}`;
  if (total + file.size > MAX_BYTES) throw new HttpError(413, `Attachments are limited to ${MAX_ATTACHMENTS_MB} MB`);
  const data = Buffer.from(await file.arrayBuffer());
  const type = /^[\w.+-]+\/[\w.+-]+$/.test(file.type) ? file.type : "application/octet-stream";
  const [saved] = await sql`
    INSERT INTO draft_files (draft_id, name, type, size, data) VALUES (${d.id}, ${str(file.name, 255).replace(/[\r\n\0]/g, "") || "file"}, ${type}, ${data.length}, ${data})
    RETURNING id, name, type, size, cid`;
  return c.json(saved, 201);
});

drafts.delete("/drafts/:id/files/:file", async (c) => {
  const d = editable(await getDraft(c));
  const file = c.req.param("file");
  if (!isId(file)) throw bad();
  await sql`DELETE FROM draft_files WHERE id = ${file} AND draft_id = ${d.id}`;
  return c.json({ ok: true });
});

drafts.post("/drafts/:id/send", async (c) => {
  const d = editable(await getDraft(c));
  const everyone = [...(d.recipients.to ?? []), ...(d.recipients.cc ?? []), ...(d.recipients.bcc ?? [])];
  if (!everyone.length) throw bad("Add at least one recipient");
  const wrong = everyone.find((a) => !EMAIL.test(a.address));
  if (wrong) throw bad(`"${wrong.address}" isn't an email address`);
  const wait = Math.min(Math.max(Number((await body(c)).undoSeconds) || 0, 0), 60);
  await sql`UPDATE drafts SET state = 'queued', error = '', send_at = now() + ${`${wait} seconds`}::interval, updated_at = now() WHERE id = ${d.id} AND state IN ('draft', 'failed')`;
  publish(d.userId, { type: "changed" });
  return c.json({ ok: true });
});

/** Undo: takes it back from the outbox, if it's still there. */
drafts.post("/drafts/:id/cancel", async (c) => {
  const d = await getDraft(c);
  const [back] = await sql<Draft[]>`UPDATE drafts SET state = 'draft', send_at = NULL WHERE id = ${d.id} AND state = 'queued' RETURNING *`;
  if (!back) throw new HttpError(409, "Too late: it's already on its way");
  publish(d.userId, { type: "changed" });
  return c.json(await view(back));
});
