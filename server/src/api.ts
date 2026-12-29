// The app's API for a signed-in user: mail accounts, the mailbox, and the shared pages' routes
// (profile, sessions, updates). Conversations are in threads.ts, writing in drafts.ts.

import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { COLORS, getAccount, reason, securityAllowed, verify, type Account } from "./accounts.ts";
import { requireUser, type AppEnv } from "./auth.ts";
import { ALLOW_INSECURE_MAIL, APP_VERSION, MAX_ATTACHMENTS_MB, SESSION_MAX_DAYS, UPDATE_CHECK, google, microsoft, oidc } from "./config.ts";
import { encrypt, sha256 } from "./crypto.ts";
import { sql } from "./db.ts";
import { drafts } from "./drafts.ts";
import { subscribe } from "./events.ts";
import { HttpError, bad, body, rateLimit, str } from "./http.ts";
import { SECURITIES, consentUrl, discover, exchangeCode, isOAuthProvider, oauthClient, type Security, type Servers } from "./providers.ts";
import { DURATIONS, TOO_RECENT, canRevoke, isDuration, rememberDays, sessionExpiry } from "./sessions.ts";
import { startAccount, stopAccount, wake } from "./sync.ts";
import { isId, threads } from "./threads.ts";
import { RELEASES_URL, updateStatus } from "./updates.ts";
import { meView } from "./users.ts";

export const api = new Hono<AppEnv>();
api.use("*", requireUser);
api.route("/", threads);
api.route("/", drafts);

// --- Accounts ---

/** Everything the sidebar shows: the accounts, their folders, what's unread. */
api.get("/mailbox", async (c) => {
  const userId = c.get("user").id;
  const [accounts, folders, [{ drafts: draftCount }]] = await Promise.all([
    sql<Account[]>`SELECT * FROM accounts WHERE user_id = ${userId} ORDER BY position, id`,
    sql<{ id: string; accountId: string; name: string; path: string; role: string | null; unread: number }[]>`
      SELECT f.id, f.account_id, f.name, f.path, f.role,
        (SELECT count(DISTINCT m.thread_id)::int FROM messages m WHERE m.folder_id = f.id AND NOT m.seen AND NOT m.removed) AS unread
      FROM folders f JOIN accounts a ON a.id = f.account_id WHERE a.user_id = ${userId} ORDER BY f.name`,
    sql<{ drafts: number }[]>`SELECT count(*)::int AS drafts FROM drafts WHERE user_id = ${userId}`,
  ]);
  return c.json({ drafts: draftCount, accounts: accounts.map((a) => ({ ...accountView(a), folders: folders.filter((f) => f.accountId === a.id).map(({ accountId: _, ...f }) => f) })) });
});

/** An account without its credentials. */
function accountView({ secret: _s, userId: _u, ...a }: Account) {
  return a;
}

async function own(id: string, userId: string) {
  const a = isId(id) ? await getAccount(id, userId) : undefined;
  if (!a) throw new HttpError(404, "This account doesn't exist anymore");
  return a;
}

const emailOf = (v: unknown) => {
  const email = str(v, 320).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad("That email address doesn't look right");
  return email;
};

/** The next account's colour: the first one not taken. */
async function nextColor(userId: string) {
  const taken = new Set((await sql<{ color: string }[]>`SELECT color FROM accounts WHERE user_id = ${userId}`).map((a) => a.color));
  return COLORS.find((x) => !taken.has(x)) ?? COLORS[0];
}

api.post("/accounts/discover", async (c) => {
  rateLimit(c, "discover", 60, 10 * 60_000);
  return c.json(await discover(emailOf((await body(c)).email)));
});

function serversFrom(b: Record<string, unknown>): Servers {
  const host = (v: unknown) => {
    const h = str(v, 255).toLowerCase();
    if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(h)) throw bad("That server name doesn't look right");
    return h;
  };
  const port = (v: unknown) => {
    const p = Number(v);
    if (!Number.isInteger(p) || p < 1 || p > 65535) throw bad("That port doesn't look right");
    return p;
  };
  const security = (v: unknown) => {
    const s = SECURITIES.find((x) => x === v) as Security | undefined;
    if (!s || !securityAllowed(s)) throw bad("Pick TLS or STARTTLS");
    return s;
  };
  return {
    imapHost: host(b.imapHost), imapPort: port(b.imapPort), imapSecurity: security(b.imapSecurity),
    smtpHost: host(b.smtpHost), smtpPort: port(b.smtpPort), smtpSecurity: security(b.smtpSecurity),
  };
}

