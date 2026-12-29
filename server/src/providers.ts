// Where each mail provider's servers are, and signing in to Google and Microsoft mailboxes (OAuth).

import { resolveMx } from "node:dns/promises";
import { createHash } from "node:crypto";
import { PUBLIC_URL, google, microsoft } from "./config.ts";
import { randomToken } from "./crypto.ts";

export const SECURITIES = ["tls", "starttls", "none"] as const;
export type Security = (typeof SECURITIES)[number];
export type OAuthProvider = "google" | "microsoft";

export interface Servers {
  imapHost: string;
  imapPort: number;
  imapSecurity: Security;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: Security;
}

const servers = (imapHost: string, smtpHost: string, smtpPort = 465): Servers => ({
  imapHost,
  imapPort: 993,
  imapSecurity: "tls",
  smtpHost,
  smtpPort,
  smtpSecurity: smtpPort === 465 ? "tls" : "starttls",
});

export const GMAIL = servers("imap.gmail.com", "smtp.gmail.com");
const OUTLOOK = servers("outlook.office365.com", "smtp-mail.outlook.com", 587);
const OFFICE = servers("outlook.office365.com", "smtp.office365.com", 587);

interface Preset {
  domains: RegExp;
  /** The end of the domain's MX hosts, for a custom domain hosted there. */
  mx?: RegExp;
  servers: Servers;
  oauth?: OAuthProvider;
  /** Where to create an app password (the account's own password doesn't work). */
  appPassword?: string;
}

const PRESETS: Preset[] = [
  { domains: /^(gmail|googlemail)\.com$/, mx: /\.(google|googlemail)\.com$/, servers: GMAIL, oauth: "google", appPassword: "https://myaccount.google.com/apppasswords" },
  { domains: /^(outlook|hotmail|live|msn)\.[a-z.]+$/, servers: OUTLOOK, oauth: "microsoft" },
  { domains: /^.+\.onmicrosoft\.com$/, mx: /\.mail\.protection\.outlook\.com$|\.mx\.microsoft$/, servers: OFFICE, oauth: "microsoft" },
  { domains: /^(icloud|me|mac)\.com$/, mx: /\.icloud\.com$/, servers: servers("imap.mail.me.com", "smtp.mail.me.com", 587), appPassword: "https://account.apple.com/account/manage" },
  { domains: /^(yahoo\.[a-z.]+|ymail\.com|rocketmail\.com)$/, servers: servers("imap.mail.yahoo.com", "smtp.mail.yahoo.com"), appPassword: "https://login.yahoo.com/account/security" },
  { domains: /^aol\.com$/, servers: servers("imap.aol.com", "smtp.aol.com"), appPassword: "https://login.aol.com/account/security" },
  { domains: /^fastmail\.(com|fm)$/, mx: /\.messagingengine\.com$/, servers: servers("imap.fastmail.com", "smtp.fastmail.com"), appPassword: "https://app.fastmail.com/settings/security/tokens" },
  { domains: /^orange\.fr$|^wanadoo\.fr$/, servers: servers("imap.orange.fr", "smtp.orange.fr") },
  { domains: /^free\.fr$/, servers: servers("imap.free.fr", "smtp.free.fr") },
  { domains: /^sfr\.fr$|^neuf\.fr$/, servers: servers("imap.sfr.fr", "smtp.sfr.fr") },
  { domains: /^laposte\.net$/, servers: servers("imap.laposte.net", "smtp.laposte.net") },
  { domains: /^bbox\.fr$/, servers: servers("imap.bbox.fr", "smtp.bbox.fr") },
  { domains: /^gmx\.(com|net|fr|de)$/, servers: servers("imap.gmx.com", "mail.gmx.com") },
  { domains: /^zoho\.(com|eu)$/, mx: /\.zoho\.(com|eu)$/, servers: servers("imap.zoho.com", "smtp.zoho.com") },
  { domains: /^infomaniak\.com$|^ik\.me$/, mx: /\.infomaniak\.ch$/, servers: servers("mail.infomaniak.com", "mail.infomaniak.com") },
  { domains: /^ovh\.(com|net)$/, mx: /\.mail\.ovh\.net$/, servers: servers("ssl0.ovh.net", "ssl0.ovh.net") },
  { domains: /^gandi\.net$/, mx: /\.mail\.gandi\.net$/, servers: servers("mail.gandi.net", "mail.gandi.net") },
];

export interface Discovery {
  servers: Servers;
  /** Signing in with Google or Microsoft: how to connect this address, when the server has a client for it. */
  oauth: OAuthProvider | null;
  oauthReady: boolean;
  appPassword: string | null;
}

/** The servers of an address: known providers, then the domain's MX, then Mozilla's database, then a guess. */
export async function discover(email: string): Promise<Discovery> {
  const domain = email.split("@")[1].toLowerCase();
  const answer = (p: Preset): Discovery => ({
    servers: p.servers,
    oauth: p.oauth ?? null,
    oauthReady: !!p.oauth && !!oauthClient(p.oauth),
    appPassword: p.appPassword ?? null,
  });
  const known = PRESETS.find((p) => p.domains.test(domain));
  if (known) return answer(known);

  const mx = await resolveMx(domain).catch(() => []);
  const hosted = PRESETS.find((p) => p.mx && mx.some((r) => p.mx!.test(r.exchange.toLowerCase())));
  if (hosted) return answer(hosted);

  const found = await autoconfig(domain).catch(() => null);
  return { servers: found ?? servers(`imap.${domain}`, `smtp.${domain}`), oauth: null, oauthReady: false, appPassword: null };
}

