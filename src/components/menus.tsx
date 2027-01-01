// The app's own right-click menus and tooltips, in place of the browser's.
//
// Menus are drawn in a portal on <body>, at the pointer (or under a button), kept inside the window:
// nothing they open from can clip them. Tooltips: every `title` in the app becomes one, so nothing
// has to opt in; they show sooner, match the theme and can span several lines ("\n").

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MOBILE_QUERY, useMediaQuery } from "@paulbayfield/ui";

// --- Menus ---

export type MenuEntry =
  | { label: string; icon?: ReactNode; shortcut?: string; danger?: boolean; disabled?: boolean; checked?: boolean; /** The menu stays open. */ stay?: boolean; onClick: () => void }
  | { header: string }
  | "separator";

export interface MenuState {
  x: number;
  y: number;
  entries: MenuEntry[];
}

const MARGIN = 8;

/** At the bottom of the screen on phones. `stay`: its entries change while it's open, and so may what's behind it. */
export function ContextMenu({ menu, onClose, stay = false }: { menu: MenuState; onClose: () => void; stay?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const sheet = useMediaQuery(MOBILE_QUERY);

  // At the pointer, kept inside the window (above or left of it when there's no room).
  useLayoutEffect(() => {
    const el = ref.current!;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    setPos({
      left: Math.max(MARGIN, menu.x + w > window.innerWidth - MARGIN ? menu.x - w : menu.x),
      top: Math.max(MARGIN, menu.y + h > window.innerHeight - MARGIN ? Math.min(menu.y - h, window.innerHeight - h - MARGIN) : menu.y),
    });
    el.querySelector<HTMLButtonElement>(".menu-item:not(:disabled)")?.focus({ preventScroll: true });
  }, [menu.x, menu.y, stay || menu.entries]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const onKey = (e: KeyboardEvent) => {
      const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>(".menu-item:not(:disabled)") ?? [])];
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowDown") items[(i + 1) % items.length]?.focus();
      else if (e.key === "ArrowUp") items[(i - 1 + items.length) % items.length]?.focus();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    const close = () => onClose();
    window.addEventListener("keydown", onKey, true);
    // The sheet has a backdrop to close it; the keyboard going away resizes the window.
    if (sheet) return () => window.removeEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    if (!stay) document.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
      document.removeEventListener("scroll", close, true);
    };
  }, [onClose, stay, sheet]);

  return createPortal(
    <>
    {sheet && <div className="sheet-backdrop" onClick={onClose} />}
    <div
      ref={ref}
      className={`context-menu${sheet ? " sheet" : ""}`}
      role="menu"
      style={sheet ? undefined : pos ?? { left: -9999, top: 0, visibility: "hidden" }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {menu.entries.map((e, i) =>
        e === "separator" ? (
          <div key={i} className="menu-separator" />
        ) : "header" in e ? (
          <div key={i} className="context-menu-header">
            {e.header}
          </div>
        ) : (
          <button
            key={i}
            role={e.checked === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={e.checked}
            className={`menu-item${e.danger ? " danger" : ""}`}
            disabled={e.disabled}
            onClick={() => {
              if (!e.stay) onClose();
              e.onClick();
            }}
          >
            <span className="menu-item-icon">{e.icon}</span>
            <span className="menu-item-label">{e.label}</span>
            {e.shortcut && <kbd className="menu-item-shortcut">{e.shortcut}</kbd>}
          </button>
        ),
      )}
    </div>
    </>,
    document.body,
  );
}

/** Separators only between groups that have something in them. */
export function cleanEntries(entries: (MenuEntry | false | null | undefined)[]): MenuEntry[] {
  const out: MenuEntry[] = [];
  for (const e of entries) {
    if (!e) continue;
    if (e === "separator" && (out.length === 0 || out.at(-1) === "separator")) continue;
    out.push(e);
  }
  while (out.at(-1) === "separator") out.pop();
  return out;
}

// --- Tooltips ---

const DELAY = 450;
/** Moving straight to another element with a tooltip shows it at once, as menu bars do. */
const WARM = 400;

interface Tip {
  text: string;
  rect: DOMRect;
}

/** Shows one for something the page can't see into (a link in a mail's frame); null hides it. */
export const showTip = (tip: Tip | null) => window.dispatchEvent(new CustomEvent("mail:tip", { detail: tip }));

/** Takes the native tooltip off an element (keeping it as its label) and returns its text. */
function claim(el: Element): string {
  const title = el.getAttribute("title");
  if (title !== null) {
    el.removeAttribute("title");
    if (title) {
      (el as HTMLElement).dataset.tip = title;
      // An icon button labelled only by its title keeps that label for screen readers.
      if (!el.hasAttribute("aria-label") && !el.textContent?.trim()) el.setAttribute("aria-label", title.split("\n")[0]);
    }
  }
  return (el as HTMLElement).dataset.tip ?? "";
}

export function Tooltips() {
  const [tip, setTip] = useState<Tip | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current: Element | null = null;
    let hiddenAt = 0;
    // A tap is followed by mouse events too, and nothing would hide the tooltip after it.
    let touch = false;
    const pointer = (e: PointerEvent) => (touch = e.pointerType === "touch");
    const hide = () => {
      clearTimeout(timer);
      if (current) hiddenAt = Date.now();
      current = null;
      setTip(null);
    };
    const over = (e: MouseEvent) => {
      const el = e.target instanceof Element ? e.target.closest("[title], [data-tip]") : null;
      if (el === current) return;
      clearTimeout(timer);
      if (!el) return hide();
      const text = claim(el);
      if (!text || touch) return hide();
      const wasShowing = current !== null || Date.now() - hiddenAt < WARM;
      current = el;
      setTip(null);
      const show = () => el.matches(":hover") && current === el && setTip({ text, rect: el.getBoundingClientRect() });
      if (wasShowing) show();
      else timer = setTimeout(show, DELAY);
    };
    const out = (e: MouseEvent) => {
      // Left the window.
      if (!e.relatedTarget) hide();
    };
    const asked = (e: Event) => {
      const next = (e as CustomEvent<Tip | null>).detail;
      clearTimeout(timer);
      current = null;
      setTip(null);
      if (next) timer = setTimeout(() => setTip(next), DELAY);
    };
    window.addEventListener("mail:tip", asked);
    for (const type of ["pointerdown", "pointermove"] as const) window.addEventListener(type, pointer, true);
    document.addEventListener("mouseover", over);
    document.addEventListener("mouseout", out);
    // Anything the user does dismisses it.
    const events = ["dragstart", "mousedown", "keydown", "wheel", "blur", "contextmenu"] as const;
    for (const type of events) window.addEventListener(type, hide, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("mail:tip", asked);
      for (const type of ["pointerdown", "pointermove"] as const) window.removeEventListener(type, pointer, true);
      document.removeEventListener("mouseover", over);
      document.removeEventListener("mouseout", out);
      for (const type of events) window.removeEventListener(type, hide, true);
    };
  }, []);

  // Below the element, centred, kept inside the window; above it when there's no room below.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!tip || !el) return setPos(null);
    const { width, height } = el.getBoundingClientRect();
    const below = tip.rect.bottom + 6 + height < window.innerHeight - 4;
    setPos({
      left: Math.max(4, Math.min(tip.rect.left + tip.rect.width / 2 - width / 2, window.innerWidth - width - 4)),
      top: below ? tip.rect.bottom + 6 : tip.rect.top - 6 - height,
    });
  }, [tip]);

  if (!tip) return null;
  return createPortal(
    <div ref={ref} className="tooltip" role="tooltip" style={pos ? { left: pos.left, top: pos.top } : { visibility: "hidden" }}>
      {tip.text}
    </div>,
    document.body,
  );
}