/** Connects an account with a password; also signs an existing one in again. */
api.post("/accounts", async (c) => {
  rateLimit(c, "connect", 30, 10 * 60_000);
  const user = c.get("user");
  const b = await body(c);
  const email = emailOf(b.email);
  const password = typeof b.password === "string" ? b.password.slice(0, 1000) : "";
  if (!password) throw bad("Type the password");
  const servers = serversFrom(b);
  const username = str(b.username, 320) || email;
  // App passwords are shown in groups of four: the spaces aren't part of them.
  const pass = /^([a-z]{4} ){3}[a-z]{4}$/.test(password.trim()) ? password.replaceAll(" ", "") : password;
  await verify(servers, { user: username, pass }).catch((e) => {
    throw bad(reason(e));
  });
  const values = { ...servers, username, provider: "imap", secret: encrypt({ password: pass }), status: "new", error: "" };
  const [account] = await sql<Account[]>`
    INSERT INTO accounts ${sql({ ...values, userId: user.id, email, name: str(b.name, 100) || user.name, color: await nextColor(user.id) } as never)}
    ON CONFLICT (user_id, email) DO UPDATE SET ${sql(values as never)} RETURNING *`;
  await startAccount(account);
  return c.json(accountView(account), 201);
});

api.patch("/accounts/:id", async (c) => {
  const a = await own(c.req.param("id"), c.get("user").id);
  const b = await body(c);
  const patch: Record<string, unknown> = {};
  if (b.name !== undefined) patch.name = str(b.name, 100).replace(/[\r\n]+/g, " ");
  if (b.label !== undefined) patch.label = str(b.label, 40);
  if (b.signature !== undefined) patch.signature = str(b.signature, 200_000);
  if (typeof b.signatureReplies === "boolean") patch.signatureReplies = b.signatureReplies;
  if (b.color !== undefined) {
    if (!COLORS.includes(b.color as string)) throw bad();
    patch.color = b.color;
  }
  if (b.position !== undefined && Number.isInteger(b.position)) patch.position = b.position;
  if (Object.keys(patch).length) await sql`UPDATE accounts SET ${sql(patch)} WHERE id = ${a.id}`;
  return c.json(accountView((await getAccount(a.id))!));
});

/** Forgets an account here; nothing changes on its mail server. */
api.delete("/accounts/:id", async (c) => {
  const a = await own(c.req.param("id"), c.get("user").id);
  await stopAccount(a.id);
  await sql`DELETE FROM accounts WHERE id = ${a.id}`;
  return c.json({ ok: true });
});

/** Checks for mail now, in one account or all of them. */
api.post("/sync", async (c) => {
  rateLimit(c, "sync", 60, 60_000);
  for (const a of await sql<{ id: string }[]>`SELECT id FROM accounts WHERE user_id = ${c.get("user").id}`) wake(a.id, "all");
  return c.json({ ok: true });
});

// --- Connecting a Google or Microsoft mailbox ---

/** The consent page's address. The desktop app opens it in the browser, so it isn't a redirect. */
api.post("/connect/:provider", async (c) => {
  const provider = c.req.param("provider");
  if (!isOAuthProvider(provider) || !oauthClient(provider)) throw new HttpError(404, "This sign-in isn't configured on the server");
  const { url, state, verifier } = consentUrl(provider, str((await body(c)).email, 320) || undefined);
  await sql`INSERT INTO connect_states (state, user_id, provider, verifier, expires_at) VALUES (${sha256(state)}, ${c.get("user").id}, ${provider}, ${verifier}, ${new Date(Date.now() + 10 * 60_000)})`;
  return c.json({ url });
});

api.get("/connect/:provider/callback", async (c) => {
  const provider = c.req.param("provider");
  const user = c.get("user");
  const back = (params: Record<string, string>) => c.redirect(`/?${new URLSearchParams({ settings: "accounts", ...params })}`);
  const { code, state, error, error_description } = c.req.query();
  if (error) return back({ connect_error: error === "access_denied" ? "The access was refused" : error_description || error });
  // Only for the user who started it: a link from someone else can't attach their mailbox here.
  const [saved] = await sql<{ verifier: string }[]>`
    DELETE FROM connect_states WHERE state = ${sha256(state ?? "")} AND user_id = ${user.id} AND provider = ${provider} AND expires_at > now() RETURNING verifier`;
  if (!saved || !code || !isOAuthProvider(provider)) return back({ connect_error: "This sign-in has expired. Try again." });
  try {
    const { email, name, servers, tokens } = await exchangeCode(provider, code, saved.verifier);
    const values = { ...servers, provider, username: email, secret: encrypt(tokens), status: "new", error: "", photos: "" };
    const [account] = await sql<Account[]>`
      INSERT INTO accounts ${sql({ ...values, userId: user.id, email, name: name || user.name, color: await nextColor(user.id) } as never)}
      ON CONFLICT (user_id, email) DO UPDATE SET ${sql(values as never)} RETURNING *`;
    await startAccount(account);
    return back({ connected: email });
  } catch (e) {
    console.warn(`Connecting a ${provider} account failed:`, e);
    return back({ connect_error: reason(e) });
  }
});

// --- Address suggestions ---

api.get("/contacts", async (c) => {
  const q = str(c.req.query("q"), 100).replace(/[\\%_]/g, "\\$&");
  if (!q) return c.json([]);
  return c.json(await sql`
    SELECT name, address FROM contacts
    WHERE user_id = ${c.get("user").id} AND (sent > 0 OR received > 0) AND (address ILIKE ${`%${q}%`} OR name ILIKE ${`%${q}%`})
      AND (sent > 0 OR address !~ '^(no-?reply|do-?not-?reply|notifications?|mailer-daemon|bounce)')
    ORDER BY (address ILIKE ${`${q}%`} OR name ILIKE ${`${q}%`}) DESC, sent DESC, received DESC, last_at DESC LIMIT 8`);
});

