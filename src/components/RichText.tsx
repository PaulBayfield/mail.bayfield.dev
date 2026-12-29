// Writing HTML: the editable area and its formatting buttons, shared by messages and signatures.

import { useRef, useState, type ReactNode, type RefObject } from "react";
import { LinkIcon, List, ListOrdered, PromptDialog } from "@paulbayfield/ui";
import { cleanInput } from "../lib/mailHtml";
import { useSettings } from "../lib/settings";
import { Bold, Italic, Underline } from "./icons";

export function useRichText(editor: RefObject<HTMLDivElement | null>, onChange: () => void) {
  const { t } = useSettings();
  const selection = useRef<Range | null>(null);
  const [asking, setAsking] = useState(false);

  const remember = () => {
    const s = getSelection();
    if (s?.rangeCount && editor.current?.contains(s.anchorNode)) selection.current = s.getRangeAt(0).cloneRange();
  };
  /** Back where the text was being written (a dialog or the file picker took the focus). */
  const restore = () => {
    editor.current?.focus();
    const s = getSelection()!;
    if (!selection.current || !editor.current?.contains(selection.current.startContainer)) return;
    s.removeAllRanges();
    s.addRange(selection.current);
  };
  const format = (command: string, value?: string) => {
    editor.current?.focus();
    document.execCommand(command, false, value);
    onChange();
  };
  const insert = (html: string) => {
    restore();
    document.execCommand("insertHTML", false, html);
    onChange();
  };

  const button = (label: string, icon: ReactNode, onClick: () => void, extra = "") => (
    <button type="button" className={`icon-button small ${extra}`} title={label} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      {icon}
    </button>
  );
  const buttons = (
    <>
      {button(t("bold"), <Bold size={15} />, () => format("bold"))}
      {button(t("italic"), <Italic size={15} />, () => format("italic"))}
      {button(t("underline"), <Underline size={15} />, () => format("underline"))}
      {button(t("bulletList"), <List size={15} />, () => format("insertUnorderedList"))}
      {button(t("numberedList"), <ListOrdered size={15} />, () => format("insertOrderedList"), "hide-narrow")}
      {button(t("addLink"), <LinkIcon size={15} />, () => {
        remember();
        setAsking(true);
      })}
    </>
  );
  const dialog = asking && (
    <PromptDialog
      title={t("addLink")}
      label={t("linkAddress")}
      initial="https://"
      action={t("addLink")}
      onClose={() => setAsking(false)}
      onSubmit={(value) => {
        setAsking(false);
        const url = /^(https?:|mailto:)/i.test(value) ? value : `https://${value}`;
        restore();
        if (getSelection()!.isCollapsed) insert(cleanInput(`<a href="${encodeURI(url)}">${url.replace(/[<&]/g, "")}</a>`));
        else format("createLink", url);
      }}
    />
  );
  /** Ctrl+B, I and U (Ctrl+B is the sidebar's everywhere else). True when it was one of them. */
  const keys = (e: React.KeyboardEvent): boolean => {
    const command = { b: "bold", i: "italic", u: "underline" }[e.key.toLowerCase()];
    if (!command || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.target !== editor.current) return false;
    e.preventDefault();
    e.stopPropagation();
    format(command);
    return true;
  };
  return { buttons, button, dialog, asking, remember, insert, keys };
}
