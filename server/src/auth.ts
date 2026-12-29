// Sessions, and sign-in with Authentik (OIDC authorization code + PKCE): the only way in.
// Multi-factor authentication is the identity provider's job.
//
// The session cookie holds a random token; the database only stores its SHA-256.

import { createHash } from "node:crypto";
import { Hono, type Context, type Next } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { sql } from "./db.ts";
import { DEV_LOGIN_USER, PUBLIC_URL, SECURE_COOKIES, SESSION_MAX_DAYS, oidc } from "./config.ts";
import { preferredDays, sessionExpiry } from "./sessions.ts";
import { randomToken, sha256 } from "./crypto.ts";
import { HttpError, body, clientIp, rateLimit, str } from "./http.ts";
import { freeUsername, getUser, meView, type User } from "./users.ts";

export interface Session {
  id: string;
  userId: string;
  method: string;
  createdAt: Date;
  idleDays: number;
}

export type AppEnv = { Variables: { user: User; session: Session } };

const COOKIE = SECURE_COOKIES ? "__Host-mail" : "mail";

// --- Sessions ---

/** Opens a session and returns its token. */
async function createSession(c: Context, user: User, method: string) {
  const token = randomToken();
  const idleDays = preferredDays(c);
  const expires = sessionExpiry(Date.now(), idleDays);
  await sql`
    INSERT INTO sessions (id, user_id, method, user_agent, ip, idle_days, expires_at)
    VALUES (${sha256(token)}, ${user.id}, ${method}, ${str(c.req.header("User-Agent"), 300)}, ${clientIp(c)}, ${idleDays}, ${expires})`;
  await sql`UPDATE users SET last_seen_at = now() WHERE id = ${user.id}`;
  return token;
}

async function startSession(c: Context, user: User, method: string) {
  const token = await createSession(c, user, method);
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    secure: SECURE_COOKIES,
    sameSite: "Lax",
    path: "/",
    // The cookie lasts as long as a session can; the database decides when it ends.
    maxAge: SESSION_MAX_DAYS * 24 * 60 * 60,
  });
}

async function currentSession(c: Context): Promise<(Session & { user: User }) | null> {
  // The desktop app sends its session in a header; browsers, the cookie.
  const token = c.req.header("Authorization")?.match(/^Bearer (\S+)$/)?.[1] ?? getCookie(c, COOKIE);
  if (!token) return null;
  const [s] = await sql<(Session & { expiresAt: Date; lastSeenAt: Date })[]>`
    SELECT id, user_id, method, idle_days, created_at, expires_at, last_seen_at FROM sessions WHERE id = ${sha256(token)}`;
  // The maximum age also covers sessions opened before it existed (or before it was lowered).
  if (!s || s.expiresAt < new Date() || sessionExpiry(s.createdAt.getTime(), s.idleDays) < new Date()) return null;
  const user = await getUser(s.userId);
  if (!user) return null;
  // Slide the idle expiry, at most once a minute per session.
  if (Date.now() - s.lastSeenAt.getTime() > 60_000) {
    const expires = sessionExpiry(s.createdAt.getTime(), s.idleDays);
    await sql`UPDATE sessions SET last_seen_at = now(), expires_at = ${expires}, ip = ${clientIp(c)} WHERE id = ${s.id}`;
    await sql`UPDATE users SET last_seen_at = now() WHERE id = ${user.id}`;
  }
  return { ...s, user };
}

export async function requireUser(c: Context<AppEnv>, next: Next) {
  const s = await currentSession(c);
  if (!s) throw new HttpError(401, "Not signed in");
  c.set("user", s.user);
  c.set("session", s);
  await next();
}

/**
 * Cookie-authenticated writes must come from the app itself. Browsers send Origin on every
 * cross-site POST, so a mismatch means another site is trying to act as the user.
 */
export async function sameOrigin(c: Context, next: Next) {
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && getCookie(c, COOKIE)) {
    const origin = c.req.header("Origin");
    const site = c.req.header("Sec-Fetch-Site");
    const allowed = new URL(PUBLIC_URL).origin;
    if ((origin && origin !== allowed && !isDevOrigin(origin)) || (!origin && site && site !== "same-origin" && site !== "none")) {
      throw new HttpError(403, "Cross-site request blocked");
    }
  }
  await next();
}

const isDevOrigin = (o: string) => process.env.NODE_ENV !== "production" && /^http:\/\/localhost:\d+$/.test(o);

// --- OIDC ---