/** Mozilla's database of mail providers (only the domain is sent). */
async function autoconfig(domain: string): Promise<Servers | null> {
  const res = await fetch(`https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(domain)}`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) return null;
  const xml = await res.text();
  const read = (tag: "incomingServer" | "outgoingServer", type: string) => {
    for (const [, body] of xml.matchAll(new RegExp(`<${tag} type="${type}">([\\s\\S]*?)</${tag}>`, "g"))) {
      const get = (name: string) => body.match(new RegExp(`<${name}>([^<]+)<`))?.[1].trim() ?? "";
      const socket = get("socketType");
      const host = get("hostname");
      if (/^[a-z0-9.-]+$/i.test(host) && socket !== "plain") return { host, port: Number(get("port")), security: (socket === "STARTTLS" ? "starttls" : "tls") as Security };
    }
    return null;
  };
  const imap = read("incomingServer", "imap");
  const smtp = read("outgoingServer", "smtp");
  if (!imap || !smtp) return null;
  return { imapHost: imap.host, imapPort: imap.port, imapSecurity: imap.security, smtpHost: smtp.host, smtpPort: smtp.port, smtpSecurity: smtp.security };
}

// --- OAuth ---

const OAUTH = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    // The contacts are for their photos, and can be refused.
    scope: "openid email profile https://mail.google.com/ https://www.googleapis.com/auth/contacts.readonly https://www.googleapis.com/auth/contacts.other.readonly",
    // A refresh token comes only with the consent page.
    extra: { access_type: "offline", prompt: "consent" },
  },
  microsoft: {
    authorize: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scope: "openid email profile offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send",
    extra: { prompt: "select_account" },
  },
};

export const oauthClient = (p: OAuthProvider) => (p === "google" ? google : microsoft);
export const isOAuthProvider = (v: string): v is OAuthProvider => v === "google" || v === "microsoft";
const redirectUri = (p: OAuthProvider) => `${PUBLIC_URL}/api/app/connect/${p}/callback`;

export function consentUrl(provider: OAuthProvider, loginHint?: string) {
  const state = randomToken(24);
  const verifier = randomToken(48);
  const url = new URL(OAUTH[provider].authorize);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: oauthClient(provider)!.clientId,
    redirect_uri: redirectUri(provider),
    scope: OAUTH[provider].scope,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    ...OAUTH[provider].extra,
    ...(loginHint ? { login_hint: loginHint } : {}),
  }).toString();
  return { url: url.toString(), state, verifier };
}

export interface Tokens {
  refreshToken: string;
  accessToken: string;
  /** Milliseconds. */
  expiresAt: number;
}

/** The provider no longer accepts the saved sign-in: the user has to connect the account again. */
export class SignInExpired extends Error {}

async function tokenRequest(provider: OAuthProvider, params: Record<string, string>) {
  const client = oauthClient(provider);
  if (!client) throw new SignInExpired(`This server has no ${provider} client (see server/.env.example)`);
  const res = await fetch(OAUTH[provider].token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: client.clientId, client_secret: client.clientSecret, ...params }),
    signal: AbortSignal.timeout(20_000),
  });
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; id_token?: string; scope?: string; error?: string; error_description?: string };
  if (res.ok && json.access_token) return json;
  const message = (json.error_description ?? json.error ?? `The provider answered ${res.status}`).split(/\r?\n/)[0];
  if (json.error === "invalid_grant" || json.error === "interaction_required") throw new SignInExpired(message);
  throw new Error(message);
}

/** Ends the consent round trip: the tokens, and whose mailbox it is. */
export async function exchangeCode(provider: OAuthProvider, code: string, verifier: string) {
  const json = await tokenRequest(provider, { grant_type: "authorization_code", code, redirect_uri: redirectUri(provider), code_verifier: verifier });
  // Google lets each access be ticked or not.
  if (provider === "google" && json.scope && !json.scope.split(" ").includes("https://mail.google.com/")) throw new Error("Gmail access wasn't ticked on Google's page: try again with it");
  if (!json.refresh_token || !json.id_token) throw new Error("The provider didn't give lasting access. Try again.");
  // Straight from the token endpoint over TLS, so its claims can be read as they are (OIDC Core 3.1.3.7).
  const claims = JSON.parse(Buffer.from(json.id_token.split(".")[1], "base64url").toString("utf8")) as { email?: string; preferred_username?: string; name?: string; tid?: string };
  const email = (claims.email ?? claims.preferred_username ?? "").toLowerCase();
  if (!email.includes("@")) throw new Error("The provider didn't say which address this is");
  // Microsoft's tenant for personal accounts (outlook.com, hotmail.com…).
  const personal = claims.tid === "9188040d-6c67-4c5b-b112-36a304b66dad";
  return {
    email,
    name: claims.name ?? "",
    servers: provider === "google" ? GMAIL : personal ? OUTLOOK : OFFICE,
    tokens: { refreshToken: json.refresh_token, accessToken: json.access_token!, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 } satisfies Tokens,
  };
}

export async function refresh(provider: OAuthProvider, tokens: Tokens): Promise<Tokens> {
  const json = await tokenRequest(provider, { grant_type: "refresh_token", refresh_token: tokens.refreshToken });
  // Microsoft gives a new refresh token each time; Google keeps the first one.
  return { refreshToken: json.refresh_token ?? tokens.refreshToken, accessToken: json.access_token!, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
}
