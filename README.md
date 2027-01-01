<div align="center">
  <img src="docs/logo.svg" alt="Mail Logo" width="120" />

  # Mail

  **Every mailbox in one place: several Gmails, several Outlooks and anything that speaks IMAP, on your own server, on the web and on the desktop.**

  [![Status](https://img.shields.io/badge/status-work%20in%20progress-orange)](#️--disclaimer)
  [![License](https://img.shields.io/badge/license-AGPL%203.0-blue)](LICENSE)
  [![React](https://img.shields.io/badge/React-19-61DAFB)](https://react.dev)
  [![Node.js](https://img.shields.io/badge/Node.js-24-339933)](https://nodejs.org)
  [![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1)](https://www.postgresql.org)
  [![Tauri](https://img.shields.io/badge/Tauri-2-FFC131)](https://tauri.app)

  <img src="docs/screenshots/inbox-light.png" alt="All inboxes, with a conversation open" />
</div>


## ⚠️ • Disclaimer

This is a personal project built for my own use, not a polished product: expect missing pieces, sharp edges, and breaking changes.


## 📋 • Table of Contents

- [📖 • Overview](#--overview)
- [🖼️ • Screenshots](#️--screenshots)
- [🧩 • Components](#--components)
- [🛠️ • Tech Stack](#️--tech-stack)
- [🚀 • Getting Started](#--getting-started)
- [📬 • Connecting Mailboxes](#--connecting-mailboxes)
- [🖥️ • Desktop App](#️--desktop-app)
- [🔐 • Sign-in & Security](#--sign-in--security)
- [⌨️ • Keyboard Shortcuts](#️--keyboard-shortcuts)
- [❤️ • Health Check](#️--health-check)
- [🧪 • Tests](#--tests)
- [📁 • Project Structure](#--project-structure)
- [🐳 • Docker Deployment](#--docker-deployment)
- [🙌 • Credits](#--credits)
- [📄 • License](#--license)


## 📖 • Overview

- **All inboxes** in one list, or one account at a time, with its folders. Each account has its colour.
- **Conversations**: messages and your answers together, older ones folded, quotes hidden.
- **Instant**: the server keeps a copy of the mail. Archiving, starring or deleting shows at once and
  reaches the mail server right after; `Z` undoes it. New mail arrives by itself (IMAP IDLE).
- **Writing**: drafts saved as you type, recipients suggested from your own mail, an HTML signature per
  account (with pictures, or your own HTML), attachments by drag and drop, and a few seconds to take back a message after sending it.
- **Your layout**: reading pane on the right, below or hidden; one, two or three lines per
  conversation; three spacings; previews, initials and date groups on or off.
- **Drag** conversations from the list to a folder: their account unfolds, the others refuse them.
- **On a phone**: slide a conversation right or left to archive or delete it, or whatever you choose for
  each side in Settings → Layout (read, star, move, spam, nothing); hold one to select several.
- **Filters** to combine: unread, starred, attachments, sent directly to you, people you've written to,
  newsletters or none, period, account.
- **Privacy mode** (`H`): mail, people and accounts are blurred until you hover them.
- **Technical details** of a message (⋯ menu): the servers it went through with their IPs, SPF, DKIM and
  DMARC, its raw headers, and the original as `.eml`.
- **Right-click** anything for its menu (`Shift` + right-click for the browser's), hover a conversation
  for quick actions, a person for their card, a link in a mail for where it really goes.
- **Search** in everything downloaded (`from:`, `to:`, `subject:`, `has:attachment`, `is:unread`,
  `is:starred`), and on the mail servers themselves for what isn't.
- **Private**: pictures from the internet stay hidden until you ask, and are then fetched by your
  server, so senders never see your address.

It is one of the `*.bayfield.dev` apps, alongside [calendar](https://github.com/PaulBayfield/calendar.bayfield.dev),
[notes](https://github.com/PaulBayfield/notes.bayfield.dev) and [llip](https://github.com/PaulBayfield/llip.bayfield.dev):
the same header, sidebar, side panel, settings and update check, from
[@paulbayfield/ui](https://github.com/PaulBayfield/bayfield-ui). The reading layout is inspired by
[Hyperbox](https://github.com/daedlock/hyperbox).


## 🖼️ • Screenshots

| Dark | Writing | Phone |
|---|---|---|
| ![Dark theme](docs/screenshots/inbox-dark.png) | ![Writing a message](docs/screenshots/compose-light.png) | <img src="docs/screenshots/phone.png" alt="A conversation on a phone" width="220" /> |

The mail shown is invented (`npm --prefix server run seed`).


## 🧩 • Components

```mermaid
flowchart LR
  Browser["Browser (React)"] -->|/api, live updates| Server["Server (Hono, Node 24)"]
  Desktop["Desktop app (Tauri)"] -->|/api, live updates| Server
  Server --> DB[("PostgreSQL")]
  Server <-->|IMAP, SMTP| Mail["Gmail, Outlook, others"]
  Server -->|OIDC| Authentik["Authentik"]
```

| Component | Role |
|---|---|
| Web app (`src/`) | The lists, the conversations, writing, settings |
| Desktop app (`src-tauri/`) | The same interface in its own window, with a tray icon and notifications |
| Server (`server/`) | The API, sign-in, one sync per mailbox, sending |
| PostgreSQL | The copy of the mail, the drafts, what still has to reach the mail servers |


## 🛠️ • Tech Stack

| Layer | Technology |
|---|---|
| Front end | React 19, TypeScript 7, Vite 8, [@paulbayfield/ui](https://github.com/PaulBayfield/bayfield-ui) |
| Desktop | [Tauri](https://tauri.app) 2 |
| Server | Node 24 (TypeScript run directly), [Hono](https://hono.dev) 4 |
| Mail | [ImapFlow](https://imapflow.com), [Nodemailer](https://nodemailer.com) |
| Database | PostgreSQL 17 through [postgres.js](https://github.com/porsager/postgres) |
| Sign-in | OIDC (authorization code + PKCE) with Authentik |


## 🚀 • Getting Started

### Prerequisites

- Node.js 24 or later
- PostgreSQL 17 (or the embedded one: `npm --prefix server run db:dev`)
- Rust, only for the desktop app

### Installation

```sh
npm install
npm --prefix server install
cp server/.env.example server/.env
```

### Environment Variables

Set in `server/.env` (all documented in [server/.env.example](server/.env.example)):

| Variable | Description |
|---|---|
| `PUBLIC_URL` | Where the app is reachable (sign-in redirects) |
| `PORT` | Server port (default `8870`) |
| `DATABASE_URL` | PostgreSQL (set by Docker Compose) |
| `SECRET_KEY` | Encrypts mail passwords and tokens. Keep a copy: without it, every account has to be connected again |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | Authentik (redirect URI `${PUBLIC_URL}/api/auth/oidc/callback`) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | "Sign in with Google" (optional) |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | "Sign in with Microsoft" (required for Outlook) |
| `BODY_DAYS`, `SYNC_MINUTES`, `MAX_ATTACHMENTS_MB` | How much is downloaded ahead, how often folders are checked, attachment limit |
| `DEV_LOGIN_USER` | Local development only: sign in without Authentik |

### Running Locally

```sh
# server/.env: PUBLIC_URL=http://localhost:1510 and DEV_LOGIN_USER=demo
npm --prefix server run db:dev   # PostgreSQL on :5443
npm --prefix server run seed     # optional: three invented mailboxes
npm run server                   # API on :8870
npm run dev                      # web on :1510, proxying /api
```


## 📬 • Connecting Mailboxes

| Provider | How |
|---|---|
| Gmail, Google Workspace | An [app password](https://myaccount.google.com/apppasswords), or "Sign in with Google" with your own OAuth client (scope `https://mail.google.com/`, and `contacts.readonly` + `contacts.other.readonly` with the People API for your contacts' photos; redirect URI `${PUBLIC_URL}/api/app/connect/google/callback`). While its consent screen is in "Testing", Google ends each connection after 7 days |
| Outlook, Hotmail, Microsoft 365 | "Sign in with Microsoft", with your own app registration (redirect URI `${PUBLIC_URL}/api/app/connect/microsoft/callback`). Microsoft no longer accepts passwords. Work and school accounts use the same button, but their administrator may have to approve the app, and to allow IMAP and authenticated SMTP |
| iCloud, Yahoo, Fastmail… | An app password; the servers are filled in |
| Anything else | Password; the servers are looked up, and can be typed |


## 🖥️ • Desktop App

The same interface in its own window: it stays in the tray, notifies about new mail, and can start with
the computer. On first launch it asks for your server's address and signs in through the browser; the
session is kept in the system's credential store, out of the page's reach.

```sh
npm run tauri dev     # starts the web dev server too
npm run tauri build   # installers in src-tauri/target/release/bundle
```

Pushing a tag like `v0.4.0` builds the Windows installers and attaches them to the version's release. They
aren't code-signed (SmartScreen may ask to confirm).

The app looks for a new release when it starts and every six hours, and installs it in place once you
agree. Updates are signed: `npm run tauri build` needs `TAURI_SIGNING_PRIVATE_KEY`, the key whose public
half is in `tauri.conf.json` (`npx tauri signer generate` for a fork).


## 🔐 • Sign-in & Security

- Single sign-on only (Authentik, or any OIDC provider): no passwords for the app itself.
- Mail passwords and OAuth tokens are encrypted in the database (AES-256-GCM, `SECRET_KEY`) and never
  sent to the browser. The mail itself is stored as is: protect the database and its backups.
- **Post-quantum key exchange**: connections to mail servers, to sign-in providers, and from the
  desktop app offer X25519MLKEM768 first (ML-KEM-768 with X25519), then classical curves. The other end
  chooses: Google has it, Microsoft doesn't yet. Settings → Accounts shows what each mailbox got.
  Signatures stay classical (public authorities don't issue ML-DSA certificates). For browsers, it's
  your reverse proxy that has to offer it (nginx with OpenSSL 3.5: `ssl_ecdh_curve X25519MLKEM768:X25519`).
- Sessions are random tokens in an `HttpOnly`, `SameSite=Lax` cookie (`__Host-` over HTTPS); only
  their SHA-256 is stored. Writes must come from the app's own origin.
- A message is cleaned (DOMPurify) and shown in a sandboxed frame without scripts, under a policy that
  only allows the pictures you agreed to.
- Sender pictures come from your Google contacts (accounts signed in with Google), Gravatar (which gets a hash of the address) or the company's website, are
  looked up by the server and kept; never for spam. Settings → Layout turns them off.
- Pictures are fetched by the server, from public addresses only: a mail can't reach your network.


## ⌨️ • Keyboard Shortcuts

| Keys | Action |
|---|---|
| `Ctrl K` or `/` | Search mail, folders and settings |
| `Ctrl B` or `\` | Toggle the sidebar |
| `.` | Toggle the side panel |
| `Ctrl ,` | Settings |
| `1` – `5` | All inboxes, Starred, Sent, Drafts, All mail |
| `J` `K` or `↓` `↑` | Next, previous conversation |
| `C` | New message |
| `R` `A` `F` | Reply, reply all, forward |
| `Ctrl Enter` | Send |
| `E` | Archive (or back to the inbox) |
| `#` or `Delete` | Move to trash |
| `!` | Mark as spam |
| `V` | Move to a folder |
| `S` `U` | Star, read or unread |
| `X` | Select |
| `Z` | Undo |
| `G` | Check for new mail |
| `Esc` | Close, cancel |


## ❤️ • Health Check

`GET /api/health` answers `{"ok":true}` when the server and its database are up (the Docker
healthcheck uses it).


## 🧪 • Tests

`npm --prefix server test` runs the unit tests. With `TEST_MAIL_HOST` and `TEST_DATABASE_URL` (**its
content is erased**) it also runs the whole path against a [GreenMail](https://greenmail-mail-test.github.io/greenmail/)
server: connecting, syncing, flags, moves, sending. See the top of [sync.test.ts](server/test/sync.test.ts).


## 📁 • Project Structure

```
mail.bayfield.dev/
├── src/
│   ├── components/      Sidebar, ThreadList, ThreadView, MailBody, Composer, AddAccount, settings/
│   ├── lib/             api, app (context), mailHtml (cleaning), compose, live, desktop, i18n, router, settings
│   ├── App.tsx
│   └── mail.css
├── server/
│   ├── src/             index, config, db, auth, api, accounts, providers, sync, outbox, threads, drafts, mime, images
│   ├── scripts/         dev-db (embedded PostgreSQL), seed (demo mailboxes)
│   └── test/
├── src-tauri/src/       session (sign-in), proxy (API calls), live (updates), shell (tray, window)
├── Dockerfile
└── docker-compose.yml
```


## 🐳 • Docker Deployment

```sh
docker login ghcr.io                 # while the image is private: a token with read:packages
cp .env.example .env                 # POSTGRES_PASSWORD
cp server/.env.example server/.env   # PUBLIC_URL, SECRET_KEY, OIDC_*, MICROSOFT_*
docker compose up -d
```

The image is published to `ghcr.io/paulbayfield/mail.bayfield.dev` on every push to `main`. Put it
behind your reverse proxy at `https://mail.bayfield.dev → localhost:8870`, without buffering
`/api/app/events` (live updates).


## 🙌 • Credits

Made by [Paul Bayfield](https://github.com/PaulBayfield).

| Dependency | Use |
|---|---|
| [React](https://react.dev), [Vite](https://vite.dev) | The web app |
| [Tauri](https://tauri.app) | The desktop app |
| [Hono](https://hono.dev), [postgres.js](https://github.com/porsager/postgres) | The server |
| [ImapFlow](https://imapflow.com), [Nodemailer](https://nodemailer.com) | IMAP and SMTP |
| [DOMPurify](https://github.com/cure53/DOMPurify) | Cleaning messages |
| [Lucide](https://lucide.dev) | Icons (through @paulbayfield/ui) |
| [Hyperbox](https://github.com/daedlock/hyperbox) | Inspiration for the reading layout |


## 📄 • License

Copyright (C) 2026 Paul Bayfield

This program is free software: you can redistribute it and/or modify it under the terms of the GNU
Affero General Public License as published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even
the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU Affero General
Public License for more details.

You should have received a copy of the GNU Affero General Public License along with this program. If
not, see <https://www.gnu.org/licenses/>.
