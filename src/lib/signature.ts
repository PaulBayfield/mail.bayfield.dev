// Signatures: HTML of the user's own, with styles and pictures. Everything else in a message being
// written stays plain rich text.

import DOMPurify from "dompurify";
import type { Account } from "./api";
import { mediaUrl } from "./api";
import { LAYOUT_ATTR, cleanInput, escapeHtml } from "./mailHtml";

const RICH: Parameters<typeof DOMPurify.sanitize>[1] = {
  ALLOWED_TAGS: ["p", "div", "br", "span", "b", "strong", "i", "em", "u", "s", "small", "sup", "sub", "font", "center", "a", "ul", "ol", "li", "blockquote", "pre", "code", "h1", "h2", "h3", "h4", "table", "tbody", "thead", "tfoot", "tr", "td", "th", "hr", "img"],
  ALLOWED_ATTR: ["href", "src", "alt", "title", "style", "class", "width", "height", "align", "valign", "bgcolor", "color", "face", "size", "border", "cellpadding", "cellspacing", "colspan", "rowspan"],
  ALLOW_DATA_ATTR: false,
  ADD_URI_SAFE_ATTR: LAYOUT_ATTR,
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:|data:image\/(?:png|jpe?g|gif|webp);)/i,
};
const parse = (html: string) => new DOMParser().parseFromString(html, "text/html").body;

/** What's stored, as HTML: older ones, and ones typed as text, have no tags. */
export function signatureContent(signature: string): string {
  const s = signature.trim();
  if (!/<[a-z!/]/i.test(s)) return escapeHtml(s).replace(/\n/g, "<br>");
  return DOMPurify.sanitize(s, RICH) as unknown as string;
}

export const signatureHtml = (a: Account | undefined, reply = false) => (a?.signature.trim() && (!reply || a.signatureReplies) ? `<div class="signature">${signatureContent(a.signature)}</div>` : "");

/**
 * A message or signature ready for the editor: styles and pictures only inside signatures (or
 * everywhere, for a signature by itself). Pictures from the internet load through the server, like
 * those of received mail; `fromEditor` puts their address back.
 */
export function toEditor(html: string, message = false): string {
  const body = parse(DOMPurify.sanitize(html, RICH) as unknown as string);
  if (message) {
    const kept = [...body.querySelectorAll(".signature")].filter((s) => !s.parentElement?.closest(".signature"));
    const inside = kept.map((s) => s.innerHTML);
    kept.forEach((s, i) => (s.innerHTML = `signature-${i}`));
    const plain = parse(cleanInput(body.innerHTML));
    plain.querySelectorAll(".signature").forEach((s, i) => (s.innerHTML = inside[i] ?? ""));
    body.innerHTML = plain.innerHTML;
  }
  for (const img of body.querySelectorAll("img")) {
    const src = img.getAttribute("src") ?? "";
    if (!/^https?:/i.test(src)) continue;
    img.setAttribute("data-src", src);
    img.setAttribute("src", mediaUrl(`/image?u=${encodeURIComponent(src)}`));
  }
  return body.innerHTML;
}

export function fromEditor(el: HTMLElement): string {
  // Parsed apart from the page, or the pictures would load from their real address.
  const body = parse(el.innerHTML);
  for (const img of body.querySelectorAll("img[data-src]")) {
    img.setAttribute("src", img.getAttribute("data-src")!);
    img.removeAttribute("data-src");
  }
  return body.innerHTML;
}
