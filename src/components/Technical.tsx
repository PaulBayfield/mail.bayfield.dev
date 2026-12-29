// A message's technical details (server/src/technical.ts): its journey with the IPs, the checks on its
// sender, where it is on the mail server, and its raw headers.

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { Copy, Dialog, Download, Spinner, useApi, useToast } from "@paulbayfield/ui";
import { mediaUrl, type Message, type TechnicalDetails } from "../lib/api";
import { isTauri, saveFile } from "../lib/desktop";
import { useSettings } from "../lib/settings";
import { useMenus } from "./appMenus";

const GOOD = /^(pass|bestguesspass)$/;
const BAD = /^(fail|softfail|permerror|temperror|reject)$/;

export function Technical({ message: m, onClose }: { message: Message; onClose: () => void }) {
  const { t, f } = useSettings();
  const { copy } = useMenus();
  const toast = useToast();
  const { data: d, error } = useApi<TechnicalDetails>(`/app/messages/${m.id}/technical`);
  const source = mediaUrl(`/messages/${m.id}/source`);
  const file = `${m.subject.replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ").trim().slice(0, 80) || "message"}.eml`;

  // Escape closes this alone, not the conversation behind it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const row = (label: string, value: string | undefined | null, hint?: string) =>
    value ? (
      <>
        <dt title={hint}>{label}</dt>
        <dd>
          <button className="tech-value" title={t("copy")} onClick={() => copy(value)}>{value}</button>
        </dd>
      </>
    ) : null;

  return createPortal(
    <Dialog title={t("technical")} onClose={onClose}>
      <div className="technical">
        {!d && !error && <div className="tech-wait"><Spinner /></div>}
        {error && <p className="mail-notice">{error}</p>}
        {d && (
          <>
            <dl>
              {row(t("senderIp"), d.senderIp && `${d.senderIp}${d.senderHost ? ` (${d.senderHost})` : ""}`, t("senderIpHint"))}
              {d.originIp !== d.senderIp && row(t("originIp"), d.originIp, t("originIpHint"))}
              {row("Return-Path", d.returnPath)}
              {row("Reply-To", d.replyTo)}
              {row("Message-ID", d.messageId)}
              {row(t("mailer"), d.mailer)}
              {row("List-ID", d.listId)}
              {row(t("spamFilter"), d.spam)}
            </dl>

            <h3>{t("authentication")}</h3>
            {d.auth.length ? (
              <ul className="tech-auth">
                {d.auth.map((a, i) => (
                  <li key={i}>
                    <span className={`badge${GOOD.test(a.result) ? " good" : BAD.test(a.result) ? " bad" : ""}`}>{a.method} {a.result}</span>
                    <span className="muted">{a.detail}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">{t("noAuthentication")}</p>
            )}
            {d.signatures.length > 0 && <dl>{d.signatures.map((s, i) => <div key={i} className="tech-pair">{row("DKIM", `${s.domain} · ${s.selector} · ${s.algorithm}`)}</div>)}</dl>}

            <h3>{t("journey")}</h3>
            {d.hops.length ? (
              <ol className="tech-hops">
                {d.hops.map((h, i) => (
                  <li key={i}>
                    <div>
                      <b>{h.from || h.by || "?"}</b>
                      {h.ip && <button className="tech-value" title={t("copy")} onClick={() => copy(h.ip)}>{h.ip}</button>}
                    </div>
                    <div className="muted">
                      {[h.from && h.by && `→ ${h.by}`, h.protocol, h.tls, h.date && f.fullDate(h.date), h.delay !== null && `${h.delay < 0 ? "" : "+"}${h.delay} s`].filter(Boolean).join(" · ")}
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="muted">{t("noJourney")}</p>
            )}

            <h3>{t("onServer")}</h3>
            <dl>
              {row(t("folder"), d.folder)}
              {row("UID", d.uid)}
              {row(t("receivedAt"), d.internalDate && f.fullDate(d.internalDate))}
              {row(t("size"), f.bytes(d.size))}
              {row(t("flags"), [...d.flags, ...d.labels].join(", "))}
              {row(t("parts"), m.attachments.map((a) => `${a.part} ${a.type} (${f.bytes(a.size)})`).join(", "))}
            </dl>

            <details>
              <summary>{t("rawHeaders")}</summary>
              <pre>{d.headers}</pre>
            </details>
          </>
        )}
      </div>
      <div className="dialog-actions">
        {d && (
          <>
            <button className="text-button" onClick={() => copy(d.headers)}>
              <Copy size={14} /> {t("copyHeaders")}
            </button>
            <a
              className="text-button"
              href={source}
              download={file}
              onClick={(e) => {
                if (!isTauri) return;
                e.preventDefault();
                saveFile(source, file).catch((err: Error) => toast(err.message, "error"));
              }}
            >
              <Download size={14} /> {t("downloadSource")}
            </a>
          </>
        )}
        <button className="text-button" onClick={onClose}>{t("close")}</button>
      </div>
    </Dialog>,
    document.body,
  );
}
