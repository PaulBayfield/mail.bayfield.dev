// The whole path, against a real IMAP and SMTP server: connect, sync, act, reply, send.
// Needs a GreenMail server (https://greenmail-mail-test.github.io/greenmail/) and PostgreSQL:
//   java -Dgreenmail.setup.test.imap -Dgreenmail.setup.test.smtp -Dgreenmail.users=alex:secret@example.test,sam:secret@example.test -Dgreenmail.users.login=email -jar greenmail-standalone.jar
//   TEST_MAIL_HOST=127.0.0.1 TEST_DATABASE_URL=postgres://…/mail_test npm test

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { after, before, test } from "node:test";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import postgres from "postgres";

const host = process.env.TEST_MAIL_HOST;
const database = process.env.TEST_DATABASE_URL;
const base = "http://localhost:8879";
const options = { skip: host && database ? false : "TEST_MAIL_HOST and TEST_DATABASE_URL aren't set" };

let server: ChildProcess | undefined;
let cookie = "";
let sam: ImapFlow;
let alex: ImapFlow;

async function call(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<any> {
  const res = await fetch(`${base}/api${path}`, { method, headers: { Cookie: cookie, Origin: base, ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const type = res.headers.get("content-type") ?? "";
  const data = type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer());
  if (!res.ok) throw new Error(`${path}: ${res.status} ${JSON.stringify(data)}`);
  return data;
}

async function until<T>(what: string, fn: () => Promise<T | false | undefined | null>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

const client = async (user: string) => {
  const c = new ImapFlow({ host: host!, port: 3143, secure: false, doSTARTTLS: false, auth: { user: `${user}@example.test`, pass: "secret" }, logger: false });
  c.on("error", () => {});
  await c.connect();
  return c;
};
const subjects = async (c: ImapFlow, folder: string) => {
  await c.mailboxOpen(folder);
  const all = await c.fetchAll("1:*", { envelope: true, flags: true, uid: true, headers: true }).catch(() => []);
  return all.map((m) => ({ uid: m.uid, subject: m.envelope?.subject, flags: [...(m.flags ?? [])], headers: m.headers?.toString() ?? "" }));
};
const smtp = () => nodemailer.createTransport({ host, port: 3025, ignoreTLS: true });
const threads = async (q = "") => (await call(`/app/threads?${q}`)).threads as { threadId: string; accountId: string; subject: string; count: number; unread: boolean; snippet: string; hasAttachments: boolean }[];

before(async () => {
  if (options.skip) return;
  const admin = postgres(database!, { onnotice: () => {} });
  await admin.unsafe("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
  await admin.end();
  [sam, alex] = await Promise.all([client("sam"), client("alex")]);
  await smtp().sendMail({ from: "Sam Okafor <sam@example.test>", to: "alex@example.test", subject: "Déjà vu", messageId: "<one@example.test>", text: "The café is open.", html: "<p>The <b>café</b> is open.</p>", attachments: [{ filename: "menu.txt", content: "tarte au citron" }] });
  server = spawn(process.execPath, ["src/index.ts"], {
    env: { ...process.env, PUBLIC_URL: base, PORT: "8879", DATABASE_URL: database, SECRET_KEY: "test".repeat(10), DEV_LOGIN_USER: "tester", ALLOW_INSECURE_MAIL: "true", UPDATE_CHECK: "false" },
    stdio: ["ignore", "inherit", "inherit"],
  });
  await until("the server starts", () => fetch(`${base}/api/health`).then((r) => r.ok, () => false));
  const res = await fetch(`${base}/api/auth/dev-login`, { method: "POST", headers: { Origin: base } });
  cookie = res.headers.get("set-cookie")!.split(";")[0];
});

after(async () => {
  server?.kill();
  sam?.close();
  alex?.close();
});

const servers = { imapHost: host, imapPort: 3143, imapSecurity: "none", smtpHost: host, smtpPort: 3025, smtpSecurity: "none" };
let accountId = "";
let thread = "";

test("a wrong password is refused, with a reason", options, async () => {
  await assert.rejects(call("/app/accounts", { email: "alex@example.test", password: "nope", ...servers }), /refused the sign-in/);
});

test("connecting fetches the mail, its text and attachments", options, async () => {
  const a = await call("/app/accounts", { email: "alex@example.test", password: "secret", name: "Alex", ...servers });
  accountId = a.id;
  assert.equal("secret" in a, false);
  const t = await until("the first mail", async () => (await threads()).find((x) => x.subject === "Déjà vu" && x.snippet));
  thread = t.threadId;
  assert.equal(t.unread, true);
  assert.equal(t.hasAttachments, true);
  const [m] = (await call(`/app/threads/${thread}`)).messages;
  assert.match(m.bodyHtml, /<b>café<\/b>/);
  assert.equal((await call(`/app/messages/${m.id}/parts/${m.attachments[0].part}?download=1`)).toString(), "tarte au citron");
  assert.equal((await threads("q=cafe"))[0]?.threadId, thread, "found without its accent");
});

test("a message's technical details and original", options, async () => {
  const [m] = (await call(`/app/threads/${thread}`)).messages;
  const d = await call(`/app/messages/${m.id}/technical`);
  assert.equal(d.messageId, "<one@example.test>");
  assert.equal(d.folder, "INBOX");
  assert.match(d.headers, /^Subject: /im);
  assert.doesNotMatch(d.headers, /The café is open/);
  assert.ok(d.size > 0 && d.hops.length > 0);
  assert.match((await call(`/app/messages/${m.id}/source`)).toString(), /Message-ID: <one@example.test>[\s\S]*menu\.txt/i);
  await assert.rejects(call("/app/messages/999999/technical"), /404/);
});

test("the list's filters", options, async () => {
  const found = async (q: string) => (await threads(q)).some((x) => x.threadId === thread);
  const today = new Date(Date.now() - 3600_000).toISOString();
  for (const q of ["unread=1", "files=1", "direct=1", "from=nonews", `since=${today}`, `unread=1&files=1&direct=1&since=${today}&account=${accountId}`]) assert.equal(await found(q), true, q);
  for (const q of ["starred=1", "from=news", "from=known", `since=${new Date(Date.now() + 86400_000).toISOString()}`, "files=1&starred=1"]) assert.equal(await found(q), false, q);
  await assert.rejects(threads("since=never"), /400/);
  await assert.rejects(threads("from=nobody"), /400/);
});

test("new mail arrives by itself, in its conversation", options, async () => {
  await smtp().sendMail({ from: "Sam Okafor <sam@example.test>", to: "alex@example.test", subject: "Re: Déjà vu", messageId: "<two@example.test>", inReplyTo: "<one@example.test>", references: "<one@example.test>", text: "And the terrace too." });
  const t = await until("the second mail", async () => (await threads()).find((x) => x.threadId === thread && x.count === 2));
  assert.equal(t.count, 2);
});

test("reading and starring reach the mail server", options, async () => {
  await call("/app/threads/actions", { action: "read", threads: [thread] });
  await call("/app/threads/actions", { action: "star", threads: [thread] });
  await until("the flags", async () => {
    const all = await subjects(alex, "INBOX");
    return all.length === 2 && all.every((m) => m.flags.includes("\\Seen")) && all.some((m) => m.flags.includes("\\Flagged"));
  });
});

test("flags changed elsewhere come back", options, async () => {
  await alex.mailboxOpen("INBOX");
  await alex.messageFlagsRemove("1:*", ["\\Seen"]);
  await call("/app/sync", {});
  await until("unread again", async () => (await threads()).find((x) => x.threadId === thread)?.unread);
});

test("a whole folder is marked as read", options, async () => {
  const box = (await call("/app/mailbox")) as { accounts: { folders: { id: string; role: string }[] }[] };
  const inbox = box.accounts[0].folders.find((f) => f.role === "inbox")!;
  await call(`/app/folders/${inbox.id}/read`, {});
  await until("everything read", async () => (await subjects(alex, "INBOX")).every((m) => m.flags.includes("\\Seen")));
});

test("a reply is sent once, threaded, filed in Sent, and marks the original", options, async () => {
  const { messages } = await call(`/app/threads/${thread}`);
  const draft = await call("/app/drafts", { accountId, mode: "reply", sourceId: messages[1].id, subject: "Re: Déjà vu", recipients: { to: [{ name: "Sam", address: "sam@example.test" }], bcc: [{ name: "", address: "hidden@example.test" }] }, bodyHtml: '<div>On my way</div><div class="signature"><b style="color:red">Alex</b><img src="data:image/png;base64,iVBORw0KGgo=" alt="logo"></div>' });
  const form = new FormData();
  form.append("file", new File(["hello"], "héllo.txt", { type: "text/plain" }));
  const up = await fetch(`${base}/api/app/drafts/${draft.id}/files`, { method: "POST", headers: { Cookie: cookie, Origin: base }, body: form });
  assert.equal(up.status, 201);
  await call(`/app/drafts/${draft.id}/send`, { undoSeconds: 60 });
  await call(`/app/drafts/${draft.id}/cancel`, {});
  await call(`/app/drafts/${draft.id}/send`, { undoSeconds: 0 });
  const got = await until("Sam gets it", async () => {
    const all = await subjects(sam, "INBOX");
    return all.length > 0 && all;
  });
  assert.equal(got.length, 1);
  assert.match(got[0].headers, /In-Reply-To: <two@example\.test>/i);
  assert.doesNotMatch(got[0].headers, /hidden@example/i, "Bcc isn't told");
  await sam.mailboxOpen("INBOX");
  const source = (await sam.fetchOne("1", { source: true })) as { source: Buffer };
  assert.match(source.source.toString(), /Content-Type: image\/png/i, "the signature's picture is attached");
  assert.doesNotMatch(source.source.toString(), /data:image/);
  const t = await until("the reply in the conversation", async () => (await threads("view=sent")).find((x) => x.threadId === thread));
  assert.equal(t.count, 3);
  assert.equal((await subjects(alex, "Sent")).length, 1);
  await until("answered", async () => (await subjects(alex, "INBOX")).some((m) => m.flags.includes("\\Answered")));
  assert.equal((await call("/app/drafts")).length, 0);
});

test("archiving, undoing and deleting", options, async () => {
  const { undo } = await call("/app/threads/actions", { action: "archive", threads: [thread] });
  assert.equal(undo.length, 2);
  assert.equal((await threads()).length, 0);
  await until("moved on the server", async () => (await subjects(alex, "INBOX")).length === 0 && (await subjects(alex, "Archive")).length === 2);
  const archive = await until("still known here", async () => {
    const { accounts } = await call("/app/mailbox");
    const folder = accounts[0].folders.find((f: { role: string }) => f.role === "archive");
    return (await threads(`folder=${folder.id}`)).length === 1 && folder;
  });
  assert.equal((await call(`/app/threads/${thread}`)).messages.length, 3);

  await call("/app/threads/actions", { action: "inbox", threads: [thread], from: archive.id });
  await until("back in the inbox", async () => (await subjects(alex, "INBOX")).length === 2 && (await subjects(alex, "Archive")).length === 0);

  await call("/app/threads/actions", { action: "trash", threads: [thread] });
  await until("in the trash", async () => (await subjects(alex, "Trash")).length === 2);
  await until("the trash shows it", async () => (await threads("view=trash")).length === 1);
  await call("/app/threads/actions", { action: "delete", threads: [thread] });
  await until("gone", async () => (await subjects(alex, "Trash")).length === 0);
  assert.equal((await subjects(alex, "Sent")).length, 1, "what was sent stays");
});

test("mail deleted elsewhere disappears here", options, async () => {
  await smtp().sendMail({ from: "sam@example.test", to: "alex@example.test", subject: "Short-lived", text: "x" });
  await until("it arrives", async () => (await threads()).some((x) => x.subject === "Short-lived"));
  await alex.mailboxOpen("INBOX");
  await alex.messageDelete("1:*");
  await call("/app/sync", {});
  await until("it leaves", async () => (await threads()).length === 0);
});

test("removing the account forgets everything", options, async () => {
  await call(`/app/accounts/${accountId}`, {}, "DELETE");
  assert.deepEqual((await call("/app/mailbox")).accounts, []);
});
