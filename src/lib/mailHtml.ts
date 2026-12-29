// Turning someone else's HTML into something safe to show.
//
// Three layers: DOMPurify removes scripts, forms and the like; the result is shown in a sandboxed
// frame that can't run scripts anyway; and the frame's own policy only allows pictures from this
// server, so nothing can call home however it was hidden.

import DOMPurify from "dompurify";
import { mediaUrl, partUrl, type Message } from "./api";
import { serverUrl } from "@paulbayfield/ui";

const FORBID_TAGS = ["form", "input", "button", "textarea", "select", "option", "video", "audio", "source", "picture", "svg", "math", "base", "meta", "link", "title", "dialog"];
const FORBID_ATTR = ["srcset", "ping", "autofocus", "popover", "popovertarget", "contenteditable", "tabindex"];

function clean(html: string): HTMLElement {
  return DOMPurify.sanitize(html, { WHOLE_DOCUMENT: true, RETURN_DOM: true, FORBID_TAGS, FORBID_ATTR, ALLOWED_URI_REGEXP: /^(?:https?|mailto|tel|cid|data):/i }) as HTMLElement;
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Plain text as HTML: links become links, line breaks stay. */
export function textToHtml(text: string) {
  return escapeHtml(text).replace(/\b(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])|([\w.+-]+@[\w-]+\.[\w.-]*\w)/g, (all, url?: string) => `<a href="${url ? all : `mailto:${all}`}">${all}</a>`);
}

const QUOTES = ".gmail_quote_container, .gmail_quote, blockquote[type=cite], .moz-cite-prefix, .yahoo_quoted, .protonmail_quote, #appendonsend, #divRplyFwdMsg, #mail-editor-reference-message-container";

export interface Rendered {
  srcdoc: string;
  /** Pictures left out because they're on the internet. */
  blocked: boolean;
  hasQuote: boolean;
  /** Has its own colours: shown on white, whatever the theme. */
  paper: boolean;
}

