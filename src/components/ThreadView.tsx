// The reading pane: the actions, the subject, then the conversation as cards. Older messages are
// folded; the last one and the unread ones are open.

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronDown, ChevronUp, Copy, Info, Mail, MoreHorizontal, Printer, Search, Spinner, Star, useShell, useToast } from "@paulbayfield/ui";
import { accountName, isPicture, partUrl, type Address, type Conversation, type Message } from "../lib/api";
import { useApp } from "../lib/app";
import { openExternal } from "../lib/desktop";
import { bareSubject } from "../lib/subject";
import { parseMailto } from "../lib/compose";
import { useSettings } from "../lib/settings";
import { firstName, useAct } from "./actions";
import { person } from "./appMenus";
import { Face } from "./Face";
import { FileCard } from "./common";
import { FolderInput, Forward, Reply, ReplyAll } from "./icons";
import { MailBody } from "./MailBody";
import { cleanEntries } from "./menus";
import { useFolderName } from "./Sidebar";
import { Technical } from "./Technical";

export function ThreadView({ conversation: c, loading, error }: { conversation: Conversation | undefined; loading: boolean; error: string | null }) {
  const { t, settings } = useSettings();
  const app = useApp();
  const { mobile, togglePanel } = useShell();
  const { buttons, openMove, menu } = useAct();
  const folderName = useFolderName();
  const scroll = useRef<HTMLDivElement>(null);
  const account = c && app.account(c.accountId);

  if (!c)
    return (
      <section className="reader empty">
        {loading ? <Spinner /> : error ? <span className="error-text">{error}</span> : <><Mail size={28} /><span>{t("nothingOpen")}</span></>}
      </section>
    );

  const target = [{ threadId: c.id, accountId: c.accountId, unread: c.messages.some((m) => !m.seen), flagged: c.messages.some((m) => m.flagged) }];
  const all = buttons(target);
  // Phones have room for the most used ones; the rest is in the menu.
  const main = all.filter((b) => ["archive", "inbox", ...(mobile ? ["trash", "delete", "read", "unread"] : [])].includes(b.action));
  const rest = all.filter((b) => !main.includes(b));
  const last = c.messages.at(-1)!;
  const people = [...(last.recipients.to ?? []), ...(last.recipients.cc ?? [])].filter((a) => !app.isMe(a.address));
  const folders = [...new Map(c.messages.flatMap((m) => m.folders).map((x) => [x.id, x])).values()].filter((x) => x.role !== "sent" || c.messages.every((m) => app.isMe(m.fromAddress)));

  return (
    <section className="reader">
      <div
        className="reader-bar"
        role="toolbar"
        onContextMenu={(e) => {
          if (e.shiftKey) return;
          e.preventDefault();
          app.openMenu(e.clientX, e.clientY, menu(target));
        }}
      >
        {(mobile || settings.pane === "off") && (
          <button className="icon-button" title={t("back")} onClick={() => app.openThread(null)}>
            <ArrowLeft />
          </button>
        )}
        {mobile && <span className="toolbar-spacer" />}
        {main.map((b) => (
          <button key={b.action} className="bar-button" title={`${b.label}${b.key ? ` (${b.key})` : ""}`} onClick={() => app.act(b.action, target)}>
            {b.icon}
            <span className="hide-narrow">{b.label}</span>
          </button>
        ))}
        <button
          className="bar-button"
          title={`${t("move")} (V)`}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            openMove(target, { x: r.left, y: r.bottom + 4 });
          }}
        >
          <FolderInput />
          <span className="hide-narrow">{t("move")}</span>
        </button>
        {!mobile && rest.map((b) => (
          <button key={b.action} className={`icon-button${b.danger ? " danger" : ""}`} title={`${b.label}${b.key ? ` (${b.key})` : ""}`} onClick={() => app.act(b.action, target)}>
            {b.icon}
          </button>
        ))}
        {mobile && (
          <button
            className="icon-button"
            title={t("more")}
            onClick={() =>
              app.openMenu(0, 0, [
                ...rest.map((b) => ({ label: b.label, icon: b.icon, onClick: () => app.act(b.action, target) })),
                "separator",
                { label: t("details"), icon: <Info />, onClick: togglePanel },
              ])
            }
          >
            <MoreHorizontal />
          </button>
        )}
      </div>
      <div className="reader-scroll" ref={scroll}>
        <div className="reader-page">
          <h2 className="reader-subject">{bareSubject(c.subject) || t("noSubject")}</h2>
          <div className="reader-meta">
            {account && (
              <span className="reader-account">
                <span className="account-dot" style={{ background: account.color }} />
                <b>{accountName(account)}</b>
                {account.label && <span className="muted">{account.email}</span>}
              </span>
            )}
            {folders.map((x) => (
              <span key={x.id} className="badge">{folderName(x)}</span>
            ))}
          </div>
          {c.error && <p className="mail-notice">{t("textMissing", { error: c.error })}</p>}
          <Cards key={c.id} messages={c.messages} />
          <div className="reader-answer">
            <button className="text-button" title={`${t("reply")} (R)`} onClick={() => app.compose({ kind: "reply", message: last })}>
              <Reply size={14} /> {t("reply")}
            </button>
            {people.length > (app.isMe(last.fromAddress) ? 1 : 0) && (
              <button className="text-button" title={`${t("replyAll")} (A)`} onClick={() => app.compose({ kind: "replyAll", message: last })}>
                <ReplyAll size={14} /> {t("replyAll")}
              </button>
            )}
            <button className="text-button" title={`${t("forward")} (F)`} onClick={() => app.compose({ kind: "forward", message: last })}>
              <Forward size={14} /> {t("forward")}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

