// The actions on conversations, as the list, the reading pane, the menus and the keys offer them.

import type { ReactNode } from "react";
import { Archive, Ban, Mail, Star, Trash } from "@paulbayfield/ui";
import type { Action, Thread } from "../lib/api";
import { useApp } from "../lib/app";
import { useSettings, type Swipe, type T } from "../lib/settings";
import { FolderInput, Inbox, MailOpen } from "./icons";
import { cleanEntries, type MenuEntry } from "./menus";
import { useFolderName } from "./Sidebar";

export interface ActionButton {
  action: Action;
  label: string;
  icon: ReactNode;
  key?: string;
  danger?: boolean;
}

/** What sliding a conversation to one side does. */
export interface SwipeButton {
  kind: Swipe;
  label: string;
  icon: ReactNode;
  /** It goes away with it. */
  leaves: boolean;
  run: () => void;
}

/** The actions each choice stands for, depending on where the conversation is and what it has. */
const SWIPE_ACTIONS: Partial<Record<Swipe, Action[]>> = { archive: ["archive", "inbox"], trash: ["trash", "delete"], read: ["read", "unread"], star: ["star", "unstar"], junk: ["junk"] };

type Target = Pick<Thread, "threadId" | "accountId" | "unread" | "flagged">;

/** What can be done with these conversations, where they are. */
export function useAct() {
  const app = useApp();
  const { t } = useSettings();
  const folderName = useFolderName();
  const folder = app.route.name === "folder" ? app.mailbox?.accounts.flatMap((a) => a.folders).find((f) => f.id === (app.route as { id: string }).id) : undefined;
  const role = folder ? folder.role : app.route.name === "inbox" || app.route.name === "junk" || app.route.name === "trash" || app.route.name === "sent" || app.route.name === "all" ? app.route.name : null;

  const buttons = (threads: Target[]): ActionButton[] => {
    const read: ActionButton = threads.some((x) => x.unread)
      ? { action: "read", label: t("markRead"), icon: <MailOpen />, key: "U" }
      : { action: "unread", label: t("markUnread"), icon: <MailOpen />, key: "U" };
    const star: ActionButton = threads.every((x) => x.flagged)
      ? { action: "unstar", label: t("unstar"), icon: <span className="starred-icon"><Star /></span>, key: "S" }
      : { action: "star", label: t("star"), icon: <Star />, key: "S" };
    if (app.hidden)
      return [
        { action: "inbox", label: role === "junk" ? t("notJunk") : t("toInbox"), icon: <Inbox />, key: "E" },
        read,
        { action: "delete", label: t("deleteForever"), icon: <Trash />, key: "#", danger: true },
      ];
    return [
      ...(role === "archive" || role === "all" || role === "sent" ? [{ action: "inbox", label: t("toInbox"), icon: <Inbox /> } satisfies ActionButton] : [{ action: "archive", label: t("archive"), icon: <Archive />, key: "E" } satisfies ActionButton]),
      star,
      read,
      { action: "junk", label: t("toJunk"), icon: <Ban />, key: "!" },
      { action: "trash", label: t("toTrash"), icon: <Trash />, key: "#" },
    ];
  };

  /** The folders these can move to: those of their account. */
  const moveEntries = (threads: Target[]): MenuEntry[] => {
    const accounts = new Set(threads.map((x) => x.accountId));
    if (accounts.size !== 1) return [];
    const folders = app.account([...accounts][0])?.folders ?? [];
    return [
      { header: t("moveTo") },
      ...folders
        .filter((f) => f.role !== "drafts" && f.role !== "sent" && f.id !== folder?.id && !(f.role === "inbox" && role === "inbox"))
        .map((f) => ({ label: folderName(f), onClick: () => app.act("move", threads, { to: f.id }) })),
    ];
  };

  const menu = (threads: Target[]): MenuEntry[] =>
    cleanEntries([
      threads.length === 1 && threads[0].threadId !== app.open && { label: t("open"), icon: <Mail />, onClick: () => app.openThread(threads[0].threadId) },
      threads.length > 1 && { header: t("selectedCount", { n: threads.length }) },
      threads.length === 1 && "separator",
      ...buttons(threads).map((b) => ({ label: b.label, icon: b.icon, shortcut: b.key, danger: b.danger, onClick: () => app.act(b.action, threads) })),
      "separator",
      new Set(threads.map((x) => x.accountId)).size === 1 && {
        label: t("moveTo"),
        icon: <FolderInput />,
        shortcut: "V",
        // Once this menu has closed.
        onClick: () => openMove(threads),
      },
    ]);

  const openMove = (threads: Target[], at?: { x: number; y: number }) => {
    const entries = moveEntries(threads);
    if (entries.length) setTimeout(() => app.openMenu(at?.x ?? innerWidth / 2 - 115, at?.y ?? 120, entries));
  };

  const swipe = (kind: Swipe, thread: Target): SwipeButton | null => {
    if (kind === "move") return { kind, label: t("move"), icon: <FolderInput />, leaves: false, run: () => openMove([thread]) };
    const b = buttons([thread]).find((x) => SWIPE_ACTIONS[kind]?.includes(x.action));
    // Deleting for good asks first.
    return b ? { kind, label: t(b.action === "inbox" ? "inbox" : `swipe_${kind}`), icon: b.icon, leaves: kind !== "read" && kind !== "star" && b.action !== "delete", run: () => app.act(b.action, [thread]) } : null;
  };

  return { buttons, menu, openMove, swipe, role };
}

/** Who a conversation is with. */
export function mainPeople(thread: Thread, isMe: (a: string) => boolean, sent: boolean) {
  const list = sent ? thread.to : thread.people.filter((p) => !isMe(p.address));
  return list.length ? list : thread.to.length ? thread.to : thread.people;
}

/** "Ada, Tom +2", without the user unless they're alone. */
export function peopleLine(thread: Thread, isMe: (a: string) => boolean, t: T, sent: boolean): string {
  const shown = mainPeople(thread, isMe, sent);
  const short = shown.length > 1;
  const names = shown.slice(0, 3).map((p) => (isMe(p.address) ? t("me") : short ? firstName(p.name || p.address) : p.name || p.address));
  return names.join(", ") + (shown.length > 3 ? ` +${shown.length - 3}` : "") || t("noRecipient");
}

export const firstName = (name: string) => (name.includes("@") ? name.split("@")[0] : name.split(/\s+/)[0].replace(/,$/, ""));
