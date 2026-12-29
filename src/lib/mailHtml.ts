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

/**
 * DOMPurify checks ALLOWED_URI_REGEXP against every attribute, not only addresses: without this list,
 * align="center" or width="600" would go too, and the layout of most newsletters with them.
 */
export const LAYOUT_ATTR = ["align", "valign", "width", "height", "bgcolor", "color", "face", "size", "border", "cellpadding", "cellspacing", "colspan", "rowspan", "span", "nowrap", "hspace", "vspace", "rules", "frame", "dir", "lang", "start", "type", "clear", "noshade", "scope", "coords", "shape"];

function clean(html: string): HTMLElement {
  return DOMPurify.sanitize(html, { WHOLE_DOCUMENT: true, RETURN_DOM: true, FORBID_TAGS, FORBID_ATTR, ADD_URI_SAFE_ATTR: LAYOUT_ATTR, ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|cid|data):|\/\/|www\.)/i }) as HTMLElement;
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Addresses in a text: "https://…", "www.…" and e-mail addresses, without the punctuation after them. */
const ADDRESSES = /\b((?:https?:\/\/|www\.)[^\s<>"]*[^\s<>".,;:!?)\]'])|([\w.+-]+@[\w-]+\.[\w.-]*\w)/gi;
const target = (all: string, url?: string) => (!url ? `mailto:${all}` : /^www\./i.test(url) ? `https://${url}` : url);

/** Plain text as HTML: links become links, line breaks stay. */
export function textToHtml(text: string) {
  let out = "";
  let at = 0;
  for (const m of text.matchAll(ADDRESSES)) {
    out += `${escapeHtml(text.slice(at, m.index))}<a href="${escapeHtml(target(m[0], m[1]))}">${escapeHtml(m[0])}</a>`;
    at = m.index + m[0].length;
  }
  return out + escapeHtml(text.slice(at));
}

/** Addresses only written out in an HTML mail, as links too. */
function linkText(root: HTMLElement) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const found: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (/:\/\/|www\.|@/i.test(node.data) && !node.parentElement?.closest("a, style, title")) found.push(node);
  }
  for (const node of found) {
    const parts: (string | Node)[] = [];
    let at = 0;
    for (const m of node.data.matchAll(ADDRESSES)) {
      const a = document.createElement("a");
      a.href = target(m[0], m[1]);
      a.textContent = m[0];
      parts.push(node.data.slice(at, m.index), a);
      at = m.index + m[0].length;
    }
    if (parts.length) node.replaceWith(...parts, node.data.slice(at));
  }
}

const QUOTES = ".gmail_quote_container, .gmail_quote, blockquote[type=cite], .moz-cite-prefix, .yahoo_quoted, .protonmail_quote, #appendonsend, #divRplyFwdMsg, #mail-editor-reference-message-container";

const BLANK = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/** A picture's size as the mail gives it, in pixels. */
function sizeOf(img: Element, side: "width" | "height"): number | null {
  const inline = new RegExp(`(?:^|[;\\s])${side}\\s*:\\s*([\\d.]+)px`, "i").exec(img.getAttribute("style") ?? "")?.[1];
  const value = inline ?? /^\s*([\d.]+)(px)?\s*$/i.exec(img.getAttribute(side) ?? "")?.[1];
  return value === undefined ? null : Number(value);
}

