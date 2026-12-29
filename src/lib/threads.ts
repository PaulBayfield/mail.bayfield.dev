// The conversation list on screen: its pages, kept up to date, and changed at once by the user's
// actions (the server confirms them right after).

import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Thread } from "./api";
import { addFilters, type Filters } from "./filters";
import type { Route } from "./router";

/** Fired when the server says something changed (see live.ts). */
export const REFRESH_EVENT = "mail:refresh";

export function listPath(route: Route, filters: Filters, server: boolean): string | null {
  const q = new URLSearchParams();
  if (route.name === "drafts") return null;
  if (route.name === "folder") q.set("folder", route.id);
  else if (route.name === "search") {
    if (!route.q.trim()) return null;
    q.set("q", route.q);
    if (server) q.set("server", "1");
  } else {
    q.set("view", route.name);
    if (route.account) q.set("account", route.account);
  }
  addFilters(q, filters);
  return `/app/threads?${q}`;
}

interface Page {
  threads: Thread[];
  next: string | null;
}
/** Lists already seen, shown at once when going back to them. */
const cache = new Map<string, Page>();

export function useThreads(path: string | null, keep: string | null) {
  const [state, setState] = useState<{ path: string | null; page: Page | undefined }>({ path, page: path ? cache.get(path) : undefined });
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const live = useRef({ path, keep, page: undefined as Page | undefined });
  const page = state.path === path ? state.page : path ? cache.get(path) : undefined;
  live.current = { path, keep, page };

  const show = useCallback((p: string, next: Page) => {
    cache.set(p, next);
    if (live.current.path === p) setState({ path: p, page: next });
  }, []);

  const refresh = useCallback(async () => {
    const p = live.current.path;
    if (!p) return;
    const mine = ++seq.current;
    const wanted = Math.max(live.current.page?.threads.length ?? 0, 1);
    try {
      let next = await api<Page>(p);
      // As many as are on screen, or the list would jump back up.
      while (next.next && next.threads.length < wanted) {
        const following = await api<Page>(`${p}&cursor=${next.next}`);
        next = { threads: [...next.threads, ...following.threads], next: following.next };
      }
      if (mine !== seq.current) return;
      // "Unread" or "starred" only: the conversation being read stays until another one is opened.
      const { keep, page } = live.current;
      const open = /unread=1|starred=1/.test(p) && keep && !next.threads.some((t) => t.threadId === keep) ? page?.threads.find((t) => t.threadId === keep) : undefined;
      if (open) next = { ...next, threads: [...next.threads, open].sort((a, b) => b.date.localeCompare(a.date)) };
      show(p, next);
      setError(null);
    } catch (e) {
      if (mine === seq.current) setError((e as Error).message);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [show]);

  useEffect(() => {
    if (!path) return;
    setError(null);
    setLoading(true);
    void refresh();
    const onRefresh = () => void refresh();
    window.addEventListener(REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(REFRESH_EVENT, onRefresh);
  }, [path, refresh]);

  const loadMore = useCallback(async () => {
    const { path: p, page } = live.current;
    if (!p || !page?.next) return;
    setMore(true);
    try {
      const following = await api<Page>(`${p}&cursor=${page.next}`);
      const now = live.current.page ?? page;
      const seen = new Set(now.threads.map((t) => t.threadId));
      show(p, { threads: [...now.threads, ...following.threads.filter((t) => !seen.has(t.threadId))], next: following.next });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setMore(false);
    }
  }, [show]);

  /** Changes the list right away; a refresh already on its way would undo it, so it's dropped. */
  const patch = useCallback(
    (fn: (threads: Thread[]) => Thread[]) => {
      const { path: p, page } = live.current;
      if (!p || !page) return;
      seq.current++;
      show(p, { ...page, threads: fn(page.threads) });
    },
    [show],
  );

  return { threads: page?.threads, more: !!page?.next, loadingMore: more, loadMore, loading, error, refresh, patch };
}
export type ThreadList = ReturnType<typeof useThreads>;