interface Discovery {
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
  end_session_endpoint?: string;
  issuer: string;
}
let discovery: Promise<Discovery> | null = null;
function discover(): Promise<Discovery> {
  if (!oidc) throw new HttpError(404, "Single sign-on isn't configured");
  const url = `${oidc.issuer}/.well-known/openid-configuration`;
  discovery ??= fetch(url)
    .then((r) => {
      if (!r.ok) throw new Error(`OIDC discovery failed (${r.status} from ${JSON.stringify(url)}): check OIDC_ISSUER`);
      return r.json() as Promise<Discovery>;
    })
    .catch((e) => {
      discovery = null;
      throw e;
    });
  return discovery;
}

const challenge = (verifier: string) => createHash("sha256").update(verifier).digest().toString("base64url");

function decodeJwt(token: string): Record<string, unknown> {
  const payload = token.split(".")[1];
  if (!payload) throw new HttpError(400, "Malformed ID token");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

interface Claims {
  sub: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  preferred_username?: string;
  groups?: string[];
}

/**
 * Finds (or creates) the account for a provider identity. An account that was never signed into
 * is claimed by email, then by username:
 * every identity comes from your own provider, so a matching name is the same person.
 */
async function oidcUser(claims: Claims): Promise<User> {
  const cfg = oidc;
  if (!cfg) throw new HttpError(404, "Single sign-on isn't configured");
  const groups = Array.isArray(claims.groups) ? claims.groups : [];
  if (cfg.allowedGroups.length && !groups.some((g) => cfg.allowedGroups.includes(g))) {
    throw new HttpError(403, "Your account isn't allowed to use Mail.");
  }
  const signedIn = async (id: string) => (await getUser(id))!;
  const claim = async (u: User) => {
    await sql`UPDATE users SET oidc_sub = ${claims.sub} WHERE id = ${u.id}`;
    return signedIn(u.id);
  };

  const [bySub] = await sql<User[]>`SELECT * FROM users WHERE oidc_sub = ${claims.sub}`;
  if (bySub) return signedIn(bySub.id);

  // Authentik marks every email unverified by default, so the flag isn't checked: the
  // provider is your own, like the username match below.
  const email = claims.email?.toLowerCase();
  if (email) {
    const [byEmail] = await sql<User[]>`SELECT * FROM users WHERE lower(email) = ${email} AND oidc_sub IS NULL`;
    if (byEmail) return claim(byEmail);
  }
  if (claims.preferred_username) {
    const [byName] = await sql<User[]>`SELECT * FROM users WHERE lower(id) = lower(${claims.preferred_username}) AND oidc_sub IS NULL`;
    if (byName) return claim(byName);
  }

  const [{ count }] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM users`;
  if (count > 0 && !cfg.autoCreate) throw new HttpError(403, "New accounts are closed on this server.");
  const id = await freeUsername(claims.preferred_username || email?.split("@")[0] || "user");
  const [emailTaken] = email ? await sql`SELECT 1 FROM users WHERE lower(email) = ${email}` : [];
  await sql`
    INSERT INTO users (id, name, email, oidc_sub)
    VALUES (${id}, ${claims.name ?? ""}, ${email && !emailTaken ? email : null}, ${claims.sub})`;
  return (await getUser(id))!;
}

// --- Routes ---

export const authRoutes = new Hono<AppEnv>();

authRoutes.get("/config", (c) => c.json({ oidc: oidc ? { name: oidc.name } : null, dev: !!DEV_LOGIN_USER }));

authRoutes.post("/logout", async (c) => {
  const token = c.req.header("Authorization")?.match(/^Bearer (\S+)$/)?.[1] ?? getCookie(c, COOKIE);
  if (token) await sql`DELETE FROM sessions WHERE id = ${sha256(token)}`;
  deleteCookie(c, COOKIE, { path: "/", secure: SECURE_COOKIES });
  return c.json({ ok: true });
});

authRoutes.get("/oidc/start", async (c) => {
  const d = await discover();
  const state = randomToken(24);
  const verifier = randomToken(48);
  const nonce = randomToken(16);
  await sql`DELETE FROM oidc_states WHERE expires_at < now()`;
  await sql`
    INSERT INTO oidc_states (state, verifier, nonce, return_to, expires_at)
    VALUES (${state}, ${verifier}, ${nonce}, ${desktopPath(c.req.query("return"))}, ${new Date(Date.now() + 10 * 60_000)})`;
  const url = new URL(d.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: oidc!.clientId,
    redirect_uri: oidc!.redirectUri,
    scope: "openid profile email",
    state,
    nonce,
    code_challenge: challenge(verifier),
    code_challenge_method: "S256",
  }).toString();
  return c.redirect(url.toString());
});

authRoutes.get("/oidc/callback", async (c) => {
  const fail = (message: string) => c.redirect(`/?signin_error=${encodeURIComponent(message)}`);
  const { code, state, error, error_description } = c.req.query();
  if (error) return fail(error_description || error);
  if (!code || !state) return fail("The sign-in response was incomplete.");
  const [saved] = await sql<{ verifier: string; nonce: string; returnTo: string }[]>`
    DELETE FROM oidc_states WHERE state = ${state} AND expires_at > now() RETURNING verifier, nonce, return_to`;
  if (!saved) return fail("This sign-in link has expired. Try again.");

  try {
    const d = await discover();
    const tokenRes = await fetch(d.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: oidc!.redirectUri,
        client_id: oidc!.clientId,
        client_secret: oidc!.clientSecret,
        code_verifier: saved.verifier,
      }),
    });
    const token = (await tokenRes.json().catch(() => ({}))) as { access_token?: string; id_token?: string; error_description?: string };
    if (!tokenRes.ok || !token.access_token || !token.id_token) throw new Error(token.error_description ?? `Token exchange failed (${tokenRes.status})`);

    // The ID token came straight from the token endpoint over TLS, so checking its claims is enough (OIDC Core 3.1.3.7).
    const id = decodeJwt(token.id_token);
    const aud = Array.isArray(id.aud) ? id.aud : [id.aud];
    if (id.iss !== d.issuer || !aud.includes(oidc!.clientId) || id.nonce !== saved.nonce) throw new Error("The ID token doesn't match this app");
    if (typeof id.exp === "number" && id.exp * 1000 < Date.now() - 60_000) throw new Error("The ID token has expired");

    const infoRes = await fetch(d.userinfo_endpoint, { headers: { Authorization: `Bearer ${token.access_token}` } });
    const info = (await infoRes.json().catch(() => ({}))) as Claims;
    if (!infoRes.ok || info.sub !== id.sub) throw new Error("Couldn't read your profile from the provider");

    const user = await oidcUser({ ...info, groups: info.groups ?? (id.groups as string[] | undefined) });
    await startSession(c, user, "oidc");
    return c.redirect(saved.returnTo || "/");
  } catch (e) {
    console.warn("OIDC sign-in failed:", e);
    return fail(e instanceof Error ? e.message : "Sign-in failed");
  }
});

/** Local development only (see DEV_LOGIN_USER): signs in without the identity provider. */
authRoutes.post("/dev-login", async (c) => {
  await startSession(c, await devUser(), "dev");
  return c.json({ ok: true });
});

async function devUser(): Promise<User> {
  if (!DEV_LOGIN_USER) throw new HttpError(404, "Not found");
  await sql`INSERT INTO users (id, name) VALUES (${DEV_LOGIN_USER}, ${DEV_LOGIN_USER}) ON CONFLICT DO NOTHING`;
  return (await getUser(DEV_LOGIN_USER))!;
}

// --- The desktop app ---
//
// It opens /desktop in the browser, where the user is (or gets) signed in, and receives a one-time
// code on a loopback port, as Google's own desktop flow does. PKCE ties the code to the app that asked.

const DESKTOP_PATH = "/api/auth/desktop";
/** Only the desktop sign-in may be returned to: anything else would be an open redirect. */
const desktopPath = (path: string | undefined) => (path?.startsWith(`${DESKTOP_PATH}?`) ? path : "");

authRoutes.get("/desktop", async (c) => {
  const { port, state, challenge: codeChallenge } = c.req.query();
  if (!/^\d{4,5}$/.test(port ?? "") || Number(port) > 65535 || !/^[\w-]{16,128}$/.test(state ?? "") || !/^[\w-]{43}$/.test(codeChallenge ?? "")) throw new HttpError(400, "Open this page from the desktop app");
  let user = (await currentSession(c))?.user;
  if (!user && oidc) return c.redirect(`/api/auth/oidc/start?${new URLSearchParams({ return: `${DESKTOP_PATH}?${new URLSearchParams({ port, state, challenge: codeChallenge })}` })}`);
  user ??= await devUser();
  const code = randomToken();
  await sql`DELETE FROM desktop_codes WHERE expires_at < now()`;
  await sql`INSERT INTO desktop_codes (code, user_id, challenge, expires_at) VALUES (${sha256(code)}, ${user.id}, ${codeChallenge}, ${new Date(Date.now() + 2 * 60_000)})`;
  return c.redirect(`http://127.0.0.1:${port}/?${new URLSearchParams({ code, state })}`);
});

authRoutes.post("/desktop/token", async (c) => {
  rateLimit(c, "desktop-token", 20, 10 * 60_000);
  const b = await body(c);
  const [row] = await sql<{ userId: string; challenge: string }[]>`
    DELETE FROM desktop_codes WHERE code = ${sha256(str(b.code))} AND expires_at > now() RETURNING user_id, challenge`;
  if (!row || challenge(str(b.verifier)) !== row.challenge) throw new HttpError(400, "This sign-in has expired. Try again.");
  return c.json({ token: await createSession(c, (await getUser(row.userId))!, "desktop") });
});

authRoutes.get("/me", requireUser, (c) => c.json(meView(c.get("user"))));
