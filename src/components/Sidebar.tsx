// Mail's rows in the shared sidebar: the views over every account, then each account with its colour
// (as Calendar's calendars), unfolding to its folders.

import type { ReactNode } from "react";
import { Archive, Ban, ChevronRight, FileText, Folder as FolderIcon, Layers, Plus, Send, SidebarGroup, SidebarNav, SidebarRow, SidebarScroll, Star, Trash } from "@paulbayfield/ui";
import { accountName, type Account, type Folder, type Role } from "../lib/api";
import { useApp } from "../lib/app";
import type { View } from "../lib/router";
import { useSettings } from "../lib/settings";
import { Inbox, MailOpen } from "./icons";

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
  const { t, settings, update } = useSettings();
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

  const folderRow = (f: Folder) => (
    <div key={f.id} className="folder-row">
      <SidebarRow
        icon={ROLE_ICONS[f.role!] ?? <FolderIcon />}
        label={folderName(f)}
        meta={f.unread && f.role !== "all" ? f.unread : undefined}
        active={route.name === "folder" && route.id === f.id}
        onClick={() => navigate({ name: "folder", id: f.id })}
      />
    </div>
  );

  return (
    <>
      <SidebarNav>
        {NAV.map((n) => (
          <SidebarRow
            key={n.view}
            icon={n.icon}
            label={n.view === "inbox" && accounts.length > 1 ? t("allInboxes") : t(n.view)}
            meta={count(n.view)}
            active={route.name === n.view && !("account" in route && route.account)}
            onClick={() => navigate({ name: n.view })}
          />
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
                  e.preventDefault();
                  openMenu(e.clientX, e.clientY, [
                    { header: a.email },
                    { label: t("compose"), icon: <MailOpen size={14} />, onClick: () => app.compose({ kind: "new", accountId: a.id }) },
                  ]);
                }}
              >
                <SidebarRow
                  icon={<span className="account-square" style={{ background: a.color }} />}
                  label={accountName(a)}
                  title={a.label ? a.email : undefined}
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
