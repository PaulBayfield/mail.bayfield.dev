// One message's text, in a sandboxed frame as tall as its content (see lib/mailHtml.ts).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MoreHorizontal, useToast } from "@paulbayfield/ui";
import { api, type Message } from "../lib/api";
import { useApp } from "../lib/app";
import { openExternal } from "../lib/desktop";
import { parseMailto } from "../lib/compose";
import { renderMail } from "../lib/mailHtml";
import { useSettings } from "../lib/settings";
import { useMenus } from "./appMenus";
import { showTip } from "./menus";

export function MailBody({ message: m, frame, onMenu }: { message: Message; frame?: React.RefObject<HTMLIFrameElement | null>; onMenu: (x: number, y: number) => void }) {
  const { t, settings, dark } = useSettings();
  const { compose, openMenu } = useApp();
  const { linkMenu, textMenu } = useMenus();
  const toast = useToast();
  const own = useRef<HTMLIFrameElement>(null);
  const ref = frame ?? own;
  const [shown, setShown] = useState(false);
  const [quote, setQuote] = useState(false);
  const open = useRef(quote);
  open.current = quote;
  const [height, setHeight] = useState(60);
  const images = settings.images || m.showImages || shown;

  const mail = useMemo(() => {
    const css = getComputedStyle(document.documentElement);
    const v = (name: string) => css.getPropertyValue(name).trim();
    return renderMail(m, images, { text: v("--text"), muted: v("--text-muted"), link: v("--primary"), border: v("--border-strong"), dark, white: settings.whiteMail });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m.id, m.bodyHtml, m.bodyText, m.attachments.length, images, settings.theme, settings.customTheme, settings.whiteMail, dark]);

  const observer = useRef<ResizeObserver>(undefined);
  const latest = useRef({ compose, openMenu, linkMenu, textMenu, onMenu });
  latest.current = { compose, openMenu, linkMenu, textMenu, onMenu };
  const wired = useRef<Document>(undefined);
  const wire = useCallback(() => {
    const doc = ref.current?.contentDocument;
    if (!doc?.body || wired.current === doc) return;
    wired.current = doc;
    const measure = () => {
      // The horizontal scrollbar of a wide newsletter takes room too.
      const bar = doc.body.scrollWidth > doc.body.clientWidth ? 14 : 0;
      setHeight(Math.ceil(doc.body.getBoundingClientRect().height) + bar);
    };
    // Wider than there's room for (a newsletter on a phone): made smaller, down to half its size.
    const fit = () => {
      doc.body.style.zoom = "";
      const room = doc.body.clientWidth;
      // What overflows covers the padding on its side.
      const need = doc.body.scrollWidth > room + 1 ? doc.body.scrollWidth + parseFloat(getComputedStyle(doc.body).paddingRight) : room;
      if (need > room + 1) doc.body.style.zoom = String(Math.max(0.5, room / need));
      measure();
    };
    let width = 0;
    observer.current?.disconnect();
    observer.current = new ResizeObserver(() => {
      const now = ref.current?.clientWidth ?? 0;
      if (now === width) return measure();
      width = now;
      fit();
    });
    observer.current.observe(doc.body);
    observer.current.observe(ref.current!);
    doc.addEventListener("load", fit, true);
    fit();
    doc.addEventListener("click", (e) => {
      const a = (e.target as Element).closest?.("a[href], area[href]");
      if (!a) return;
      e.preventDefault();
      const href = a.getAttribute("href")!;
      if (/^mailto:/i.test(href)) latest.current.compose({ kind: "new", ...parseMailto(href) });
      else if (/^(https?|tel):/i.test(href)) openExternal(href);
    });
    doc.addEventListener("auxclick", (e) => {
      const href = (e.target as Element).closest?.("a[href]")?.getAttribute("href");
      if (!href || !/^https?:/i.test(href)) return;
      e.preventDefault();
      openExternal(href);
    });
    // Where a link really goes, whatever its text says.
    const linkAt = (e: Event) => (e.target as Element).closest?.("a[href], area[href]") ?? null;
    let on: Element | null = null;
    doc.addEventListener("pointerover", (e) => {
      if (e.pointerType === "touch") return;
      const a = linkAt(e);
      if (a === on) return;
      on = a;
      const r = a?.getBoundingClientRect();
      const f = ref.current!.getBoundingClientRect();
      a?.removeAttribute("title");
      showTip(a && r ? { text: a.getAttribute("href")!.replace(/^mailto:/i, ""), rect: new DOMRect(f.x + r.x, f.y + r.y, r.width, r.height) } : null);
    });
    doc.addEventListener("mouseleave", () => {
      on = null;
      showTip(null);
    });
    doc.addEventListener("contextmenu", (e) => {
      // A finger held on the text selects it, on a link shows the phone's own menu.
      if (e.shiftKey || (e as PointerEvent).pointerType === "touch") return;
      e.preventDefault();
      showTip(null);
      const f = ref.current!.getBoundingClientRect();
      const [x, y] = [f.x + e.clientX, f.y + e.clientY];
      const href = linkAt(e)?.getAttribute("href");
      const text = doc.getSelection()?.toString().trim();
      const now = latest.current;
      if (text) now.openMenu(x, y, now.textMenu(text));
      else if (href && /^(https?|mailto):/i.test(href)) now.openMenu(x, y, now.linkMenu(href));
      else now.onMenu(x, y);
    });
    // The app's keys keep working once the text has been clicked.
    doc.addEventListener("keydown", (e) => {
      const copy = new KeyboardEvent("keydown", { key: e.key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey, bubbles: true, cancelable: true });
      if (!document.body.dispatchEvent(copy)) e.preventDefault();
    });
    // Menus and pickers close on a click outside of them: this one is outside too.
    doc.addEventListener("pointerdown", () => document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
  }, [ref]);
  useEffect(() => () => observer.current?.disconnect(), []);

  // As soon as the text is there: "load" waits for every picture, and until then the mail would be
  // cut short and its links dead.
  useEffect(() => {
    let frame = 0;
    const look = () => {
      const doc = ref.current?.contentDocument;
      if (doc?.URL === "about:srcdoc" && doc.body && doc.readyState !== "loading" && doc !== wired.current) {
        wire();
        doc.body.classList.toggle("show-quote", open.current);
      } else frame = requestAnimationFrame(look);
    };
    look();
    const stop = setTimeout(() => cancelAnimationFrame(frame), 10_000);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(stop);
    };
  }, [mail.srcdoc, ref, wire]);

  useEffect(() => {
    ref.current?.contentDocument?.body?.classList.toggle("show-quote", quote);
  }, [quote, ref]);

  const always = async () => {
    setShown(true);
    try {
      await api("/app/senders/images", { method: "PUT", body: { address: m.fromAddress, show: true } });
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };

  return (
    <>
      {mail.blocked && (
        <div className="mail-notice">
          <span>{t("imagesBlocked")}</span>
          <button className="link-button" onClick={() => setShown(true)}>{t("showImages")}</button>
          <button className="link-button" onClick={() => void always()}>{t("alwaysFrom")}</button>
        </div>
      )}
      <iframe
        ref={ref}
        className={`mail-frame${mail.paper ? " paper" : ""}`}
        aria-label={m.subject || t("body")}
        sandbox="allow-same-origin allow-modals"
        srcDoc={mail.srcdoc}
        style={{ height }}
        onLoad={() => {
          wire();
          ref.current?.contentDocument?.body?.classList.toggle("show-quote", quote);
        }}
      />
      {mail.hasQuote && (
        <button className="quote-toggle" title={t(quote ? "hideQuote" : "showQuote")} aria-expanded={quote} onClick={() => setQuote(!quote)}>
          <MoreHorizontal size={14} />
        </button>
      )}
    </>
  );
}
