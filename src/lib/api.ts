// What the server answers (see server/src/api.ts, threads.ts and drafts.ts).

import { api, serverUrl, type ShellUser } from "@paulbayfield/ui";

export { api };
export type Me = ShellUser;

export type Role = "inbox" | "sent" | "drafts" | "trash" | "junk" | "archive" | "all";
export type Security = "tls" | "starttls" | "none";

export interface Folder {
  id: string;
  name: string;
  path: string;
  role: Role | null;
  unread: number;
}

export interface Servers {
  imapHost: string;
  imapPort: number;
  imapSecurity: Security;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: Security;
}

export interface Account extends Servers {
  id: string;
  provider: "google" | "microsoft" | "imap" | "demo";
  email: string;
  name: string;
  label: string;
  color: string;
  signature: string;
  signatureReplies: boolean;
  /** "TLS 1.3, X25519MLKEM768": how its mail server is reached. */
  encryption: string;
  /** Google accounts: whether the photos of its contacts can be read. */
  photos: "" | "ok" | "denied" | "disabled";
  status: "new" | "ok" | "error" | "auth";
  error: string;
  syncedAt: string | null;
  folders: Folder[];
}

export interface Mailbox {
  drafts: number;
  accounts: Account[];
}

export interface Address {
  name: string;
  address: string;
}

export interface Thread {
  /** The conversation. */
  threadId: string;
  /** Its latest message in this list. */
  id: string;
  accountId: string;
  subject: string;
  snippet: string;
  date: string;
  count: number;
  unread: boolean;
  flagged: boolean;
  hasAttachments: boolean;
  people: Address[];
  to: Address[];
}

export interface Attachment {
  part: string;
  name: string;
  type: string;
  size: number;
  cid: string;
  inline: boolean;
}

export interface Message {
  id: string;
  accountId: string;
  subject: string;
  fromName: string;
  fromAddress: string;
  recipients: { to?: Address[]; cc?: Address[]; bcc?: Address[]; replyTo?: Address[] };
  date: string;
  seen: boolean;
  flagged: boolean;
  unsubscribe: string;
  bodyText: string;
  bodyHtml: string;
  bodyLoaded: boolean;
  snippet: string;
  showImages: boolean;
  attachments: Attachment[];
  folders: { id: string; name: string; role: Role | null }[];
}

export interface Conversation {
  id: string;
  accountId: string;
  subject: string;
  messages: Message[];
  /** Why some texts are missing (the mail server couldn't be reached…). */
  error?: string;
}

export interface DraftFile {
  id: string;
  name: string;
  type: string;
  size: number;
  cid: string;
}

export interface Draft {
  id: string;
  accountId: string;
  recipients: { to?: Address[]; cc?: Address[]; bcc?: Address[] };
  subject: string;
  bodyHtml: string;
  quoteHtml: string;
  mode: "new" | "reply" | "forward";
  sourceId: string | null;
  state: "draft" | "queued" | "sending" | "failed";
  error: string;
  updatedAt: string;
  files: DraftFile[];
  warning?: string;
}
export type DraftRow = Omit<Draft, "files" | "quoteHtml"> & { hasAttachments: boolean };

export interface ServerInfo {
  oidc: { name: string } | null;
  google: boolean;
  microsoft: boolean;
  insecure: boolean;
  maxAttachmentsMb: number;
  version: string;
}

export interface Discovery {
  servers: Servers;
  oauth: "google" | "microsoft" | null;
  oauthReady: boolean;
  appPassword: string | null;
}

export type Action = "archive" | "trash" | "junk" | "inbox" | "move" | "read" | "unread" | "star" | "unstar" | "delete";
export type Undo = { id: string; folderId: string; seen: boolean; flagged: boolean }[];

/** The address of something the browser loads by itself (a picture, a download). */
export const mediaUrl = (path: string) => `${serverUrl()}/api/app${path}`;
/** Shared with the server (server/src/technical.ts, threads.ts). */
export interface TechnicalDetails {
  senderIp: string;
  senderHost: string;
  originIp: string;
  returnPath: string;
  replyTo: string;
  mailer: string;
  listId: string;
  spam: string;
  auth: { method: string; result: string; detail: string }[];
  signatures: { domain: string; selector: string; algorithm: string }[];
  hops: { from: string; by: string; ip: string; protocol: string; tls: string; date: string | null; delay: number | null }[];
  messageId: string;
  folder: string;
  uid: string;
  internalDate: string | null;
  size: number;
  flags: string[];
  labels: string[];
  headers: string;
}

export const partUrl = (messageId: string, a: Attachment, download = false) => mediaUrl(`/messages/${messageId}/parts/${a.part}${download ? "?download=1" : ""}`);

/** Shared with the server (server/src/accounts.ts). */
export const COLORS = ["#4285f4", "#33b679", "#f6bf26", "#e67c73", "#8e24aa", "#f4511e", "#039be5", "#616161", "#3f51b5", "#0b8043", "#d50000", "#7986cb"];

export const accountName = (a: Account) => a.label || a.email;
export const isPicture = (type: string) => /^image\/(png|jpe?g|gif|webp|avif|bmp)$/.test(type);