function Cards({ messages }: { messages: Message[] }) {
  // As they were when the conversation was opened: reading it doesn't fold them.
  const [unfolded, setUnfolded] = useState(() => new Set(messages.filter((m, i) => !m.seen || i === messages.length - 1).map((m) => m.id)));
  const known = useRef(new Set(messages.map((m) => m.id)));
  const first = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Arrived while reading.
    const fresh = messages.filter((m) => !known.current.has(m.id));
    if (!fresh.length) return;
    fresh.forEach((m) => known.current.add(m.id));
    setUnfolded((s) => new Set([...s, ...fresh.map((m) => m.id)]));
  }, [messages]);
  // A long conversation starts at the first message to read.
  const start = messages.find((m) => unfolded.has(m.id))?.id;
  useEffect(() => {
    if (messages.length > 3) first.current?.scrollIntoView({ block: "start" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="cards">
      {messages.map((m) => (
        <div key={m.id} ref={m.id === start ? first : undefined}>
          <Card
            message={m}
            open={unfolded.has(m.id)}
            toggle={() =>
              setUnfolded((s) => {
                const next = new Set(s);
                if (!next.delete(m.id)) next.add(m.id);
                return next;
              })
            }
          />
        </div>
      ))}
    </div>
  );
}

function Card({ message: m, open, toggle }: { message: Message; open: boolean; toggle: () => void }) {
  const { t, f } = useSettings();
  const app = useApp();
  const { mobile } = useShell();
  const toast = useToast();
  const [details, setDetails] = useState(false);
  const [tech, setTech] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const mine = app.isMe(m.fromAddress);
  const name = mine ? t("me") : m.fromName || m.fromAddress;
  const { to = [], cc = [], bcc = [] } = m.recipients;
  const everyone = [...to, ...cc, ...bcc];
  const short = everyone.slice(0, 4).map((a) => (app.isMe(a.address) ? t("me") : firstName(a.name || a.address))).join(", ") + (everyone.length > 4 ? ` +${everyone.length - 4}` : "");
  const files = m.attachments.filter((a) => !a.inline);

  const more = (x: number, y: number) =>
    app.openMenu(
      x,
      y,
      cleanEntries([
        { label: t("reply"), icon: <Reply size={14} />, shortcut: "R", onClick: () => app.compose({ kind: "reply", message: m }) },
        { label: t("replyAll"), icon: <ReplyAll size={14} />, shortcut: "A", onClick: () => app.compose({ kind: "replyAll", message: m }) },
        { label: t("forward"), icon: <Forward size={14} />, shortcut: "F", onClick: () => app.compose({ kind: "forward", message: m }) },
        "separator",
        !mine && { label: t("mailFrom", { name }), icon: <Search size={14} />, onClick: () => app.navigate({ name: "search", q: `from:${m.fromAddress}` }) },
        { label: t("copyAddress"), icon: <Copy size={14} />, onClick: () => void navigator.clipboard.writeText(m.fromAddress).then(() => toast(t("copied"))) },
        open && { label: t("print"), icon: <Printer size={14} />, onClick: () => frame.current?.contentWindow?.print() },
        "separator",
        { label: t("technical"), icon: <Info size={14} />, onClick: () => setTech(true) },
      ]),
    );

  return (
    <>
    {tech && <Technical message={m} onClose={() => setTech(false)} />}
    <article
      className={`card${open ? " open" : ""}${m.seen ? "" : " unread"}`}
      onContextMenu={(e) => {
        // People, links and selected text have their own (appMenus.tsx).
        if (e.shiftKey || (e.target as Element).closest("[data-person], a[href]") || getSelection()?.toString().trim()) return;
        e.preventDefault();
        more(e.clientX, e.clientY);
      }}
    >
      <header className="card-head" onClick={(e) => !(e.target as Element).closest("button, a, .card-details") && toggle()}>
        <span className="card-avatar" {...person({ name: m.fromName, address: m.fromAddress })}>
          <Face name={m.fromName} address={m.fromAddress} size={34} />
        </span>
        <div className="card-who">
          <span className="card-name" {...person({ name: m.fromName, address: m.fromAddress })}>
            {name}
            {open && !mine && m.fromName && <span className="card-address">{m.fromAddress}</span>}
          </span>
          {open ? (
            <button className="card-to" aria-expanded={details} onClick={() => setDetails(!details)}>
              {t("toLine", { people: short || t("noRecipient") })} {details ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
          ) : (
            <span className="card-snippet">{m.snippet}</span>
          )}
        </div>
        {m.flagged && <span className="starred-icon"><Star size={14} /></span>}
        {open && (
          <span className="card-tools">
            <button className="icon-button small" title={t("reply")} onClick={() => app.compose({ kind: "reply", message: m })}>
              <Reply size={15} />
            </button>
            {everyone.length > 1 && (
              <button className="icon-button small hide-narrow" title={t("replyAll")} onClick={() => app.compose({ kind: "replyAll", message: m })}>
                <ReplyAll size={15} />
              </button>
            )}
            <button
              className="icon-button small"
              title={t("more")}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                more(r.right - 200, r.bottom + 4);
              }}
            >
              <MoreHorizontal size={15} />
            </button>
          </span>
        )}
        <time className="card-time" dateTime={m.date} title={f.fullDate(m.date)}>
          {mobile ? f.when(m.date) : f.ago(m.date)}
        </time>
      </header>
      {open && (
        <div className="card-body">
          {details && (
            <dl className="card-details">
              <People label={t("from")} list={[{ name: m.fromName, address: m.fromAddress }]} />
              <People label={t("to")} list={to} />
              <People label={t("cc")} list={cc} />
              <People label={t("bcc")} list={bcc} />
              <dt>{t("date")}</dt>
              <dd>{f.fullDate(m.date)}</dd>
              <dt />
              <dd><button className="link-button small" onClick={() => setTech(true)}>{t("technical")}</button></dd>
            </dl>
          )}
          {m.bodyLoaded && !m.bodyHtml && !m.bodyText ? <p className="muted">{t("emptyMessage")}</p> : m.bodyLoaded && <MailBody message={m} frame={frame} onMenu={more} />}
          {files.length > 0 && (
            <div className="files">
              {files.map((a) => (
                <FileCard key={a.part} name={a.name} type={a.type} size={a.size} src={isPicture(a.type) && a.size < 3_000_000 ? partUrl(m.id, a) : undefined} href={partUrl(m.id, a, true)} />
              ))}
            </div>
          )}
          {m.unsubscribe && (
            <button className="link-button small unsubscribe" onClick={() => (/^mailto:/i.test(m.unsubscribe) ? app.compose({ kind: "new", accountId: m.accountId, ...parseMailto(m.unsubscribe) }) : openExternal(m.unsubscribe))}>
              {t("unsubscribe")}
            </button>
          )}
        </div>
      )}
    </article>
    </>
  );
}

function People({ label, list }: { label: string; list: Address[] }) {
  if (!list.length) return null;
  return (
    <>
      <dt>{label}</dt>
      <dd>{list.map((a, i) => <span key={a.address}>{i > 0 && ", "}<span className="someone" {...person(a)}>{a.name ? `${a.name} <${a.address}>` : a.address}</span></span>)}</dd>
    </>
  );
}
