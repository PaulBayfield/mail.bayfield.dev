// Settings → Accounts: each mailbox's name, colour and signature, how its sync is doing, and
// connecting or removing one.

import { useState } from "react";
import { Check, ChevronDown, ConfirmDialog, PageHeader, Plus, Row, useToast } from "@paulbayfield/ui";
import { COLORS, accountName, api, type Account } from "../../lib/api";
import type { AppContextValue } from "../../lib/app";
import { useSettings } from "../../lib/settings";
import { SignatureEditor } from "./SignatureEditor";

export function AccountsPage({ app }: { app: AppContextValue }) {
  const { t } = useSettings();
  const accounts = app.mailbox?.accounts ?? [];
  const [open, setOpen] = useState<string | null>(accounts.find((a) => a.status === "auth")?.id ?? null);
  return (
    <>
      <PageHeader title={t("accounts")} hint={t("accountsHint")} />
      {accounts.length > 0 && (
        <div className="settings-list">
          {accounts.map((a) => (
            <AccountRow key={a.id} app={app} account={a} open={open === a.id} toggle={() => setOpen(open === a.id ? null : a.id)} />
          ))}
        </div>
      )}
      <div>
        <button className="text-button" onClick={() => app.addAccount()}>
          <Plus size={14} /> {t("addAccount")}
        </button>
      </div>
    </>
  );
}

function AccountRow({ app, account: a, open, toggle }: { app: AppContextValue; account: Account; open: boolean; toggle: () => void }) {
  const { t, f } = useSettings();
  const toast = useToast();
  const [removing, setRemoving] = useState(false);
  const broken = a.status === "auth" || a.status === "error";
  const accounts = app.mailbox?.accounts ?? [];
  const save = async (patch: Partial<Account>, id = a.id) => {
    try {
      await api(`/app/accounts/${id}`, { method: "PATCH", body: patch });
      app.reloadMailbox();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };
  const field = (key: "name" | "label", max: number) => (
    <input className="text-field" defaultValue={a[key]} maxLength={max} placeholder={key === "label" ? a.email : undefined} onBlur={(e) => e.target.value.trim() !== a[key] && void save({ [key]: e.target.value.trim() })} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
  );
  return (
    <div className="account-item">
      <button className="settings-list-row" aria-expanded={open} onClick={toggle}>
        <span className="account-square" style={{ background: a.color }} />
        <span className="settings-list-main">
          <span>
            <b>{accountName(a)}</b> {a.label && <span className="muted">{a.email}</span>}
          </span>
          <span className={broken ? "error-text small" : "muted small"}>
            {a.status === "ok" && a.syncedAt ? t("status_ok", { when: f.relative(a.syncedAt) }) : a.status === "ok" ? "" : t(`status_${a.status}`, { error: a.error })}
          </span>
        </span>
        <span className={`account-toggle static${open ? " open" : ""}`}><ChevronDown size={14} /></span>
      </button>
      {open && (
        <div className="account-edit">
          {a.status === "auth" && (
            <button className="primary-button" onClick={() => app.addAccount(a.email)}>
              {t("reconnect")}
            </button>
          )}
          <Row label={t("yourName")} hint={t("yourNameHint")}>{field("name", 100)}</Row>
          <Row label={t("label")} hint={t("labelHint")}>{field("label", 40)}</Row>
          <Row label={t("color")}>
            <span className="colors">
              {COLORS.map((c) => (
                <button key={c} className={c === a.color ? "active" : ""} style={{ "--c": c } as React.CSSProperties} aria-label={c} aria-pressed={c === a.color} onClick={() => void save({ color: c })} />
              ))}
            </span>
          </Row>
          {a.encryption && (
            <Row label={t("encryption")} hint={t(a.encryption.includes("MLKEM") ? "encryptionQuantum" : "encryptionClassic")}>
              <span className="muted small">{a.encryption}</span>
            </Row>
          )}
          {a.provider === "google" && a.photos && (
            <Row label={t("contactPhotos")} hint={t(`contactPhotos_${a.photos}`)}>
              {a.photos === "denied" ? (
                <button className="text-button" onClick={() => app.addAccount(a.email)}>
                  {t("reconnect")}
                </button>
              ) : (
                a.photos === "ok" && <Check size={16} />
              )}
            </Row>
          )}
          <Row label={t("signature")} hint={t("signatureHint")} stack>
            <SignatureEditor
              signature={a.signature}
              inReplies={a.signatureReplies}
              onSave={async (patch) => {
                await save(patch);
                if (patch.signature !== undefined) toast(t("saved"));
              }}
              onSaveAll={
                accounts.length > 1
                  ? async (signature) => {
                      await Promise.all(accounts.map((x) => save({ signature }, x.id)));
                      toast(t("saved"));
                    }
                  : undefined
              }
            />
          </Row>
          <button className="text-button danger" onClick={() => setRemoving(true)}>
            {t("removeAccount")}
          </button>
        </div>
      )}
      {removing && (
        <ConfirmDialog
          title={t("removeAccount")}
          text={t("removeAccountText", { email: a.email })}
          action={t("remove")}
          onClose={() => setRemoving(false)}
          onConfirm={async () => {
            await api(`/app/accounts/${a.id}`, { method: "DELETE" });
            toast(t("accountRemoved", { email: a.email }));
            app.navigate({ name: "inbox" });
            app.reloadMailbox();
          }}
        />
      )}
    </div>
  );
}
