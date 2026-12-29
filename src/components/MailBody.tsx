// One message's text, in a sandboxed frame as tall as its content (see lib/mailHtml.ts).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MoreHorizontal, useToast } from "@paulbayfield/ui";
import { api, type Message } from "../lib/api";
import { useApp } from "../lib/app";
import { openExternal } from "../lib/desktop";
import { parseMailto } from "../lib/compose";
import { renderMail } from "../lib/mailHtml";
import { useSettings } from "../lib/settings";

export function MailBody({ message: m, frame }: { message: Message; frame?: React.RefObject<HTMLIFrameElement | null> }) {
  const { t, settings, dark } = useSettings();
  const { compose } = useApp();
  const toast = useToast();
  const own = useRef<HTMLIFrameElement>(null);
  const ref = frame ?? own;
  const [shown, setShown] = useState(false);
  const [quote, setQuote] = useState(false);
  const [height, setHeight] = useState(60);
  const images = settings.images || m.showImages || shown;

  const mail = useMemo(() => {
    const css = getComputedStyle(document.documentElement);
    const v = (name: string) => css.getPropertyValue(name).trim();
    return renderMail(m, images, { text: v("--text"), muted: v("--text-muted"), link: v("--primary"), border: v("--border-strong"), dark });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m.id, m.bodyHtml, m.bodyText, m.attachments.length, images, settings.theme, settings.customTheme, dark]);

  const observer = useRef<ResizeObserver>(undefined);
  const latest = useRef({ compose });
  latest.current = { compose };
  const onLoad = useCallback(() => {
    const doc = ref.current?.contentDocument;
    if (!doc?.body) return;
    const measure = () => {
      // The horizontal scrollbar of a wide newsletter takes room too.
      const bar = doc.body.scrollWidth > doc.body.clientWidth ? 14 : 0;
      setHeight(Math.ceil(doc.body.getBoundingClientRect().height) + bar);
    };
    observer.current?.disconnect();
    observer.current = new ResizeObserver(measure);
    observer.current.observe(doc.body);
    measure();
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
    // The app's keys keep working once the text has been clicked.
    doc.addEventListener("keydown", (e) => {
      const copy = new KeyboardEvent("keydown", { key: e.key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey, bubbles: true, cancelable: true });
      if (!document.body.dispatchEvent(copy)) e.preventDefault();
    });
    // Menus and pickers close on a click outside of them: this one is outside too.
    doc.addEventListener("pointerdown", () => document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
  }, [ref]);
  useEffect(() => () => observer.current?.disconnect(), []);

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
        title={m.subject || t("body")}
        sandbox="allow-same-origin allow-modals"
        srcDoc={mail.srcdoc}
        style={{ height }}
        onLoad={() => {
          onLoad();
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
