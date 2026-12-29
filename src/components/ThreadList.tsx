// The conversation list: one line each (two when it's narrow), with its account's colour. Click the
// avatar, or press X, to select several.

import { useEffect, useRef, type MouseEvent } from "react";
import { Avatar, Check, FileText, Filter, Paperclip, Search, Spinner, Star, X } from "@paulbayfield/ui";
import type { DraftRow, Thread } from "../lib/api";
import { useApp } from "../lib/app";
import { useSettings } from "../lib/settings";
import { peopleLine, useAct } from "./actions";
import { FolderInput, Inbox } from "./icons";
import { htmlText } from "./common";

export function ThreadList({ unreadOnly, setUnreadOnly, serverSearch, setServerSearch }: { unreadOnly: boolean; setUnreadOnly: (on: boolean) => void; serverSearch: boolean; setServerSearch: (on: boolean) => void }) {
  const { t } = useSettings();
  const app = useApp();
  const { list, route, open, selected, setSelected, account } = app;
  const { menu } = useAct();
  const last = useRef<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const threads = list.threads ?? [];

  // The conversation opened with the keys stays in view.
  useEffect(() => {
    if (open) box.current?.querySelector(`[data-thread="${CSS.escape(open)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open]);

  // The next page, as the end of the list comes near.
  const { loadMore, loadingMore, more } = list;
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!more || loadingMore || !end.current) return;
    const seen = new IntersectionObserver((e) => e[0].isIntersecting && void loadMore(), { root: box.current, rootMargin: "600px" });
    seen.observe(end.current);
    return () => seen.disconnect();
  }, [more, loadingMore, loadMore, threads.length]);

  const toggle = (th: Thread, range: boolean) => {
    const next = new Set(selected);
    const from = threads.findIndex((x) => x.threadId === last.current);
    const to = threads.indexOf(th);
    if (range && from >= 0) for (const x of threads.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(x.threadId);
    else if (!next.delete(th.threadId)) next.add(th.threadId);
    last.current = th.threadId;
    setSelected(next);
  };

  const click = (e: MouseEvent, th: Thread) => {
    if (e.shiftKey || e.ctrlKey || e.metaKey) return toggle(th, e.shiftKey);
    last.current = th.threadId;
    app.openThread(th.threadId);
  };

  const sentView = route.name === "sent" || (route.name === "folder" && app.mailbox?.accounts.some((a) => a.folders.some((f) => f.id === route.id && f.role === "sent")) === true);
  const many = (app.mailbox?.accounts.length ?? 0) > 1;

  return (
    <section className={`list${selected.size ? " selecting" : ""}`} aria-label={t("conversations")}>
      {selected.size ? <SelectionBar /> : <ListBar unreadOnly={unreadOnly} setUnreadOnly={setUnreadOnly} />}
      <div className="list-scroll" ref={box}>
        {threads.map((th) => {
          const a = account(th.accountId);
          const people = peopleLine(th, app.isMe, t, sentView);
          const isSelected = selected.has(th.threadId);
          return (
            <div
              key={th.threadId}
              data-thread={th.threadId}
              className={`thread${th.unread ? " unread" : ""}${open === th.threadId ? " active" : ""}${isSelected ? " selected" : ""}`}
              onClick={(e) => click(e, th)}
              onContextMenu={(e) => {
                e.preventDefault();
                const targets = isSelected ? threads.filter((x) => selected.has(x.threadId)) : [th];
                app.openMenu(e.clientX, e.clientY, menu(targets));
              }}
            >
              <button
                className="thread-avatar"
                aria-label={t("select")}
                aria-pressed={isSelected}
                onClick={(e) => {
                  e.stopPropagation();
                  toggle(th, e.shiftKey);
                }}
              >
                {isSelected ? <span className="thread-check on"><Check size={13} /></span> : <><Avatar name={people} size={26} /><span className="thread-check" /></>}
              </button>
              <button className="thread-people" aria-current={open === th.threadId || undefined}>
                <span>{people}</span>
                {th.count > 1 && <span className="thread-count">{th.count}</span>}
              </button>
              <span className="thread-text">
                <span className="thread-subject">{bare(th.subject) || t("noSubject")}</span>
                <span className="thread-snippet">{th.snippet}</span>
              </span>
              <span className="thread-marks">
                {th.flagged && <span className="starred-icon"><Star size={13} /></span>}
                {th.hasAttachments && <Paperclip size={13} />}
                {many && a && <span className="account-dot" style={{ background: a.color }} title={a.email} />}
              </span>
              <ThreadTime iso={th.date} />
            </div>
          );
        })}
        {more && <div ref={end} className="list-end">{loadingMore && <Spinner />}</div>}
        {list.error && <p className="list-note error-text">{list.error}</p>}
        {route.name === "search" && !list.loading && list.threads && !more && (
          <p className="list-note">
            {serverSearch ? t("searchedServer") : <button className="text-button" onClick={() => setServerSearch(true)}>{t("searchServer")}</button>}
          </p>
        )}
        {list.threads && !threads.length && !list.error && <Empty />}
        {!list.threads && list.loading && <Skeleton />}
      </div>
    </section>
  );
}

const bare = (subject: string) => subject.replace(/^\s*((re|tr|aw|sv)\s*(\[\d+\])?\s*:\s*)+/i, "");

function ThreadTime({ iso }: { iso: string }) {
  const { f } = useSettings();
  return (
    <time className="thread-time" dateTime={iso} title={f.fullDate(iso)}>
      {f.when(iso)}
    </time>
  );
}

function ListBar({ unreadOnly, setUnreadOnly }: { unreadOnly: boolean; setUnreadOnly: (on: boolean) => void }) {
  const { t } = useSettings();
  const { route, navigate } = useApp();
  const q = route.name === "search" ? route.q : "";
  return (
    <form
      className="list-bar"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        const text = String(new FormData(e.currentTarget).get("q") ?? "").trim();
        navigate(text ? { name: "search", q: text } : { name: "inbox" });
        (document.activeElement as HTMLElement | null)?.blur();
      }}
    >
      <label className="list-search" title={t("searchHint")}>
        <Search size={14} />
        <input key={q} name="q" defaultValue={q} placeholder={t("searchMail")} aria-label={t("searchMail")} autoComplete="off" enterKeyHint="search" />
        {q && (
          <button type="button" className="icon-button small" aria-label={t("back")} onClick={() => navigate({ name: "inbox" })}>
            <X size={13} />
          </button>
        )}
      </label>
      <button type="button" className={`icon-button${unreadOnly ? " active" : ""}`} aria-pressed={unreadOnly} title={t("onlyUnread")} onClick={() => setUnreadOnly(!unreadOnly)}>
        <Filter size={14} />
      </button>
    </form>
  );
}

function SelectionBar() {
  const { t } = useSettings();
  const app = useApp();
  const { buttons, openMove } = useAct();
  const threads = (app.list.threads ?? []).filter((x) => app.selected.has(x.threadId));
  return (
    <div className="list-bar" role="toolbar">
      <button className="icon-button" title={t("clearSelection")} onClick={() => app.setSelected(new Set())}>
        <X />
      </button>
      <span className="list-selected">{t("selectedCount", { n: threads.length })}</span>
      <button className="link-button hide-narrow" onClick={() => app.setSelected(new Set((app.list.threads ?? []).map((x) => x.threadId)))}>
        {t("selectAll")}
      </button>
      <span className="toolbar-spacer" />
      {buttons(threads).map((b) => (
        <button key={b.action} className={`icon-button${b.danger ? " danger" : ""}`} title={b.label} onClick={() => app.act(b.action, threads)}>
          {b.icon}
        </button>
      ))}
      <button
        className="icon-button"
        title={t("move")}
        disabled={new Set(threads.map((x) => x.accountId)).size !== 1}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          openMove(threads, { x: r.left, y: r.bottom + 4 });
        }}
      >
        <FolderInput />
      </button>
    </div>
  );
}

function Empty() {
  const { t } = useSettings();
  const { route } = useApp();
  return (
    <div className="empty">
      {route.name === "search" ? <Search size={26} /> : <Inbox size={28} />}
      <strong>{t(route.name === "search" ? "emptySearch" : route.name === "inbox" ? "emptyInbox" : "emptyList")}</strong>
      {route.name === "inbox" && <span>{t("emptyInboxHint")}</span>}
      {route.name === "search" && <span>{t("searchHint")}</span>}
    </div>
  );
}

const Skeleton = () => (
  <div aria-hidden>
    {Array.from({ length: 12 }, (_, i) => (
      <div key={i} className="thread skeleton">
        <span className="thread-avatar"><i style={{ width: 26, height: 26, borderRadius: 13 }} /></span>
        <span className="thread-people"><i style={{ width: 70 + ((i * 37) % 50) }} /></span>
        <span className="thread-text"><i style={{ width: `${45 + ((i * 23) % 45)}%` }} /></span>
      </div>
    ))}
  </div>
);

export function DraftList({ drafts, loading }: { drafts: DraftRow[] | undefined; loading: boolean }) {
  const { t } = useSettings();
  const { compose, account } = useApp();
  return (
    <section className="list" aria-label={t("drafts")}>
      <div className="list-scroll">
        {drafts?.map((d) => {
          const people = [...(d.recipients.to ?? []), ...(d.recipients.cc ?? [])].map((p) => p.name || p.address).join(", ");
          const a = account(d.accountId);
          return (
            <div key={d.id} className="thread" onClick={() => compose({ kind: "draft", id: d.id })}>
              <span className="thread-avatar"><span className="draft-icon"><FileText size={14} /></span></span>
              <button className="thread-people"><span>{people || t("noRecipient")}</span></button>
              <span className="thread-text">
                <span className="thread-subject">{d.subject || t("noSubject")}</span>
                <span className="thread-snippet">{htmlText(d.bodyHtml)}</span>
              </span>
              <span className="thread-marks">
                {d.state === "failed" && <span className="badge bad" title={d.error}>!</span>}
                {(d.state === "queued" || d.state === "sending") && <span className="badge">{t("sending")}</span>}
                {d.hasAttachments && <Paperclip size={13} />}
                {a && <span className="account-dot" style={{ background: a.color }} title={a.email} />}
              </span>
              <ThreadTime iso={d.updatedAt} />
            </div>
          );
        })}
        {drafts && !drafts.length && <Empty />}
        {!drafts && loading && <Skeleton />}
      </div>
    </section>
  );
}
