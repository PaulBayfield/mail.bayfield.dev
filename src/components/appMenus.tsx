// Right-click and hover, everywhere in the app. A view with its own menu calls preventDefault();
// everything else is answered here: people (`data-person`), links, text fields, selected text, and
// otherwise the app's own menu. Shift + right-click still gives the browser's.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Clipboard, ClipboardPaste, Compose, Copy, ExternalLink, PanelRight, Pencil, Refresh, Scissors, Search, Settings as SettingsIcon, useShell, useToast } from "@paulbayfield/ui";
import type { Address } from "../lib/api";
import { useApp } from "../lib/app";
import { openExternal } from "../lib/desktop";
import { parseMailto } from "../lib/compose";
import { useSettings } from "../lib/settings";
import { Face } from "./Face";
import { cleanEntries, type MenuEntry } from "./menus";
import { useViewMenu } from "./ViewOptions";

/** Marks an element as someone: a card on hover, their menu on right-click. */
export const person = (a: Address) => ({ "data-person": JSON.stringify({ name: a.name, address: a.address }) });
const personOf = (el: Element | null): Address | null => {
  const data = (el?.closest("[data-person]") as HTMLElement | null)?.dataset.person;
  return data ? (JSON.parse(data) as Address) : null;
};

export function useMenus() {
  const { t } = useSettings();
  const app = useApp();
  const toast = useToast();
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => toast(t("copied")), (e: Error) => toast(e.message, "error"));

  const personMenu = (a: Address): MenuEntry[] =>
    cleanEntries([
      { header: a.name || a.address },
      !app.isMe(a.address) && { label: t("write"), icon: <Pencil />, onClick: () => app.compose({ kind: "new", to: [a] }) },
      { label: t("theirMail"), icon: <Search />, onClick: () => app.navigate({ name: "search", q: `from:${a.address}` }) },
      { label: t("copyAddress"), icon: <Copy />, onClick: () => copy(a.address) },
    ]);
  const linkMenu = (href: string): MenuEntry[] => {
    if (/^mailto:/i.test(href)) {
      const to = parseMailto(href);
      return [
        { label: t("write"), icon: <Pencil />, onClick: () => app.compose({ kind: "new", ...to }) },
        { label: t("copyAddress"), icon: <Copy />, onClick: () => copy(to.to?.map((x) => x.address).join(", ") ?? "") },
      ];
    }
    return [
      { label: t("openLink"), icon: <ExternalLink />, onClick: () => openExternal(href) },
      { label: t("copyLink"), icon: <Copy />, onClick: () => copy(href) },
    ];
  };
  const textMenu = (text: string): MenuEntry[] => [
    { label: t("copy"), icon: <Copy />, shortcut: "Ctrl C", onClick: () => copy(text) },
    ...(text.length <= 100 ? [{ label: t("searchText", { q: text.length > 24 ? `${text.slice(0, 24)}…` : text }), icon: <Search />, onClick: () => app.navigate({ name: "search", q: text }) }] : []),
  ];
  return { personMenu, linkMenu, textMenu, copy };
}

const TEXT_INPUT = "input:not([type]), input[type=text], input[type=search], input[type=email], input[type=password], input[type=url], input[type=number], textarea";