/** An empty picture with a text in the middle, cut where it doesn't fit. */
function labelled(text: string, width: number, height: number) {
  const fits = Math.floor((width - 12) / 6.6);
  const label = text.length > fits ? `${text.slice(0, Math.max(fits - 1, 1))}…` : text;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><text x="50%" y="50%" dy=".35em" text-anchor="middle" font-family="Segoe UI,system-ui,sans-serif" font-size="12" fill="#808080">${escapeHtml(label)}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** Keeps the place of a picture that isn't shown, so the rest stays where it should be. */
function holdPlace(img: Element, tracker: boolean) {
  const width = sizeOf(img, "width");
  const height = sizeOf(img, "height");
  const alt = img.getAttribute("alt")?.trim() ?? "";
  // An icon with only one side given is taken as square; a big picture's height can't be guessed.
  const side = width ?? height;
  const icon = side !== null && side <= 64;
  if (!tracker && !(width && height) && !icon) {
    img.removeAttribute("src");
    if (!alt) img.remove();
    return;
  }
  img.setAttribute("src", BLANK);
  img.setAttribute("alt", "");
  if (tracker) return;
  if (!width) img.setAttribute("width", String(side));
  if (!height) img.setAttribute("height", String(side));
  if (alt) {
    img.setAttribute("title", alt);
    // Often a button: its text is written in its place.
    if ((width ?? 0) >= 60 && (height ?? 0) >= 16) img.setAttribute("src", labelled(alt, width!, height!));
  }
  img.classList.add("mail-blocked");
}

export interface Rendered {
  srcdoc: string;
  /** Pictures left out because they're on the internet. */
  blocked: boolean;
  hasQuote: boolean;
  /** Shown on white: it has its own colours and the theme is dark, or it was asked for. */
  paper: boolean;
}

export function renderMail(m: Message, images: boolean, theme: Record<"text" | "muted" | "link" | "border", string> & { dark: boolean; white: boolean }): Rendered {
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
    const sides = [sizeOf(img, "width"), sizeOf(img, "height")].filter((v) => v !== null);
    const tiny = sides.length > 0 && sides.every((v) => v <= 1);
    const src = tiny ? null : picture(img.getAttribute("src") ?? "");
    if (src) img.setAttribute("src", src);
    else holdPlace(img, tiny);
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
  if (html) linkText(body);
  for (const a of root.querySelectorAll("a[href], area[href]")) {
    const href = a.getAttribute("href")!.trim();
    a.setAttribute("href", href.startsWith("//") ? `https:${href}` : /^www\./i.test(href) ? `https://${href}` : href);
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

  // Its own colours are made for a light page: fine on any light theme, on white in a dark one.
  const own = !!html && /bgcolor|background|<style|[^-]color\s*:|<font[^>]+color/i.test(html);
  const paper = theme.white || (own && theme.dark);
  const light = paper || own;
  const filled = body.hasAttribute("bgcolor") || /background/i.test(body.getAttribute("style") ?? "");
  const styles = [...root.querySelectorAll("head style")].map((s) => s.outerHTML).join("");
  const origin = serverUrl();
  const policy = `default-src 'none'; style-src 'unsafe-inline'; img-src data: ${origin}/api/app/messages/${images ? ` ${origin}/api/app/image` : ""}`;
  const attributes = ["style", "bgcolor", "class", "id", "dir"].flatMap((a) => (body.hasAttribute(a) ? [`${a}="${escapeHtml(body.getAttribute(a)!)}"`] : [])).join(" ");
  const colors = light ? { text: "#222222", muted: "#777777", link: "#1a73e8", border: "#dddddd" } : theme;
  const srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">
<style>
html{color-scheme:${light || !theme.dark ? "light" : "dark"};background:transparent}
body{margin:0;padding:${paper || filled ? "16px" : "1px 0"};font:14px/1.6 Inter,"Segoe UI",system-ui,-apple-system,sans-serif;color:${colors.text};overflow-wrap:break-word;overflow-x:auto;overflow-y:hidden}
img{max-width:100%}
.mail-blocked{background:rgba(128,128,128,.14);border-radius:4px}
.mail-own>:first-child{margin-top:0}.mail-own>:last-child{margin-bottom:0}
a{color:${colors.link}}
pre{white-space:pre-wrap;font-size:13px}
blockquote{margin:8px 0;padding-left:12px;border-left:2px solid ${colors.border};color:${colors.muted}}
.mail-plain{white-space:pre-wrap}
</style>${styles}
<style>html,body{height:auto!important;min-height:0!important}body:not(.show-quote) .mail-quote{display:none!important}</style></head><body ${attributes || (own ? "" : 'class="mail-own"')}>${body.innerHTML}</body></html>`;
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
