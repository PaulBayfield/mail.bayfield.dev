// Mail's rows in the shared sidebar: the views over every account, then each account with its colour
// (as Calendar's calendars), unfolding to its folders.

import { useEffect, useState, type DragEvent, type MouseEvent, type ReactNode } from "react";
import { Archive, Ban, ChevronRight, Compose, Copy, FileText, Folder as FolderIcon, Layers, Pencil, Plus, Refresh, Send, Settings as SettingsIcon, SidebarGroup, SidebarNav, SidebarRow, SidebarScroll, Star, Trash, useShell } from "@paulbayfield/ui";
import { accountName, api, type Account, type Folder, type Role } from "../lib/api";
import { useApp } from "../lib/app";
import { endDrag, useDragged } from "../lib/drag";
import type { View } from "../lib/router";
import { useSettings } from "../lib/settings";
import { useMenus } from "./appMenus";
import { Inbox, MailOpen } from "./icons";
import { cleanEntries, type MenuEntry } from "./menus";

export const NAV: { view: View; icon: ReactNode }[] = [
  { view: "inbox", icon: <Inbox /> },
  { view: "starred", icon: <Star /> },
  { view: "sent", icon: <Send /> },
  { view: "drafts", icon: <FileText /> },
  { view: "all", icon: <Layers /> },
  { view: "junk", icon: <Ban /> },
  { view: "trash", icon: <Trash /> },
];

const ROLE_ICONS: Partial<Record<Role, ReactNode>> = { inbox: <Inbox />, sent: <Send />, drafts: <FileText />, trash: <Trash />, junk: <Ban />, archive: <Archive />, all: <Layers /> };
const ORDER: (Role | null)[] = ["inbox", "sent", "drafts", "archive", "all", null, "junk", "trash"];

export function useFolderName() {
  const { t } = useSettings();
  return (f: { name: string; role: Role | null }) => (f.role === null ? f.name : f.role === "archive" ? t("archiveFolder") : t(f.role));
}

const unreadOf = (a: Account) => a.folders.find((f) => f.role === "inbox")?.unread ?? 0;

/** "New message", at the top; on phones the drawer makes way for it. */
export function ComposeButton() {
  const { t } = useSettings();
  const { compose } = useApp();
  const { mobile, sidebarVisible, toggleSidebar } = useShell();
  return (
    <button
      className="icon-button"
      title={`${t("compose")} (C)`}
      onClick={() => {
        if (mobile && sidebarVisible) toggleSidebar();
        compose({ kind: "new" });
      }}
    >
      <Compose />
    </button>
  );
}