export function AppMenus({ refresh }: { refresh: () => void }) {
  const { t } = useSettings();
  const app = useApp();
  const toast = useToast();
  const { openSettings, togglePanel } = useShell();
  const viewMenu = useViewMenu();
  const menus = useMenus();

  /** Cut, copy, paste… in a field or an editor, which gets the focus back first (the menu took it). */
  const fieldMenu = (el: HTMLElement): MenuEntry[] => {
    const input = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : null;
    const s = getSelection();
    const range = !input && s?.rangeCount && el.contains(s.anchorNode) ? s.getRangeAt(0).cloneRange() : null;
    const some = input ? input.selectionStart !== input.selectionEnd : !!range && !range.collapsed;
    const locked = !!input && (input.readOnly || input.disabled);
    const secret = input?.getAttribute("type") === "password";
    const back = () => {
      el.focus();
      if (!range) return;
      const now = getSelection()!;
      now.removeAllRanges();
      now.addRange(range);
    };
    const paste = async () => {
      try {
        // Asked for first: the browser may want to show its own question.
        const text = await navigator.clipboard.readText();
        back();
        document.execCommand("insertText", false, text);
      } catch {
        toast(t("pasteBlocked"), "error");
      }
    };
    const run = (command: string) => () => {
      back();
      document.execCommand(command);
    };
    return [
      { label: t("cut"), icon: <Scissors />, shortcut: "Ctrl X", disabled: !some || locked || secret, onClick: run("cut") },
      { label: t("copy"), icon: <Copy />, shortcut: "Ctrl C", disabled: !some || secret, onClick: run("copy") },
      { label: t("paste"), icon: <ClipboardPaste />, shortcut: "Ctrl V", disabled: locked, onClick: () => void paste() },
      "separator",
      { label: t("selectAllText"), icon: <Clipboard />, shortcut: "Ctrl A", onClick: () => (input ? (input.focus(), input.select()) : run("selectAll")()) },
    ];
  };

  const appMenu = (): MenuEntry[] => [
    { label: t("compose"), icon: <Compose />, shortcut: "C", onClick: () => app.compose({ kind: "new" }) },
    { label: t("refresh"), icon: <Refresh />, shortcut: "G", onClick: refresh },
    "separator",
    { label: t("togglePanel"), icon: <PanelRight />, shortcut: ".", onClick: togglePanel },
    { label: t("layout"), onClick: () => openSettings("layout") },
    { label: t("settings"), icon: <SettingsIcon />, shortcut: "Ctrl ,", onClick: () => openSettings() },
  ];

  const latest = useRef<(e: MouseEvent) => void>(() => {});
  latest.current = (e) => {
    if (e.defaultPrevented || e.shiftKey || !(e.target instanceof Element)) return;
    // Held with a finger: selecting, pasting and links are the phone's.
    if ((e as PointerEvent).pointerType === "touch" && !e.target.closest("[data-person]")) return;
    e.preventDefault();
    const el = e.target;
    if (el.closest(".context-menu, .tooltip")) return;
    const show = (entries: MenuEntry[]) => app.openMenu(e.clientX, e.clientY, entries);
    const field = el.closest<HTMLElement>(`${TEXT_INPUT}, [contenteditable=true]`);
    if (field) return show(fieldMenu(field));
    const who = personOf(el);
    if (who) return show(menus.personMenu(who));
    const link = el.closest("a[href]")?.getAttribute("href");
    if (link && /^(https?|mailto):/i.test(link)) return show(menus.linkMenu(link));
    const text = getSelection()?.toString().trim();
    if (text) return show(menus.textMenu(text));
    // Over a dialog, the rest of the app is out of reach.
    if (el.closest(".dialog-backdrop, .composer, [role=dialog]")) return;
    if (el.closest(".list")) return show([...appMenu().slice(0, 2), "separator", ...viewMenu(() => openSettings("layout"))]);
    show(appMenu());
  };
  useEffect(() => {
    const on = (e: MouseEvent) => latest.current(e);
    window.addEventListener("contextmenu", on);
    return () => window.removeEventListener("contextmenu", on);
  }, []);

  return <PersonCard />;
}

/** Who someone is, next to their name, with what can be done. Stays while the pointer is on it. */
function PersonCard() {
  const { t } = useSettings();
  const app = useApp();
  const { copy } = useMenus();
  const [at, setAt] = useState<{ who: Address; rect: DOMRect } | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setAt(null), []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current: Element | null = null;
    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch" || !(e.target instanceof Element)) return;
      if (card.current?.contains(e.target)) return clearTimeout(timer);
      const el = e.target.closest("[data-person]");
      if (el && el === current) return clearTimeout(timer);
      clearTimeout(timer);
      if (!el) {
        if (current) timer = setTimeout(() => ((current = null), close()), 220);
        return;
      }
      timer = setTimeout(() => {
        const who = el.isConnected && personOf(el);
        current = el;
        if (who) setAt({ who, rect: el.getBoundingClientRect() });
      }, 500);
    };
    const hide = (e: Event) => {
      if (e.target instanceof Node && card.current?.contains(e.target)) return;
      clearTimeout(timer);
      current = null;
      close();
    };
    document.addEventListener("pointerover", over);
    const events = ["pointerdown", "keydown", "wheel", "blur", "contextmenu"] as const;
    for (const type of events) window.addEventListener(type, hide, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", over);
      for (const type of events) window.removeEventListener(type, hide, true);
    };
  }, [close]);

  useLayoutEffect(() => {
    const el = card.current;
    if (!at || !el) return setPos(null);
    const { width, height } = el.getBoundingClientRect();
    const below = at.rect.bottom + 6 + height < innerHeight - 8;
    setPos({ left: Math.max(8, Math.min(at.rect.left, innerWidth - width - 8)), top: below ? at.rect.bottom + 6 : Math.max(8, at.rect.top - 6 - height) });
  }, [at]);

  if (!at) return null;
  const { who } = at;
  const then = (run: () => void) => () => {
    close();
    run();
  };
  return createPortal(
    <div ref={card} className="person-card" style={pos ?? { visibility: "hidden" }}>
      <div className="person-card-head">
        <Face name={who.name} address={who.address} size={38} />
        <span>
          <b>{who.name || who.address}</b>
          {who.name && <span className="muted small">{who.address}</span>}
        </span>
      </div>
      <div className="person-card-foot">
        {!app.isMe(who.address) && (
          <button className="text-button small" onClick={then(() => app.compose({ kind: "new", to: [who] }))}>
            <Pencil size={13} /> {t("write")}
          </button>
        )}
        <button className="text-button small" onClick={then(() => app.navigate({ name: "search", q: `from:${who.address}` }))}>
          <Search size={13} /> {t("theirMail")}
        </button>
        <button className="icon-button small" title={t("copyAddress")} onClick={then(() => copy(who.address))}>
          <Copy size={13} />
        </button>
      </div>
    </div>,
    document.body,
  );
}
