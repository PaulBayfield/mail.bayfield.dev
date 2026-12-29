// Mail's rows in the shared sidebar: the views over every account, then each account with its colour
// (as Calendar's calendars), unfolding to its folders.

import type { MouseEvent, ReactNode } from "react";
import { Archive, Ban, ChevronRight, Copy, FileText, Folder as FolderIcon, Layers, Pencil, Plus, Refresh, Send, Settings as SettingsIcon, SidebarGroup, SidebarNav, SidebarRow, SidebarScroll, Star, Trash, useShell } from "@paulbayfield/ui";
import { accountName, api, type Account, type Folder, type Role } from "../lib/api";
import { useApp } from "../lib/app";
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

export function MailSidebar() {
  const { t, f, settings, update } = useSettings();
  const { openSettings } = useShell();
  const { copy } = useMenus();
  const app = useApp();
  const { mailbox, route, navigate, addAccount, openMenu } = app;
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

  const openAt = (e: MouseEvent, entries: MenuEntry[]) => {
    if (e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation();
    openMenu(e.clientX, e.clientY, entries);
  };
  const folderRow = (f: Folder) => (
    <div key={f.id} className="folder-row" onContextMenu={(e) => openAt(e, [{ header: folderName(f) }, { label: t("open"), icon: <FolderIcon />, onClick: () => navigate({ name: "folder", id: f.id }) }, { label: t("markAllRead"), icon: <MailOpen />, disabled: !f.unread, onClick: () => app.readFolder(f.id) }])}>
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
          <div key={n.view} className="nav-row" onContextMenu={(e) => openAt(e, navMenu(n.view, n.icon))}>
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
            const unfolded = settings.openAccounts.includes(a.id);
            const toggle = () => update((s) => ({ openAccounts: unfolded ? s.openAccounts.filter((id) => id !== a.id) : [...s.openAccounts, a.id] }));
            return (
              <div
                key={a.id}
                className="account-group"
                onContextMenu={(e) => {
                  const inbox = a.folders.find((f) => f.role === "inbox");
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
                {unfolded && [...a.folders].sort((x, y) => ORDER.indexOf(x.role) - ORDER.indexOf(y.role)).filter((f) => f.role !== "inbox").map(folderRow)}
              </div>
            );
          })}
          <SidebarRow icon={<Plus />} label={<span className="muted">{t("addAccount")}</span>} onClick={() => addAccount()} />
        </SidebarGroup>
      </SidebarScroll>
    </>
  );
}