export function MailSidebar() {
  const { t, f, settings, update } = useSettings();
  const { openSettings, mobile, sidebarVisible, toggleSidebar } = useShell();
  const { copy } = useMenus();
  const app = useApp();
  const { mailbox, route, addAccount, openMenu } = app;
  // On phones it's a drawer: it closes, even on the page already shown.
  const navigate: typeof app.navigate = (...to) => {
    if (mobile && sidebarVisible) toggleSidebar();
    app.navigate(...to);
  };
  const folderName = useFolderName();
  const accounts = mailbox?.accounts ?? [];
  const unread = accounts.reduce((n, a) => n + unreadOf(a), 0);
  const junk = accounts.reduce((n, a) => n + (a.folders.find((f) => f.role === "junk")?.unread ?? 0), 0);
  const count = (view: View): ReactNode => {
    if (view === "inbox" && unread) return <span className="count">{unread}</span>;
    if (view === "drafts" && mailbox?.drafts) return mailbox.drafts;
    if (view === "junk" && junk) return junk;
    return undefined;
  };

  // Conversations dragged from the list: they can go to the folders of their own account, which
  // unfolds meanwhile, and to the views that every account has.
  const dragged = useDragged();
  const [over, setOver] = useState("");
  const owner = dragged && new Set(dragged.map((x) => x.accountId)).size === 1 ? dragged[0].accountId : null;
  useEffect(() => {
    if (owner) document.querySelector(`[data-account="${CSS.escape(owner)}"]`)?.scrollIntoView({ block: "nearest" });
    if (!dragged) setOver("");
  }, [dragged, owner]);
  const drop = (key: string, run: (() => void) | false | undefined) => {
    if (!dragged) return {};
    // Refused here: not taken by the account around it either.
    if (!run) return { "data-drop": "no", onDragOver: (e: DragEvent) => e.stopPropagation(), onDrop: (e: DragEvent) => e.stopPropagation() };
    return {
      "data-drop": over === key ? "over" : "yes",
      onDragOver: (e: DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "move";
        if (over !== key) setOver(key);
      },
      onDragLeave: (e: DragEvent) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver((k) => (k === key ? "" : k)),
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        endDrag();
        run();
      },
    };
  };
  const toFolder = (f: Folder, accountId: string) => {
    const here = (route.name === "folder" && route.id === f.id) || route.name === f.role;
    if (!dragged || owner !== accountId || here || f.role === "sent" || f.role === "drafts") return false;
    // From anywhere but the trash and spam, these take the whole conversation.
    return () => (!app.hidden && (f.role === "trash" || f.role === "junk") ? app.act(f.role, dragged) : app.act("move", dragged, { to: f.id }));
  };
  const toView = (view: View) => {
    if (!dragged || (route.name === view && !("account" in route && route.account))) return false;
    if (view === "inbox") return route.name !== "inbox" && (() => app.act("inbox", dragged));
    if (view === "starred") return !app.hidden && (() => app.act("star", dragged));
    if (view === "trash") return () => app.act("trash", dragged);
    if (view === "junk") return !app.hidden && (() => app.act("junk", dragged));
    return false;
  };

  const openAt = (e: MouseEvent, entries: MenuEntry[]) => {
    if (e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation();
    openMenu(e.clientX, e.clientY, entries);
  };
  const folderRow = (f: Folder, accountId: string) => (
    <div key={f.id} className="folder-row" {...drop(f.id, toFolder(f, accountId))} onContextMenu={(e) => openAt(e, [{ header: folderName(f) }, { label: t("open"), icon: <FolderIcon />, onClick: () => navigate({ name: "folder", id: f.id }) }, { label: t("markAllRead"), icon: <MailOpen />, disabled: !f.unread, onClick: () => app.readFolder(f.id) }])}>
      <SidebarRow
        icon={ROLE_ICONS[f.role!] ?? <FolderIcon />}
        label={folderName(f)}
        meta={f.unread && f.role !== "all" ? f.unread : undefined}
        active={route.name === "folder" && route.id === f.id}
        onClick={() => navigate({ name: "folder", id: f.id })}
      />
    </div>
  );

  const navMenu = (view: View, icon: ReactNode): MenuEntry[] => {
    const folders = accounts.flatMap((a) => a.folders).filter((f) => f.role === view && f.unread);
    return cleanEntries([
      { label: t("open"), icon, onClick: () => navigate({ name: view }) },
      (view === "inbox" || view === "junk") && { label: t("markAllRead"), icon: <MailOpen />, disabled: !folders.length, onClick: () => folders.forEach((f) => app.readFolder(f.id)) },
      "separator",
      { label: t("compose"), icon: <Pencil />, shortcut: "C", onClick: () => app.compose({ kind: "new" }) },
    ]);
  };

  return (
    <>
      <SidebarNav>
        {NAV.map((n) => (
          <div key={n.view} className="nav-row" {...drop(n.view, toView(n.view))} onContextMenu={(e) => openAt(e, navMenu(n.view, n.icon))}>
          <SidebarRow
            icon={n.icon}
            label={n.view === "inbox" && accounts.length > 1 ? t("allInboxes") : t(n.view)}
            meta={count(n.view)}
            active={route.name === n.view && !("account" in route && route.account)}
            onClick={() => navigate({ name: n.view })}
          />
          </div>
        ))}
      </SidebarNav>
      <SidebarScroll>
        <SidebarGroup title={t("accounts")}>
          {accounts.map((a) => {
            const kept = settings.openAccounts.includes(a.id);
            const unfolded = kept || owner === a.id;
            const inbox = a.folders.find((f) => f.role === "inbox");
            const toggle = () => update((s) => ({ openAccounts: kept ? s.openAccounts.filter((id) => id !== a.id) : [...s.openAccounts, a.id] }));
            return (
              <div
                key={a.id}
                className="account-group"
                data-account={a.id}
                {...drop(`account ${a.id}`, inbox && toFolder(inbox, a.id))}
                onContextMenu={(e) => {
                  openAt(e, cleanEntries([
                    { header: a.email },
                    { label: t("compose"), icon: <Pencil />, onClick: () => app.compose({ kind: "new", accountId: a.id }) },
                    { label: t("refresh"), icon: <Refresh />, onClick: () => void api("/app/sync", { method: "POST" }).catch(() => {}) },
                    inbox && { label: t("markAllRead"), icon: <MailOpen />, disabled: !inbox.unread, onClick: () => app.readFolder(inbox.id) },
                    "separator",
                    { label: t(unfolded ? "hideFolders" : "showFolders"), icon: <FolderIcon />, onClick: toggle },
                    { label: t("copyAddress"), icon: <Copy />, onClick: () => copy(a.email) },
                    { label: t("accountSettings"), icon: <SettingsIcon />, onClick: () => openSettings("accounts") },
                  ]));
                }}
              >
                <SidebarRow
                  icon={<span className="account-square" style={{ background: a.color }} />}
                  label={accountName(a)}
                  title={[a.email, a.status === "auth" || a.status === "error" ? a.error : a.syncedAt && t("status_ok", { when: f.relative(a.syncedAt) })].filter(Boolean).join("\n")}
                  meta={a.status === "auth" || a.status === "error" ? <span className="account-warning">!</span> : unreadOf(a) || undefined}
                  active={route.name === "inbox" && route.account === a.id}
                  onClick={() => navigate({ name: "inbox", account: a.id })}
                />
                <button className={`account-toggle${unfolded ? " open" : ""}`} aria-expanded={unfolded} aria-label={`${accountName(a)}: ${t("files")}`} onClick={toggle}>
                  <ChevronRight size={14} />
                </button>
                {unfolded && [...a.folders].sort((x, y) => ORDER.indexOf(x.role) - ORDER.indexOf(y.role)).filter((f) => f.role !== "inbox").map((f) => folderRow(f, a.id))}
              </div>
            );
          })}
          <SidebarRow icon={<Plus />} label={<span className="muted">{t("addAccount")}</span>} onClick={() => addAccount()} />
        </SidebarGroup>
      </SidebarScroll>
    </>
  );
}
