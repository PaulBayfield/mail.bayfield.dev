// Writing: a window in the corner (the whole screen on phones), saved as a draft while you type.

import { useCallback, useEffect, useRef, useState } from "react";
import { ConfirmDialog, LinkIcon, List, ListOrdered, Maximize, Minimize, Minus, MoreHorizontal, Paperclip, PromptDialog, Send, Trash, X, useToast } from "@paulbayfield/ui";
import { accountName, api, type Account, type Draft, type DraftFile } from "../lib/api";
import { useApp } from "../lib/app";
import { blankBody, signatureHtml, type Content } from "../lib/compose";
import { uploadFile } from "../lib/desktop";
import { cleanInput } from "../lib/mailHtml";
import { useSettings } from "../lib/settings";
import { FileCard, htmlText } from "./common";
import { AddressField } from "./AddressField";
import { Bold, Italic, Underline } from "./icons";

export interface ComposerStart {
  content: Content;
  /** Already saved: opened from Drafts, or taken back from the outbox. */
  draft?: Draft;
}

export function Composer({ start, onClose, onSent }: { start: ComposerStart; onClose: () => void; onSent: (draftId: string, seconds: number) => void }) {
  const { t, settings } = useSettings();
  const app = useApp();
  const toast = useToast();
  const accounts = app.mailbox?.accounts ?? [];
  const [content, setContent] = useState(start.content);
  const [files, setFiles] = useState<DraftFile[]>(start.draft?.files ?? []);
  const [uploads, setUploads] = useState<{ key: number; name: string; size: number; type: string }[]>([]);
  const [state, setState] = useState<"idle" | "saving" | "saved" | { error: string }>(start.draft ? "saved" : "idle");
  const [showCc, setShowCc] = useState(content.cc.length > 0 || content.bcc.length > 0);
  const [showQuote, setShowQuote] = useState(content.mode === "forward");
  const [size, setSize] = useState<"normal" | "small" | "large">("normal");
  const [sending, setSending] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [ask, setAsk] = useState<"subject" | "attachment" | "link" | null>(null);
  const editor = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const selection = useRef<Range | null>(null);

  // --- Saving: one request at a time, always with the latest content ---
  const latest = useRef(content);
  latest.current = content;
  const id = useRef<string | null>(start.draft?.id ?? null);
  const dirty = useRef(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<number>(undefined);

  const save = useCallback((): Promise<void> => {
    clearTimeout(timer.current);
    const run = queue.current
      .catch(() => {})
      .then(async () => {
        if (id.current && !dirty.current) return;
        dirty.current = false;
        setState("saving");
        const { to, cc, bcc, mode, sourceId, ...rest } = latest.current;
        const body = { ...rest, recipients: { to, cc, bcc } };
        try {
          if (id.current) await api(`/app/drafts/${id.current}`, { method: "PATCH", body });
          else {
            const d = await api<Draft>("/app/drafts", { body: { ...body, mode, sourceId } });
            id.current = d.id;
            if (d.files.length) setFiles(d.files);
            if (d.warning) toast(d.warning, "error");
          }
          setState("saved");
        } catch (e) {
          dirty.current = true;
          setState({ error: (e as Error).message });
          throw e;
        }
      });
    queue.current = run;
    return run;
  }, [toast]);

  const change = useCallback(
    (patch: Partial<Content>) => {
      latest.current = { ...latest.current, ...patch };
      setContent(latest.current);
      dirty.current = true;
      clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void save().catch(() => {}), 800);
    },
    [save],
  );

  useEffect(() => {
    editor.current!.innerHTML = cleanInput(content.bodyHtml);
    // A forwarded message brings its attachments: the server adds them to the draft.
    if (content.mode === "forward" && !id.current) void save().catch(() => {});
    if (content.to.length || content.mode === "reply") {
      editor.current!.focus();
      getSelection()?.collapse(editor.current!.firstChild ?? editor.current, 0);
    }
    const leaving = (e: BeforeUnloadEvent) => dirty.current && e.preventDefault();
    window.addEventListener("beforeunload", leaving);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener("beforeunload", leaving);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const typed = () => change({ bodyHtml: editor.current!.innerHTML });

  /** Another account to send from: its signature replaces the first one's. */
  const pickAccount = (next: Account) => {
    const el = editor.current!;
    const old = el.querySelector(".signature");
    if (old) old.outerHTML = signatureHtml(next);
    else if (next.signature && !el.textContent?.trim()) el.innerHTML = blankBody(next);
    else el.insertAdjacentHTML("beforeend", signatureHtml(next));
    change({ accountId: next.id, bodyHtml: el.innerHTML });
  };

  const text = () => {
    const copy = editor.current!.cloneNode(true) as HTMLElement;
    copy.querySelectorAll(".signature").forEach((x) => x.remove());
    return htmlText(copy.innerHTML);
  };

  const close = async () => {
    const { to, cc, bcc, subject, mode } = latest.current;
    const empty = !text() && !files.length && (mode !== "new" || (!subject && !to.length && !cc.length && !bcc.length));
    if (empty) return discard(true);
    try {
      if (dirty.current) await save();
      onClose();
      if (id.current) toast(t("draftSaved"));
      app.reloadMailbox();
    } catch (e) {
      toast(t("notSaved", { error: (e as Error).message }), "error");
    }
  };

  const discard = async (quiet = false) => {
    clearTimeout(timer.current);
    await queue.current.catch(() => {});
    onClose();
    if (id.current) await api(`/app/drafts/${id.current}`, { method: "DELETE" }).catch(() => {});
    if (!quiet) toast(t("discarded"));
    app.reloadMailbox();
  };

  const send = async (sure = false) => {
    const { to, cc, bcc, subject } = latest.current;
    if (sending || uploads.length) return;
    if (!to.length && !cc.length && !bcc.length) return toast(t("noRecipientError"), "error");
    if (!sure && !subject.trim()) return setAsk("subject");
    if (!sure && !files.length && /\b(attached|attachment|enclosed|pi[eè]ces? jointes?|ci-joint|en pj)\b/i.test(text())) return setAsk("attachment");
    setAsk(null);
    setSending(true);
    try {
      dirty.current = true;
      await save();
      await api(`/app/drafts/${id.current}/send`, { body: { undoSeconds: settings.undoSend } });
      onSent(id.current!, settings.undoSend);
    } catch (e) {
      setSending(false);
      toast((e as Error).message, "error");
    }
  };

  const attach = async (list: File[]) => {
    if (!list.length) return;
    const max = (app.server?.maxAttachmentsMb ?? 20) * 1024 * 1024;
    let total = files.reduce((n, x) => n + x.size, 0);
    const rows = list.map((file, i) => ({ file, key: Date.now() + i, name: file.name, size: file.size, type: file.type }));
    setUploads((u) => [...u, ...rows]);
    for (const { file, key } of rows) {
      total += file.size;
      try {
        if (total > max) throw new Error(t("tooLarge", { n: app.server?.maxAttachmentsMb ?? 20 }));
        if (!id.current) await save();
        const saved = await uploadFile(id.current!, file);
        setFiles((x) => [...x, saved]);
      } catch (e) {
        total -= file.size;
        toast((e as Error).message, "error");
      } finally {
        setUploads((u) => u.filter((x) => x.key !== key));
      }
    }
  };

  const format = (command: string, value?: string) => {
    editor.current?.focus();
    document.execCommand(command, false, value);
    typed();
  };

  const account = accounts.find((a) => a.id === content.accountId);
  const title = content.subject || t(content.mode === "forward" ? "forward" : content.mode === "reply" ? "reply" : "newMessage");
  const button = (label: string, icon: React.ReactNode, onClick: () => void, extra = "") => (
    <button type="button" className={`icon-button small ${extra}`} title={label} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      {icon}
    </button>
  );

  return (
    <div
      className={`composer ${size}${dropping ? " dropping" : ""}`}
      role="dialog"
      aria-label={title}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          void send();
        } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && "biu".includes(e.key.toLowerCase()) && e.target === editor.current) {
          // Ctrl+B is the sidebar's everywhere else.
          e.preventDefault();
          e.stopPropagation();
          format({ b: "bold", i: "italic", u: "underline" }[e.key.toLowerCase()]!);
        } else if (e.key === "Escape" && !ask) {
          e.preventDefault();
          e.stopPropagation();
          void close();
        }
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropping(false)}
      onDrop={(e) => {
        setDropping(false);
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        void attach([...e.dataTransfer.files]);
      }}
    >
      <header className="composer-head" onDoubleClick={() => setSize(size === "large" ? "normal" : "large")}>
        <button className="composer-title" onClick={() => size === "small" && setSize("normal")}>{title}</button>
        <span className="composer-state" title={typeof state === "object" ? state.error : undefined}>
          {typeof state === "object" ? <span className="error-text">{t("notSaved", { error: "" }).replace(/\s*:\s*$/, "")}</span> : state === "saving" ? t("savingDraft") : state === "saved" ? t("draftSaved") : ""}
        </span>
        {button(t(size === "small" ? "expand" : "minimize"), size === "small" ? <Maximize size={13} /> : <Minus size={14} />, () => setSize(size === "small" ? "normal" : "small"), "hide-mobile-too")}
        {size !== "small" && button(t(size === "large" ? "minimize" : "expand"), size === "large" ? <Minimize size={13} /> : <Maximize size={13} />, () => setSize(size === "large" ? "normal" : "large"), "hide-mobile-too")}
        {button(t("close"), <X size={15} />, () => void close())}
      </header>
      <div className="composer-fields">
        {accounts.length > 1 && (
          <div className="field-line">
            <span className="field-label">{t("from")}</span>
            <span className="account-dot" style={{ background: account?.color }} />
            <select className="from-select" aria-label={t("from")} value={content.accountId} onChange={(e) => pickAccount(accounts.find((a) => a.id === e.target.value)!)}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>{a.label ? `${accountName(a)} (${a.email})` : a.email}</option>
              ))}
            </select>
          </div>
        )}
        <AddressField label={t("to")} value={content.to} onChange={(to) => change({ to })} autoFocus={!content.to.length}>
          {!showCc && (
            <button type="button" className="link-button" onClick={() => setShowCc(true)}>
              {t("cc")} / {t("bcc")}
            </button>
          )}
        </AddressField>
        {showCc && <AddressField label={t("cc")} value={content.cc} onChange={(cc) => change({ cc })} />}
        {showCc && <AddressField label={t("bcc")} value={content.bcc} onChange={(bcc) => change({ bcc })} />}
        <div className="field-line">
          <span className="field-label">{t("subject")}</span>
          <input className="subject-input" aria-label={t("subject")} value={content.subject} maxLength={1000} onChange={(e) => change({ subject: e.target.value })} />
        </div>
      </div>
      <div className="composer-body">
        <div
          ref={editor}
          className="editor"
          contentEditable
          role="textbox"
          aria-multiline
          aria-label={t("body")}
          spellCheck
          onInput={typed}
          onClick={(e) => {
            // The empty space under the signature is where people click to start writing.
            const el = e.currentTarget;
            if (e.target !== el || text() || !getSelection()?.isCollapsed) return;
            getSelection()!.collapse(el.firstChild ?? el, 0);
          }}
          onPaste={(e) => {
            const pasted = [...e.clipboardData.files];
            const html = e.clipboardData.getData("text/html");
            // Office puts a picture of the text next to it: the text wins.
            if (pasted.length && !html) {
              e.preventDefault();
              return void attach(pasted);
            }
            if (!html) return;
            e.preventDefault();
            document.execCommand("insertHTML", false, cleanInput(html));
          }}
          onBlur={() => {
            const s = getSelection();
            if (s?.rangeCount && editor.current?.contains(s.anchorNode)) selection.current = s.getRangeAt(0).cloneRange();
          }}
        />
        {content.quoteHtml && (
          <>
            <button type="button" className="quote-toggle" title={t(showQuote ? "hideQuote" : "showQuote")} aria-expanded={showQuote} onClick={() => setShowQuote(!showQuote)}>
              <MoreHorizontal size={14} />
            </button>
            {showQuote && <iframe className="mail-frame quote-frame" title={t("showQuote")} sandbox="" srcDoc={quoteDoc(content.quoteHtml)} />}
          </>
        )}
        {(files.some((x) => !x.cid) || uploads.length > 0) && (
          <div className="files">
            {files.filter((x) => !x.cid).map((x) => (
              <FileCard
                key={x.id}
                {...x}
                onRemove={
                  <button
                    type="button"
                    className="icon-button small"
                    title={t("removeFile", { name: x.name })}
                    onClick={() => void api(`/app/drafts/${id.current}/files/${x.id}`, { method: "DELETE" }).then(() => setFiles((all) => all.filter((y) => y.id !== x.id)), (e: Error) => toast(e.message, "error"))}
                  >
                    <X size={13} />
                  </button>
                }
              />
            ))}
            {uploads.map((u) => (
              <FileCard key={u.key} name={u.name} type={u.type} size={u.size} action={<span className="spinner" />} />
            ))}
          </div>
        )}
      </div>
      <footer className="composer-foot">
        <button type="button" className="primary-button" title={`${t("send")} (Ctrl Enter)`} disabled={sending || uploads.length > 0} onClick={() => void send()}>
          <Send size={14} />
          {t("send")}
        </button>
        <span className="composer-tools">
          {button(t("bold"), <Bold size={15} />, () => format("bold"))}
          {button(t("italic"), <Italic size={15} />, () => format("italic"))}
          {button(t("underline"), <Underline size={15} />, () => format("underline"))}
          {button(t("bulletList"), <List size={15} />, () => format("insertUnorderedList"))}
          {button(t("numberedList"), <ListOrdered size={15} />, () => format("insertOrderedList"), "hide-narrow")}
          {button(t("addLink"), <LinkIcon size={15} />, () => {
            const s = getSelection();
            if (s?.rangeCount && editor.current?.contains(s.anchorNode)) selection.current = s.getRangeAt(0).cloneRange();
            setAsk("link");
          })}
          {button(t("attach"), <Paperclip size={15} />, () => picker.current?.click())}
        </span>
        <span className="toolbar-spacer" />
        {button(t("discard"), <Trash size={15} />, () => void discard(), "danger")}
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            void attach([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
      </footer>
      {dropping && <div className="drop-hint">{t("dropFiles")}</div>}
      {ask === "link" && (
        <PromptDialog
          title={t("addLink")}
          label={t("linkAddress")}
          initial="https://"
          action={t("addLink")}
          onClose={() => setAsk(null)}
          onSubmit={(value) => {
            setAsk(null);
            const url = /^(https?:|mailto:)/i.test(value) ? value : `https://${value}`;
            editor.current?.focus();
            const s = getSelection()!;
            if (selection.current) {
              s.removeAllRanges();
              s.addRange(selection.current);
            }
            if (s.isCollapsed) document.execCommand("insertHTML", false, cleanInput(`<a href="${encodeURI(url)}">${url.replace(/[<&]/g, "")}</a>`));
            else document.execCommand("createLink", false, url);
            typed();
          }}
        />
      )}
      {(ask === "subject" || ask === "attachment") && (
        <ConfirmDialog
          title={t(ask === "subject" ? "noSubjectConfirm" : "forgotAttachment")}
          text={t(ask === "subject" ? "noSubjectText" : "forgotAttachmentText")}
          action={t("sendAnyway")}
          onConfirm={() => send(true) as Promise<void>}
          onClose={() => setAsk(null)}
        />
      )}
    </div>
  );
}

const quoteDoc = (html: string) => {
  const css = getComputedStyle(document.documentElement);
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>body{margin:0;font:13px/1.5 system-ui,sans-serif;color:${css.getPropertyValue("--text-muted")}}img{max-width:100%}</style>${html}`;
};
