// Connecting a mailbox: the address first, then whatever its provider needs (its own sign-in page, an
// app password, or a password and servers).

import { useEffect, useState, type FormEvent } from "react";
import { Dialog, ExternalLink, Spinner, useToast } from "@paulbayfield/ui";
import { api, type Account, type Discovery, type Security, type Servers } from "../lib/api";
import { useApp } from "../lib/app";
import { isTauri, openExternal } from "../lib/desktop";
import { useSettings } from "../lib/settings";

export function AddAccountForm({ email: initial = "", onDone }: { email?: string; onDone: () => void }) {
  const { t } = useSettings();
  const app = useApp();
  const toast = useToast();
  const [email, setEmail] = useState(initial);
  const [found, setFound] = useState<Discovery | null>(null);
  const [servers, setServers] = useState<Servers | null>(null);
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");
  const [advanced, setAdvanced] = useState(false);
  /** Microsoft hosts the domain, but the mailbox is reached through another server (some schools). */
  const [other, setOther] = useState(false);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The desktop app hears about it when the browser is done.
  const known = app.mailbox?.accounts.find((a) => a.email.toLowerCase() === email.toLowerCase());
  const [before] = useState(() => (initial ? known?.status : undefined));
  useEffect(() => {
    if (waiting && known && (!before || known.status !== before)) onDone();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, known?.status]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const next = (e: FormEvent) => {
    e.preventDefault();
    if (!found)
      return void run(async () => {
        const d = await api<Discovery>("/app/accounts/discover", { body: { email } });
        setFound(d);
        setServers(d.servers);
      });
    void run(async () => {
      try {
        await api<Account>("/app/accounts", { body: { email, password, username, ...servers } });
      } catch (e) {
        // Wrong servers are the usual reason: show them.
        setAdvanced(true);
        throw e;
      }
      toast(t("connected", { email }));
      app.reloadMailbox();
      onDone();
    });
  };

  const signIn = (provider: "google" | "microsoft") =>
    run(async () => {
      const { url } = await api<{ url: string }>(`/app/connect/${provider}`, { body: { email } });
      if (!isTauri) return void location.assign(url);
      openExternal(url);
      setWaiting(true);
    });

  const field = (key: keyof Servers, props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <input className="text-field" value={servers![key]} onChange={(e) => setServers({ ...servers!, [key]: props.type === "number" ? Number(e.target.value) : e.target.value.trim() })} {...props} />
  );
  const security = (key: "imapSecurity" | "smtpSecurity", port: "imapPort" | "smtpPort", ports: Record<Security, number>) => (
    <select aria-label="TLS" value={servers![key]} onChange={(e) => setServers({ ...servers!, [key]: e.target.value as Security, [port]: ports[e.target.value as Security] })}>
      <option value="tls">TLS</option>
      <option value="starttls">STARTTLS</option>
      {app.server?.insecure && <option value="none">{t("encryptionNone")}</option>}
    </select>
  );

  const google = found?.oauth === "google";
  const passwordAllowed = !!found && (found.oauth !== "microsoft" || other);

  return (
    <form className="dialog-form add-account" onSubmit={next}>
      <label className="field">
        {t("emailAddress")}
        <input
          className="text-field large"
          type="email"
          required
          autoFocus
          autoComplete="email"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value.trim());
            setFound(null);
            setOther(false);
            setError(null);
          }}
        />
      </label>
      {found?.oauth && found.oauthReady && (
        <button type="button" className="primary-button large" disabled={busy} onClick={() => void signIn(found.oauth!)}>
          {t(google ? "withGoogle" : "withMicrosoft")}
        </button>
      )}
      {waiting && <p className="dialog-text">{t("finishInBrowser")}</p>}
      {found?.oauth === "microsoft" && !found.oauthReady && !other && <p className="error-text">{t("noMicrosoft")}</p>}
      {found?.oauth === "microsoft" && !other && (
        <button
          type="button"
          className="link-button left"
          onClick={() => {
            setOther(true);
            setAdvanced(true);
            setServers({ ...found.servers, imapHost: "", smtpHost: "" });
          }}
        >
          {t("otherServer")}
        </button>
      )}
      {passwordAllowed && (
        <>
          {google && found.oauthReady && <p className="dialog-text or">{t("orAppPassword")}</p>}
          {found.appPassword && (
            <p className="dialog-text">
              {t("appPasswordHint")}{" "}
              <button type="button" className="inline-link" onClick={() => openExternal(found.appPassword!)}>
                {t("createAppPassword")} <ExternalLink size={11} />
              </button>
            </p>
          )}
          <label className="field">
            {t(found.appPassword ? "appPassword" : "password")}
            <input className="text-field large" type="password" required autoFocus={!found.oauthReady} autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <button type="button" className="link-button left" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
            {t("serverSettings")}
          </button>
          {advanced && servers && (
            <div className="servers">
              <label className="field">
                {t("incoming")}
                <span className="server-row">
                  {field("imapHost", { required: true })}
                  {field("imapPort", { type: "number", min: 1, max: 65535, "aria-label": "Port" })}
                  {security("imapSecurity", "imapPort", { tls: 993, starttls: 143, none: 143 })}
                </span>
              </label>
              <label className="field">
                {t("outgoing")}
                <span className="server-row">
                  {field("smtpHost", { required: true })}
                  {field("smtpPort", { type: "number", min: 1, max: 65535, "aria-label": "Port" })}
                  {security("smtpSecurity", "smtpPort", { tls: 465, starttls: 587, none: 25 })}
                </span>
              </label>
              <label className="field">
                {t("usernameMail")}
                <input className="text-field" autoComplete="off" placeholder={t("usernameMailHint")} value={username} onChange={(e) => setUsername(e.target.value)} />
              </label>
            </div>
          )}
        </>
      )}
      {error && <p className="error-text">{error}</p>}
      {(!found || passwordAllowed) && (
        <div className="dialog-actions">
          <button className={`${google && found.oauthReady ? "text-button" : "primary-button"} large`} disabled={busy || !email}>
            {busy && <Spinner />}
            {busy && found ? t("connecting") : t(found ? "connect" : "continue")}
          </button>
        </div>
      )}
    </form>
  );
}

export function AddAccountDialog({ email, onClose }: { email?: string; onClose: () => void }) {
  const { t } = useSettings();
  return (
    <Dialog title={t("addAccount")} onClose={onClose}>
      <AddAccountForm email={email} onDone={onClose} />
    </Dialog>
  );
}

/** The first thing a new user sees. */
export function Welcome() {
  const { t } = useSettings();
  return (
    <div className="welcome">
      <img src="/favicon.svg" alt="" width={56} height={56} />
      <h2>{t("welcome")}</h2>
      <p className="muted">{t("welcomeText")}</p>
      <AddAccountForm onDone={() => {}} />
    </div>
  );
}
