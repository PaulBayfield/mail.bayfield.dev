// The desktop app's own pieces: its window buttons, and connecting to a server.

import { useEffect, useState, type ReactNode } from "react";
import { WinMaximize, WinMinimize, X, setApiConnection, invalidate } from "@paulbayfield/ui";
import { PROXY, invoke, isTauri } from "../lib/desktop";
import { useSettings } from "../lib/settings";

export function WindowControls() {
  const { t } = useSettings();
  const run = (action: "minimize" | "toggleMaximize" | "close") => async () => {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow()[action]();
  };
  return (
    <div className="window-controls">
      <button aria-label={t("minimize")} onClick={run("minimize")}>
        <WinMinimize size={14} />
      </button>
      <button aria-label={t("expand")} onClick={run("toggleMaximize")}>
        <WinMaximize size={12} />
      </button>
      <button className="close" aria-label={t("close")} onClick={run("close")}>
        <X size={14} />
      </button>
    </div>
  );
}

export const Splash = () => (
  <div className="splash" data-tauri-drag-region>
    {isTauri && (
      <div className="signin-controls">
        <WindowControls />
      </div>
    )}
  </div>
);

/** Nothing on the web. On desktop: which server, then its sign-in in the browser. */
export function DesktopGate({ children }: { children: (signedOut: () => void) => ReactNode }) {
  const [server, setServer] = useState<string | null | undefined>(isTauri ? undefined : "");
  const connect = (address: string | null) => {
    setApiConnection(address ? { url: PROXY, key: "desktop" } : null);
    setServer(address);
  };
  useEffect(() => {
    if (isTauri) void invoke<string | null>("session_server").then(connect, () => connect(null));
  }, []);
  if (server === undefined) return <Splash />;
  if (server === null) return <ServerSignIn onSignedIn={connect} />;
  return children(() => {
    invalidate();
    void invoke("sign_out").catch(() => {});
    connect(null);
  });
}

const LAST_SERVER = "mail.server";

function ServerSignIn({ onSignedIn }: { onSignedIn: (server: string) => void }) {
  const { t } = useSettings();
  const [address, setAddress] = useState(() => localStorage.getItem(LAST_SERVER) ?? import.meta.env.VITE_SERVER_URL ?? "https://");
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="signin" data-tauri-drag-region>
      <div className="signin-controls">
        <WindowControls />
      </div>
      <form
        className="signin-card"
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          setWaiting(true);
          try {
            const server = await invoke<string>("sign_in", { server: address });
            localStorage.setItem(LAST_SERVER, server);
            onSignedIn(server);
          } catch (e) {
            setError(String(e));
            setWaiting(false);
          }
        }}
      >
        <img className="signin-logo" src="/favicon.svg" alt="" />
        <h1>{t("appName")}</h1>
        <p className="muted">{waiting ? t("waitingBrowser") : t("serverHint")}</p>
        <input className="text-field large" aria-label={t("serverAddress")} value={address} disabled={waiting} autoFocus spellCheck={false} onChange={(e) => setAddress(e.target.value)} />
        {waiting ? (
          <button type="button" className="text-button large" onClick={() => void invoke("cancel_sign_in")}>
            {t("cancel")}
          </button>
        ) : (
          <button className="primary-button large">{t("signInBrowser")}</button>
        )}
        {error && !/cancelled/.test(error) && <p className="error-text">{error}</p>}
      </form>
    </div>
  );
}
