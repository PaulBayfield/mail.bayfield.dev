// Sending. A sent message waits a few seconds in the outbox (time to undo), then goes out over SMTP.

import MailComposer from "nodemailer/lib/mail-composer";
import { credentials, getAccount, reason, smtpTransport } from "./accounts.ts";
import { sha256 } from "./crypto.ts";
import { sql } from "./db.ts";
import { publish } from "./events.ts";
import { htmlToText } from "./mime.ts";
import { afterSend, type Recipients } from "./sync.ts";

export interface Draft {
  id: string;
  userId: string;
  accountId: string;
  recipients: Recipients;
  subject: string;
  bodyHtml: string;
  quoteHtml: string;
  mode: "new" | "reply" | "forward";
  sourceId: string | null;
  inReplyTo: string;
  refs: string[];
  state: "draft" | "queued" | "sending" | "failed";
  sendAt: Date | null;
  error: string;
  updatedAt: Date;
}

const TICK_MS = 1000;

export async function startOutbox() {
  // Stopped while sending: it may have left. Sending it twice would be worse than asking.
  await sql`UPDATE drafts SET state = 'failed', error = 'The server stopped while sending. Check your Sent folder before sending it again.' WHERE state = 'sending'`;
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const due = await sql<Draft[]>`UPDATE drafts SET state = 'sending' WHERE state = 'queued' AND send_at <= now() RETURNING *`;
      for (const d of due) void send(d);
    } catch (e) {
      console.error("Outbox:", e);
    } finally {
      busy = false;
    }
  }, TICK_MS);
}

/**
 * The pictures of signatures are written in the HTML itself (data:), which Gmail and Outlook don't
 * show: attached instead, once each.
 */
export function attachPictures(source: string) {
  const pictures = new Map<string, { filename: string; contentType: string; content: Buffer; cid: string }>();
  const html = source.replace(/(<img\b[^>]*?\ssrc=)(["'])data:(image\/(png|jpe?g|gif|webp));base64,([^"']+)\2/gi, (_, before: string, quote: string, type: string, ext: string, data: string) => {
    const key = sha256(data).slice(0, 24);
    if (!pictures.has(key)) pictures.set(key, { filename: `image${pictures.size + 1}.${ext.toLowerCase()}`, contentType: type.toLowerCase(), content: Buffer.from(data, "base64"), cid: `${key}@mail` });
    return `${before}${quote}cid:${key}@mail${quote}`;
  });
  return { html, pictures: [...pictures.values()] };
}

async function send(draft: Draft) {
  try {
    const account = await getAccount(draft.accountId);
    if (!account) throw new Error("This account was removed");
    if (account.provider === "demo") throw new Error("This is a demo account: it can't send");
    const files = await sql<{ name: string; type: string; cid: string; data: Buffer }[]>`SELECT name, type, cid, data FROM draft_files WHERE draft_id = ${draft.id} ORDER BY id`;
    const { html, pictures } = attachPictures(draft.bodyHtml + draft.quoteHtml);
    const people = (list: Recipients["to"] | undefined) => (list ?? []).map((a) => ({ name: a.name, address: a.address }));
    const { to, cc, bcc } = draft.recipients;
    const message = new MailComposer({
      from: { name: account.name, address: account.email },
      to: people(to),
      cc: people(cc),
      bcc: people(bcc),
      subject: draft.subject,
      html: `<!doctype html><html><head><meta charset="utf-8"></head><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5">${html}</body></html>`,
      text: htmlToText(html),
      inReplyTo: draft.inReplyTo || undefined,
      references: draft.refs.length ? draft.refs : undefined,
      attachments: [
        ...files.map((f) => ({ filename: f.name, contentType: f.type, content: f.data, ...(f.cid ? { cid: f.cid, contentDisposition: "inline" as const } : {}) })),
        ...pictures.map((p) => ({ ...p, contentDisposition: "inline" as const })),
      ],
      // Everything comes from the database: a path or an address in there is only text.
      disableFileAccess: true,
      disableUrlAccess: true,
    }).compile();
    const envelope = message.getEnvelope();
    const raw = await message.build();
    const smtp = smtpTransport(account, await credentials(account));
    try {
      await smtp.sendMail({ envelope: { from: envelope.from || account.email, to: envelope.to }, raw });
    } finally {
      smtp.close();
    }
    // It left: from here on, nothing may bring it back to the outbox.
    await sql`DELETE FROM drafts WHERE id = ${draft.id}`;
    publish(draft.userId, { type: "sent", draftId: draft.id });
    await afterSend(account, raw, draft.sourceId, draft.mode === "reply").catch((e) => console.warn(`Account ${account.id}: sent, but not filed: ${reason(e)}`));
  } catch (e) {
    console.warn(`Draft ${draft.id}: ${reason(e)}`);
    await sql`UPDATE drafts SET state = 'failed', error = ${reason(e)} WHERE id = ${draft.id}`.catch(() => {});
    publish(draft.userId, { type: "sendFailed", draftId: draft.id, error: reason(e) });
  }
}
