// Settings → Desktop app: starting with the computer, staying in the tray, and its server.

import { useEffect, useState } from "react";
import { PageHeader, Row, Switch, useToast } from "@paulbayfield/ui";
import { getAutostart, invoke, setAutostart } from "../../lib/desktop";
import { useSettings } from "../../lib/settings";
import { checkUpdate, installUpdate, useUpdater } from "../../lib/updater";
import { useUpdateText } from "../UpdateBanner";

export function DesktopPage() {
  const { t, settings, update } = useSettings();
  const toast = useToast();
  const u = useUpdater();
  const text = useUpdateText();
  const busy = u.status === "checking" || u.status === "downloading" || u.status === "installing";
  const [autostart, setState] = useState<boolean | null>(null);
  const [server, setServer] = useState("");
  useEffect(() => {
    getAutostart().then(setState, () => setState(false));
    void invoke<string | null>("session_server").then((s) => setServer(s ?? ""));
  }, []);
  return (
    <>
      <PageHeader title={t("desktop")} />
      <Row label={t("startWithWindows")} hint={t("startHint")}>
        <Switch
          checked={!!autostart}
          onChange={(on) => {
            setState(on);
            setAutostart(on).catch((e) => {
              setState(!on);
              toast(String(e), "error");
            });
          }}
        />
      </Row>
      <Row label={t("closeToTray")} hint={t("closeToTrayHint")}>
        <Switch checked={settings.closeToTray} onChange={(closeToTray) => update({ closeToTray })} />
      </Row>
      <Row label={t("desktopUpdates")} hint={text(u) || t("version", { version: __APP_VERSION__ })}>
        {u.version ? (
          <button className="primary-button" disabled={busy} onClick={() => void installUpdate()}>{t("installUpdate")}</button>
        ) : (
          <button className="text-button" disabled={busy} onClick={() => void checkUpdate()}>{t("checkUpdate")}</button>
        )}
      </Row>
      <Row label={t("server")}>
        <span className="muted">{server}</span>
      </Row>
    </>
  );
}