// --- Live updates (Server-Sent Events) ---

api.get("/events", (c) =>
  streamSSE(c, async (stream) => {
    const closed = new Promise<void>((resolve) => stream.onAbort(resolve));
    const unsubscribe = subscribe(c.get("user").id, (e) => void stream.writeSSE({ event: "update", data: JSON.stringify(e) }).catch(() => {}));
    await stream.writeSSE({ event: "ready", data: "" });
    // Proxies (Cloudflare) close connections that stay silent too long.
    while (!stream.aborted && !stream.closed) {
      await Promise.race([stream.sleep(25_000), closed]);
      if (stream.aborted || stream.closed) break;
      await stream.writeSSE({ event: "ping", data: "" }).catch(() => {});
    }
    unsubscribe();
  }),
);

// --- Profile ---

api.patch("/profile", (c) => c.json(meView(c.get("user"))));

api.post("/profile/delete-account", async (c) => {
  const user = c.get("user");
  if (str((await body(c)).confirm) !== user.id) throw bad("Type your username to confirm");
  for (const a of await sql<{ id: string }[]>`SELECT id FROM accounts WHERE user_id = ${user.id}`) await stopAccount(a.id);
  await sql`DELETE FROM users WHERE id = ${user.id}`;
  return c.json({ ok: true });
});

// --- Sessions ---

api.get("/sessions", async (c) => {
  const current = c.get("session").id;
  const rows = await sql<{ id: string; method: string; userAgent: string; ip: string; createdAt: Date; lastSeenAt: Date }[]>`
    SELECT id, method, user_agent, ip, created_at, last_seen_at FROM sessions
    WHERE user_id = ${c.get("user").id} AND expires_at > now()
    ORDER BY last_seen_at DESC`;
  // The id is the token's hash; hash it again so the page never sees anything a cookie could be checked against.
  return c.json(rows.map((r) => ({ ...r, id: sha256(r.id).slice(0, 24), current: r.id === current, revocable: r.id !== current && canRevoke(c.get("session").createdAt.getTime(), r.createdAt.getTime()) })));
});

/** How long this device stays signed in without activity. */
api.get("/session-duration", (c) => c.json({ days: c.get("session").idleDays, choices: DURATIONS, maxDays: SESSION_MAX_DAYS }));

api.patch("/session-duration", async (c) => {
  const { days } = await body(c);
  if (!isDuration(days)) throw bad("Pick one of the offered durations");
  const s = c.get("session");
  await sql`UPDATE sessions SET idle_days = ${days}, expires_at = ${sessionExpiry(s.createdAt.getTime(), days)} WHERE id = ${s.id}`;
  rememberDays(c, days);
  return c.json({ ok: true });
});

api.delete("/sessions/:id", async (c) => {
  const user = c.get("user");
  const rows = await sql<{ id: string; createdAt: Date }[]>`SELECT id, created_at FROM sessions WHERE user_id = ${user.id}`;
  const target = rows.find((r) => sha256(r.id).slice(0, 24) === c.req.param("id"));
  if (target && !canRevoke(c.get("session").createdAt.getTime(), target.createdAt.getTime())) throw new HttpError(403, TOO_RECENT);
  if (target) await sql`DELETE FROM sessions WHERE id = ${target.id}`;
  return c.json({ ok: true });
});

api.post("/sessions/revoke-others", async (c) => {
  const { id, createdAt } = c.get("session");
  // Only the sessions this one may sign out (see canRevoke).
  const rows = await sql<{ id: string; createdAt: Date }[]>`SELECT id, created_at FROM sessions WHERE user_id = ${c.get("user").id} AND id <> ${id}`;
  for (const r of rows) if (canRevoke(createdAt.getTime(), r.createdAt.getTime())) await sql`DELETE FROM sessions WHERE id = ${r.id}`;
  return c.json({ ok: true });
});

// --- Server ---

api.get("/server", (c) =>
  c.json({
    oidc: oidc ? { name: oidc.name } : null,
    google: !!google,
    microsoft: !!microsoft,
    insecure: ALLOW_INSECURE_MAIL,
    maxAttachmentsMb: MAX_ATTACHMENTS_MB,
    version: APP_VERSION,
  }),
);

/** Whether a newer release is out. `?refresh=1` skips the cache (the "Check for updates" button). */
api.get("/updates", async (c) => {
  if (!UPDATE_CHECK) {
    return c.json({ current: APP_VERSION, latest: null, available: false, releasesUrl: RELEASES_URL, checkedAt: null, disabled: true });
  }
  const refresh = c.req.query("refresh") === "1";
  if (refresh) rateLimit(c, "update-check", 10, 60 * 60_000);
  return c.json(await updateStatus(refresh));
});
