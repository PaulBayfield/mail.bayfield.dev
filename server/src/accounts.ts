// Mail accounts: their record, their credentials, and connecting to their servers.

import { ImapFlow, type ImapFlowOptions } from "imapflow";
import nodemailer from "nodemailer";
import { ALLOW_INSECURE_MAIL } from "./config.ts";
import type { PhotosState } from "./photos.ts";
import { decrypt, encrypt } from "./crypto.ts";
import { sql } from "./db.ts";
import { refresh, type OAuthProvider, type Security, type Servers, type Tokens } from "./providers.ts";

export interface Account extends Servers {
  id: string;
  userId: string;
  provider: OAuthProvider | "imap" | "demo";
  email: string;
  name: string;
  label: string;
  color: string;
  /** HTML (or plain text, from before). Only the app shows it, and cleans it when it does. */
  signature: string;
  /** Also under answers and forwards. */
  signatureReplies: boolean;
  /** How the last connection was protected: see quantum.ts. */
  encryption: string;
  /** Google accounts: whether the photos of its contacts can be read. */
  photos: PhotosState;
  position: number;
  username: string;
  secret: string;
  status: "new" | "ok" | "error" | "auth";
  error: string;
  syncedAt: Date | null;
}

/** Shared with the app's colour picker (src/lib/api.ts). */
export const COLORS = ["#4285f4", "#33b679", "#f6bf26", "#e67c73", "#8e24aa", "#f4511e", "#039be5", "#616161", "#3f51b5", "#0b8043", "#d50000", "#7986cb"];

export async function getAccount(id: string, userId?: string): Promise<Account | undefined> {
  const [a] = await sql<Account[]>`SELECT * FROM accounts WHERE id = ${id} ${userId === undefined ? sql`` : sql`AND user_id = ${userId}`}`;
  return a;
}

type Auth = { user: string; pass: string } | { user: string; accessToken: string };

const refreshing = new Map<string, Promise<Auth>>();

/** What to sign in with; OAuth access tokens are renewed a few minutes before they end. */
export function credentials(account: Account): Promise<Auth> {
  // The sync, a sent message and an opened one may ask at once: one renewal for all.
  let p = refreshing.get(account.id);
  if (!p) {
    p = load(account).finally(() => refreshing.delete(account.id));
    refreshing.set(account.id, p);
  }
  return p;
}

async function load({ id }: Account): Promise<Auth> {
  const account = await getAccount(id);
  if (!account) throw new Error("This account was removed");
  if (account.provider !== "google" && account.provider !== "microsoft") {
    return { user: account.username || account.email, pass: decrypt<{ password: string }>(account.secret).password };
  }
  let tokens = decrypt<Tokens>(account.secret);
  if (tokens.expiresAt < Date.now() + 5 * 60_000) {
    tokens = await refresh(account.provider, tokens);
    await sql`UPDATE accounts SET secret = ${encrypt(tokens)} WHERE id = ${id}`;
  }
  return { user: account.email, accessToken: tokens.accessToken };
}

const tls = ALLOW_INSECURE_MAIL ? { rejectUnauthorized: false } : {};

export function imapClient(s: Servers, auth: Auth, options: ImapFlowOptions = {}) {
  const client = new ImapFlow({
    host: s.imapHost,
    port: s.imapPort,
    secure: s.imapSecurity === "tls",
    // STARTTLS is required, not "if the server offers it": anyone on the way could remove the offer.
    ...(s.imapSecurity === "tls" ? {} : { doSTARTTLS: s.imapSecurity === "starttls" }),
    auth,
    tls,
    logger: false,
    clientInfo: { name: "Mail" },
    ...options,
  });
  // Without a listener, a dropped connection would end the process. Whoever is waiting gets the error.
  client.on("error", () => {});
  return client;
}

export function smtpTransport(s: Servers, auth: Auth) {
  return nodemailer.createTransport({
    host: s.smtpHost,
    port: s.smtpPort,
    secure: s.smtpSecurity === "tls",
    requireTLS: s.smtpSecurity === "starttls",
    ignoreTLS: s.smtpSecurity === "none",
    auth: "accessToken" in auth ? { type: "OAuth2", user: auth.user, accessToken: auth.accessToken } : auth,
    tls,
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
    socketTimeout: 120_000,
  });
}

export const securityAllowed = (s: Security) => s !== "none" || ALLOW_INSECURE_MAIL;

/** A readable reason, from what IMAP and SMTP libraries throw. */
export function reason(e: unknown): string {
  const err = e as { responseText?: string; response?: unknown; code?: string; message?: string; authenticationFailed?: boolean };
  if (err.authenticationFailed || err.code === "EAUTH") {
    const detail = err.responseText ?? (typeof err.response === "string" ? err.response : "");
    return `The server refused the sign-in${detail ? `: ${detail.slice(0, 200)}` : ""}`;
  }
  if (err.code === "ENOTFOUND") return "This server doesn't exist";
  if (err.code === "ECONNREFUSED") return "The server refused the connection";
  if (err.code === "ETIMEDOUT" || err.code === "CONNECT_TIMEOUT") return "The server didn't answer";
  return (err.responseText || err.message || "Unknown error").slice(0, 300);
}

/** Signs in to both servers once, before saving an account. Throws what went wrong. */
export async function verify(s: Servers, auth: Auth) {
  const smtp = smtpTransport(s, auth);
  const check = async (kind: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (e) {
      throw new Error(`${kind}: ${reason(e)}`);
    }
  };
  try {
    await Promise.all([
      check("IMAP", () => imapClient(s, auth, { verifyOnly: true, connectionTimeout: 20_000 }).connect()),
      check("SMTP", () => smtp.verify()),
    ]);
  } finally {
    smtp.close();
  }
}
