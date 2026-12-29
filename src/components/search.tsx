// Mail in the search palette (Ctrl+K): the lists and folders, then the conversations found by the
// server as you type. The shell adds the settings pages.

import { useCallback } from "react";
import { Folder as FolderIcon, Mail, Search, type SearchLookup, type SearchResult, type SearchSource } from "@paulbayfield/ui";
import { accountName, api, type Thread } from "../lib/api";
import type { AppContextValue } from "../lib/app";
import { bareSubject } from "../lib/subject";
import { useSettings } from "../lib/settings";
import { NAV, useFolderName } from "./Sidebar";

export function useSearch({ navigate, mailbox, isMe }: AppContextValue): { source: SearchSource; lookup: SearchLookup } {
  const { t, f } = useSettings();
  const folderName = useFolderName();
  const source = useCallback<SearchSource>(
    (q, keep, raw) => {
      const out: SearchResult[] = [];
      if (q) out.push({ key: "search", section: t("conversations"), title: t("searchFor", { q: raw.trim() }), icon: <Search size={16} />, run: () => navigate({ name: "search", q: raw.trim() }) });
      for (const n of NAV) if (keep(t(n.view))) out.push({ key: `page:${n.view}`, section: t("pages"), title: t(n.view), icon: n.icon, run: () => navigate({ name: n.view }) });
      for (const a of mailbox?.accounts ?? []) {
        if (keep(`${a.label} ${a.email}`)) out.push({ key: `account:${a.id}`, section: t("accounts"), title: accountName(a), extra: a.label ? a.email : undefined, icon: <span className="account-square" style={{ background: a.color }} />, run: () => navigate({ name: "inbox", account: a.id }) });
        if (q) for (const x of a.folders) if (x.role === null && keep(x.name)) out.push({ key: `folder:${x.id}`, section: t("accounts"), title: folderName(x), extra: accountName(a), icon: <FolderIcon size={16} />, run: () => navigate({ name: "folder", id: x.id }) });
      }
      return out;
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [mailbox, t, navigate],
  );
  const lookup = useCallback<SearchLookup>(
    async (raw) => {
      const q = raw.trim();
      if (q.length < 2) return [];
      const { threads } = await api<{ threads: Thread[] }>(`/app/threads?q=${encodeURIComponent(q)}`);
      const who = (x: Thread) => x.people.findLast((p) => !isMe(p.address)) ?? x.people[0];
      return threads.slice(0, 12).map((x) => ({
        key: `thread:${x.threadId}`,
        section: t("conversations"),
        title: bareSubject(x.subject) || t("noSubject"),
        extra: `${who(x)?.name || who(x)?.address || ""} · ${f.when(x.date)}`,
        icon: <Mail size={16} />,
        run: () => navigate({ name: "search", q }, { open: x.threadId }),
      }));
    },
    [t, f, navigate, isMe],
  );
  return { source, lookup };
}
