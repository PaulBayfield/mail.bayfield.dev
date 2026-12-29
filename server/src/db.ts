// PostgreSQL connection and schema migrations.
//
// Columns are snake_case in the database and camelCase in JS (postgres.camel transform). Bigints
// (ids, uids) come back as strings.

import postgres from "postgres";
import { DATABASE_URL } from "./config.ts";

export const sql = postgres(DATABASE_URL, {
  max: Number(process.env.DATABASE_POOL_MAX ?? 10),
  // Close idle connections: each one is a Postgres process holding several MB.
  idle_timeout: 60,
  onnotice: () => {},
  // Columns only: the keys inside jsonb values stay as written.
  transform: { column: postgres.camel.column },
});

const MIGRATIONS: string[] = [
  /* 1: initial schema */ `
  CREATE TABLE users (
    id text PRIMARY KEY,
    name text NOT NULL DEFAULT '',
    email text UNIQUE,
    oidc_sub text UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz
  );

  CREATE TABLE sessions (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    method text NOT NULL,
    user_agent text NOT NULL DEFAULT '',
    ip text NOT NULL DEFAULT '',
    idle_days integer NOT NULL DEFAULT 30,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE oidc_states (
    state text PRIMARY KEY,
    verifier text NOT NULL,
    nonce text NOT NULL,
    -- Where to go once signed in: the desktop app's sign-in, or nothing.
    return_to text NOT NULL DEFAULT '',
    expires_at timestamptz NOT NULL
  );

  -- The desktop app signing in through the browser: a code it trades for a session (PKCE).
  CREATE TABLE desktop_codes (
    code text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    challenge text NOT NULL,
    expires_at timestamptz NOT NULL
  );

  -- Connecting a Google or Microsoft mailbox: the round trip through their consent page.
  CREATE TABLE connect_states (
    state text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider text NOT NULL,
    verifier text NOT NULL,
    expires_at timestamptz NOT NULL
  );

  CREATE TABLE accounts (
    id bigserial PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- google, microsoft, imap; demo: seeded, never synced.
    provider text NOT NULL,
    email text NOT NULL,
    -- The name on outgoing mail, and the account's name in the app.
    name text NOT NULL DEFAULT '',
    label text NOT NULL DEFAULT '',
    color text NOT NULL DEFAULT '#4285f4',
    signature text NOT NULL DEFAULT '',
    -- Also under answers and forwards.
    signature_replies boolean NOT NULL DEFAULT true,
    -- How the last connection was protected (quantum.ts), e.g. "TLS 1.3, X25519MLKEM768".
    encryption text NOT NULL DEFAULT '',
    position integer NOT NULL DEFAULT 0,
    username text NOT NULL DEFAULT '',
    -- Encrypted (see crypto.ts): the password, or the OAuth tokens.
    secret text NOT NULL DEFAULT '',
    imap_host text NOT NULL DEFAULT '',
    imap_port integer NOT NULL DEFAULT 993,
    imap_security text NOT NULL DEFAULT 'tls',
    smtp_host text NOT NULL DEFAULT '',
    smtp_port integer NOT NULL DEFAULT 465,
    smtp_security text NOT NULL DEFAULT 'tls',
    -- new, ok, error (retrying), auth (needs the user to sign in again).
    status text NOT NULL DEFAULT 'new',
    error text NOT NULL DEFAULT '',
    synced_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, email)
  );

  CREATE TABLE folders (
    id bigserial PRIMARY KEY,
    account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    path text NOT NULL,
    name text NOT NULL,
    -- inbox, sent, drafts, trash, junk, archive, all; null for the user's own folders.
    role text,
    -- The server's state when the folder was last fully synced.
    uid_validity bigint,
    uid_next bigint,
    highest_modseq bigint,
    server_total integer,
    server_unseen integer,
    UNIQUE (account_id, path)
  );

  -- One row per message and folder. folder_id, seen and flagged are what the user sees, changed at
  -- once; remote_folder_id and uid are where the message is on the server. The sync brings the server
  -- in line with the user's changes (see sync.ts), so an action survives a restart or a lost connection.
  CREATE TABLE messages (
    id bigserial PRIMARY KEY,
    account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    folder_id bigint NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    remote_folder_id bigint NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    uid bigint,
    message_id text NOT NULL,
    thread_id text NOT NULL,
    refs text[] NOT NULL DEFAULT '{}',
    subject text NOT NULL DEFAULT '',
    from_name text NOT NULL DEFAULT '',
    from_address text NOT NULL DEFAULT '',
    recipients jsonb NOT NULL DEFAULT '{}',
    date timestamptz NOT NULL,
    seen boolean NOT NULL DEFAULT false,
    flagged boolean NOT NULL DEFAULT false,
    answered boolean NOT NULL DEFAULT false,
    flags_dirty boolean NOT NULL DEFAULT false,
    -- Deleted for good by the user, not yet on the server.
    removed boolean NOT NULL DEFAULT false,
    size bigint NOT NULL DEFAULT 0,
    -- Which MIME parts hold the text, and the attachments (see mime.ts).
    parts jsonb NOT NULL DEFAULT '{}',
    has_attachments boolean NOT NULL DEFAULT false,
    unsubscribe text NOT NULL DEFAULT '',
    snippet text NOT NULL DEFAULT '',
    body_text text NOT NULL DEFAULT '',
    body_html text NOT NULL DEFAULT '',
    body_loaded boolean NOT NULL DEFAULT false,
    search tsvector NOT NULL DEFAULT ''::tsvector,
    UNIQUE (remote_folder_id, uid)
  );
  CREATE INDEX messages_folder ON messages(folder_id, date DESC);
  CREATE INDEX messages_thread ON messages(thread_id);
  CREATE INDEX messages_message ON messages(account_id, message_id);
  CREATE INDEX messages_search ON messages USING gin(search);
  CREATE INDEX messages_unseen ON messages(folder_id) WHERE NOT seen;
  CREATE INDEX messages_flagged ON messages(account_id, date DESC) WHERE flagged;
  CREATE INDEX messages_bodies ON messages(account_id, date DESC) WHERE NOT body_loaded;
  CREATE INDEX messages_pending ON messages(account_id) WHERE flags_dirty OR removed OR folder_id <> remote_folder_id;

  -- People written to or heard from, for the address suggestions.
  CREATE TABLE contacts (
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    address text NOT NULL,
    name text NOT NULL DEFAULT '',
    sent integer NOT NULL DEFAULT 0,
    received integer NOT NULL DEFAULT 0,
    last_at timestamptz NOT NULL,
    show_images boolean NOT NULL DEFAULT false,
    PRIMARY KEY (user_id, address)
  );

  -- Mail being written, and the outbox: queued until send_at (the time to undo), then sending.
  CREATE TABLE drafts (
    id bigserial PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    recipients jsonb NOT NULL DEFAULT '{}',
    subject text NOT NULL DEFAULT '',
    body_html text NOT NULL DEFAULT '',
    quote_html text NOT NULL DEFAULT '',
    -- new, reply or forward, and the message answered or forwarded.
    mode text NOT NULL DEFAULT 'new',
    source_id bigint REFERENCES messages(id) ON DELETE SET NULL,
    in_reply_to text NOT NULL DEFAULT '',
    refs text[] NOT NULL DEFAULT '{}',
    -- draft, queued, sending, failed.
    state text NOT NULL DEFAULT 'draft',
    send_at timestamptz,
    error text NOT NULL DEFAULT '',
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX drafts_user ON drafts(user_id, updated_at DESC);

  CREATE TABLE draft_files (
    id bigserial PRIMARY KEY,
    draft_id bigint NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
    name text NOT NULL,
    type text NOT NULL,
    size integer NOT NULL,
    -- Set for an image inside the text.
    cid text NOT NULL DEFAULT '',
    data bytea NOT NULL
  );
  CREATE INDEX draft_files_draft ON draft_files(draft_id);
  `,
  /* 2: senders' pictures (faces.ts); no data: none was found */ `
  CREATE TABLE faces (
    key text PRIMARY KEY,
    type text NOT NULL,
    data bytea,
    fetched_at timestamptz NOT NULL DEFAULT now()
  );
  `,
  /* 3: the photos Google knows for an account's contacts (photos.ts) */ `
  ALTER TABLE accounts ADD COLUMN photos text NOT NULL DEFAULT '';
  CREATE TABLE google_photos (
    account_id bigint NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    address text NOT NULL,
    url text NOT NULL,
    PRIMARY KEY (account_id, address)
  );
  `,
];

export async function migrate() {
  await sql.begin(async (tx) => {
    // Several containers starting at once: only one migrates.
    await tx`SELECT pg_advisory_xact_lock(4242010)`;
    await tx`CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
    const [{ v }] = await tx<{ v: number }[]>`SELECT coalesce(max(version), 0)::int AS v FROM schema_migrations`;
    for (let i = v; i < MIGRATIONS.length; i++) {
      await tx.unsafe(MIGRATIONS[i]);
      await tx`INSERT INTO schema_migrations (version) VALUES (${i + 1})`;
      console.log(`Database migrated to version ${i + 1}`);
    }
  });
}