export function renderMail(m: Message, images: boolean, theme: Record<"text" | "muted" | "link" | "border", string> & { dark: boolean }): Rendered {
  const html = m.bodyHtml.trim();
  const root = clean(html || quoteText(m.bodyText));
  const body = root.querySelector("body") ?? root;
  let blocked = false;

  /** A picture's address, through our server or left out. */
  const picture = (address: string): string | null => {
    const url = address.trim();
    if (/^cid:/i.test(url)) {
      const cid = decodeURIComponent(url.slice(4));
      const a = m.attachments.find((x) => x.cid === cid);
      return a ? partUrl(m.id, a) : null;
    }
    if (/^data:image\/(png|jpe?g|gif|webp);/i.test(url)) return url;
    const full = url.startsWith("//") ? `https:${url}` : url;
    if (!/^https?:/i.test(full)) return null;
    if (!images) {
      blocked = true;
      return null;
    }
    return mediaUrl(`/image?u=${encodeURIComponent(full)}`);
  };
  const css = (text: string) =>
    text.replace(/@import[^;]*;?/gi, "").replace(/url\(\s*(["']?)(.*?)\1\s*\)/gi, (_, _q, url: string) => {
      const to = picture(url);
      return to ? `url("${to}")` : "none";
    });

  for (const img of root.querySelectorAll("img")) {
    // Invisible pictures only serve to tell the sender the mail was opened.
    const tiny = [img.getAttribute("width"), img.getAttribute("height")].some((v) => v !== null && /^[01](px)?$/.test(v.trim()));
    const src = tiny ? null : picture(img.getAttribute("src") ?? "");
    if (src) img.setAttribute("src", src);
    else {
      img.removeAttribute("src");
      if (tiny || !img.getAttribute("alt")) img.remove();
    }
  }
  for (const el of root.querySelectorAll("[background]")) {
    const to = picture(el.getAttribute("background")!);
    if (to) el.setAttribute("background", to);
    else el.removeAttribute("background");
  }
  for (const el of root.querySelectorAll("[style]")) {
    const style = el.getAttribute("style")!;
    if (/url\(|@import/i.test(style)) el.setAttribute("style", css(style));
  }
  for (const el of root.querySelectorAll("style")) el.textContent = css(el.textContent ?? "");
  for (const a of root.querySelectorAll("a[href], area[href]")) {
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noopener noreferrer");
    a.setAttribute("title", a.getAttribute("href")!);
  }

  // The conversation is already on screen: what an answer quotes of it is folded away.
  let hasQuote = false;
  const quote = body.querySelector(QUOTES);
  if (quote) {
    const range = document.createRange();
    range.setStart(body, 0);
    range.setEndBefore(quote);
    // A forwarded message is only a quote: nothing to fold.
    if (range.toString().trim()) {
      hasQuote = true;
      quote.classList.add("mail-quote");
      for (let el = quote.nextElementSibling; el; el = el.nextElementSibling) if (el.matches(QUOTES) || quote.matches("#appendonsend, #divRplyFwdMsg, .moz-cite-prefix")) el.classList.add("mail-quote");
    }
  }

  const paper = !!html && /bgcolor|background|<style|[^-]color\s*:|<font[^>]+color/i.test(html);
  const styles = [...root.querySelectorAll("head style")].map((s) => s.outerHTML).join("");
  const origin = serverUrl();
  const policy = `default-src 'none'; style-src 'unsafe-inline'; img-src data: ${origin}/api/app/messages/${images ? ` ${origin}/api/app/image` : ""}`;
  const attributes = ["style", "bgcolor", "class", "id", "dir"].flatMap((a) => (body.hasAttribute(a) ? [`${a}="${escapeHtml(body.getAttribute(a)!)}"`] : [])).join(" ");
  const colors = paper ? { text: "#222222", muted: "#777777", link: "#1a73e8", border: "#dddddd" } : theme;
  const srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">
<style>
html{color-scheme:${paper || !theme.dark ? "light" : "dark"};background:transparent}
body{margin:0;padding:${paper ? "16px" : "1px 0"};font:14px/1.6 Inter,"Segoe UI",system-ui,-apple-system,sans-serif;color:${colors.text};overflow-wrap:anywhere;overflow-x:auto;overflow-y:hidden}
img{max-width:100%}
.mail-own>:first-child{margin-top:0}.mail-own>:last-child{margin-bottom:0}
a{color:${colors.link}}
pre{white-space:pre-wrap;font-size:13px}
blockquote{margin:8px 0;padding-left:12px;border-left:2px solid ${colors.border};color:${colors.muted}}
.mail-plain{white-space:pre-wrap}
</style>${styles}
<style>html,body{height:auto!important;min-height:0!important}body:not(.show-quote) .mail-quote{display:none!important}</style></head><body ${attributes || (paper ? "" : 'class="mail-own"')}>${body.innerHTML}</body></html>`;
  return { srcdoc, blocked, hasQuote, paper };
}

/** Plain text, with the message it answers (the last lines starting with ">") as a quote. */
function quoteText(text: string) {
  const lines = text.split("\n");
  let start = lines.length;
  while (start > 0 && (/^>/.test(lines[start - 1]) || !lines[start - 1].trim())) start--;
  const quoted = lines.slice(start);
  if (!quoted.some((l) => l.startsWith(">"))) return `<div class="mail-plain">${textToHtml(text)}</div>`;
  // "On Monday, someone wrote:", on one or two lines.
  while (start > 0 && !lines[start - 1].trim()) start--;
  if (/:\s*$/.test(lines[start - 1] ?? "")) start -= /^(on|le|am|el|il)\b/i.test(lines[start - 1]) ? 1 : 2;
  start = Math.max(start, 0);
  return `<div class="mail-plain">${textToHtml(lines.slice(0, start).join("\n").trimEnd())}</div><div class="mail-plain gmail_quote">\n${textToHtml(lines.slice(start).join("\n"))}</div>`;
}

/** A message's HTML to quote in an answer: safe, and without what wouldn't travel with it. */
export function quotable(m: Message, keepInline: boolean): string {
  const root = clean(m.bodyHtml.trim() || `<div style="white-space:pre-wrap">${textToHtml(m.bodyText)}</div>`);
  if (!keepInline) for (const img of root.querySelectorAll('img[src^="cid:"]')) img.remove();
  for (const el of root.querySelectorAll("style")) el.remove();
  return (root.querySelector("body") ?? root).innerHTML;
}

/** What may go in a message being written: from a draft, or pasted. */
export const cleanInput = (html: string) =>
  DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ["p", "div", "br", "span", "b", "strong", "i", "em", "u", "s", "a", "ul", "ol", "li", "blockquote", "pre", "code", "h1", "h2", "h3", "table", "tbody", "thead", "tr", "td", "th", "hr"],
    ALLOWED_ATTR: ["href", "class", "colspan", "rowspan"],
  });
