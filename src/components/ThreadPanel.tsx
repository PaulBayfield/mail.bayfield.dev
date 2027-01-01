// The side panel: who takes part in the open conversation, and every file in it.

import { PanelRight, Search, useShell } from "@paulbayfield/ui";
import { accountName, isPicture, partUrl, type Conversation } from "../lib/api";
import { useApp } from "../lib/app";
import { useSettings } from "../lib/settings";
import { isTauri } from "../lib/desktop";
import { person } from "./appMenus";
import { Face } from "./Face";
import { FileCard } from "./common";
import { WindowControls } from "./desktop";

export function ThreadPanel({ conversation: c }: { conversation: Conversation | undefined }) {
  const { t, f } = useSettings();
  const { togglePanel, panelOverlaid, closePanel } = useShell();
  const app = useApp();
  /** Over the page (phones), it gets out of the way of what it opens. */
  const then = (run: () => void) => () => {
    if (panelOverlaid) closePanel();
    run();
  };
  const people = new Map<string, string>();
  for (const m of c?.messages ?? []) for (const a of [{ name: m.fromName, address: m.fromAddress }, ...(m.recipients.to ?? []), ...(m.recipients.cc ?? [])]) if (!people.get(a.address)) people.set(a.address, a.name);
  const files = (c?.messages ?? []).flatMap((m) => m.attachments.filter((a) => !a.inline).map((a) => ({ m, a })));
  const account = c && app.account(c.accountId);
  return (
    <aside className="panel">
      <div className="panel-header" data-tauri-drag-region>
        <span className="panel-label">{t("details")}</span>
        <span className="toolbar-spacer" data-tauri-drag-region />
        <button className="icon-button" title={t("togglePanel")} onClick={togglePanel}>
          <PanelRight />
        </button>
        {isTauri && <WindowControls />}
      </div>
      <div className="panel-body">
        {!c && <p className="muted small panel-empty">{t("nothingOpen")}</p>}
        {c && (
          <>
            <div className="panel-section">
              <span className="panel-subtitle">{t("people")}</span>
              {[...people].map(([address, name]) => {
                const mine = app.isMe(address);
                return (
                  <div key={address} className="person" {...person({ name, address })}>
                    <Face name={name} address={address} size={26} />
                    <button className="person-main" disabled={mine} onClick={then(() => app.compose({ kind: "new", accountId: c.accountId, to: [{ name, address }] }))}>
                      <span>{name || address}{mine && <span className="muted"> ({t("you")})</span>}</span>
                      {name && <span className="muted small">{address}</span>}
                    </button>
                    {!mine && (
                      <button className="icon-button small" title={t("mailFrom", { name: name || address })} onClick={then(() => app.navigate({ name: "search", q: `from:${address}` }))}>
                        <Search size={13} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            {files.length > 0 && (
              <div className="panel-section">
                <span className="panel-subtitle">{t("files")}</span>
                {files.map(({ m, a }) => (
                  <FileCard key={`${m.id}/${a.part}`} name={a.name} type={a.type} size={a.size} src={isPicture(a.type) && a.size < 3_000_000 ? partUrl(m.id, a) : undefined} href={partUrl(m.id, a, true)} />
                ))}
              </div>
            )}
            {account && (
              <div className="panel-section">
                <span className="panel-subtitle">{t("account")}</span>
                <span className="reader-account small">
                  <span className="account-dot" style={{ background: account.color }} />
                  <b>{accountName(account)}</b>
                </span>
                {account.syncedAt && <span className="muted small">{t("status_ok", { when: f.relative(account.syncedAt) })}</span>}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
