// Mail server: the web app, its API, and the connections to the mail servers.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { DEV_LOGIN_USER, DIST_DIR, MAX_ATTACHMENTS_MB, PORT, PUBLIC_URL, google, microsoft, oidc } from "./config.ts";
import { migrate, sql } from "./db.ts";
import { api } from "./api.ts";
import { authRoutes, sameOrigin } from "./auth.ts";
import { HttpError } from "./http.ts";
import { startOutbox } from "./outbox.ts";
import { preferPostQuantum } from "./quantum.ts";
import { startSync, stopSync } from "./sync.ts";

preferPostQuantum();
await migrate();

const indexPath = resolve(DIST_DIR, "index.html");
const indexHtml = existsSync(indexPath) ? readFileSync(indexPath, "utf8") : null;
// index.html applies the theme in a tiny inline script before the bundle loads (no flash of the
// wrong theme). The policy allows exactly that script, by hash.
const inlineScripts = [...(indexHtml ?? "").matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
  (m) => `'sha256-${createHash("sha256").update(m[1]).digest("base64")}'`,
);

const app = new Hono();

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
  console.error(err);
  return c.json({ error: "Internal error" }, 500);
});

app.use(
  "*",
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", ...inlineScripts],
      styleSrc: ["'self'", "'unsafe-inline'"],
      // Pictures in mail come through this server (see images.ts), never straight from the sender.
      imgSrc: ["'self'", "data:", "blob:"],
      // prefs.bayfield.dev: the preferences shared with the other apps.
      connectSrc: ["'self'", "https://prefs.bayfield.dev"],
      // Mail is shown in a sandboxed frame that inherits this policy: no scripts, no outside requests.
      frameSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      formAction: ["'self'"],
      baseUri: ["'self'"],
    },
    referrerPolicy: "no-referrer",
  }),
);

const limit = (maxSize: number) => bodyLimit({ maxSize, onError: (c) => c.json({ error: "Too large" }, 413) });
const uploadLimit = limit((MAX_ATTACHMENTS_MB + 1) * 1024 * 1024);
const requestLimit = limit(4 * 1024 * 1024);
app.use("/api/*", (c, next) => (/^\/api\/app\/drafts\/\d+\/files$/.test(c.req.path) ? uploadLimit : requestLimit)(c, next));
app.use("/api/*", sameOrigin);

app.get("/api/health", async (c) => {
  await sql`SELECT 1`;
  return c.json({ ok: true });
});

app.route("/api/auth", authRoutes);
app.route("/api/app", api);
app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

if (indexHtml) {
  const index = indexHtml;
  app.use("/assets/*", async (c, next) => {
    await next();
    c.header("Cache-Control", "public, max-age=31536000, immutable");
  });
  const page = (c: Context) => {
    c.header("Cache-Control", "no-cache");
    return c.html(index);
  };
  app.get("/", page);
  app.get("/index.html", page);
  app.use("/*", serveStatic({ root: relative(process.cwd(), DIST_DIR) }));
  app.get("*", page);
} else {
  console.warn(`No web build at ${DIST_DIR}; only the API is served. Run \`npm run build\` in the project root.`);
}

// Expired sessions and sign-in attempts, once an hour.
setInterval(
  () => {
    void sql`DELETE FROM sessions WHERE expires_at < now()`.catch(() => {});
    void sql`DELETE FROM faces WHERE fetched_at < now() - interval '60 days'`.catch(() => {});
    void sql`DELETE FROM oidc_states WHERE expires_at < now()`.catch(() => {});
    void sql`DELETE FROM connect_states WHERE expires_at < now()`.catch(() => {});
  },
  60 * 60_000,
);

serve({ fetch: app.fetch, port: PORT }, ({ port }) => {
  console.log(`Mail on http://localhost:${port} (public URL ${PUBLIC_URL})`);
  console.log(`  sign-in: ${[oidc && `SSO (${oidc.name})`, DEV_LOGIN_USER && `development sign-in as ${DEV_LOGIN_USER}`].filter(Boolean).join(", ")}`);
  console.log(`  accounts: IMAP${google ? ", Google sign-in" : ""}${microsoft ? ", Microsoft sign-in" : ""}`);
});

await startSync();
await startOutbox();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    // Close the mail connections cleanly; whatever wasn't pushed yet is after the restart.
    void Promise.race([stopSync(), new Promise((r) => setTimeout(r, 3000))]).finally(() => process.exit(0));
  });
}
