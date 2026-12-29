import { useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect } from "react";
import { AppShell, Compose, ConfirmDialog, Eye, EyeOff, SignIn, Spinner, ToastProvider, Refresh as RefreshIcon, invalidate, prefetch, useApi, useAuth, useFetching, useToast, type AppShortcut } from "@paulbayfield/ui";
import { accountName, api, type Action, type Conversation, type Draft, type DraftRow, type Mailbox, type Me, type ServerInfo, type Thread, type Undo } from "./lib/api";
import { AppContext, type AppContextValue, type ComposeRequest } from "./lib/app";
import { answer, blankBody, type Content } from "./lib/compose";
import { invoke, isTauri } from "./lib/desktop";
import { escapeHtml } from "./lib/mailHtml";
import { notify, refreshAll, useLive } from "./lib/live";
import { VIEWS, useRouter } from "./lib/router";
import { SettingsProvider, useSettings } from "./lib/settings";
import { listPath, useThreads } from "./lib/threads";
import { DesktopGate, Splash, WindowControls } from "./components/desktop";
import { AddAccountDialog, Welcome } from "./components/AddAccount";
import { Composer, type ComposerStart } from "./components/Composer";
import { watchUpdates } from "./lib/updater";
import { UpdateBanner } from "./components/UpdateBanner";
import { NO_FILTERS, type Filters } from "./lib/filters";
import { ContextMenu, Tooltips, type MenuEntry, type MenuState } from "./components/menus";
import { useSearch } from "./components/search";
import { MailSidebar, useFolderName } from "./components/Sidebar";
import { useSettingsPages } from "./components/settings/pages";
import { DraftList, ThreadList } from "./components/ThreadList";
import { ThreadPanel } from "./components/ThreadPanel";
import { ThreadView } from "./components/ThreadView";
import { useAct } from "./components/actions";
import { AppMenus } from "./components/appMenus";

export default function App() {
  return (
    <SettingsProvider>
      <ToastProvider>
        <DesktopGate>{(signedOut) => <SignedIn onSignedOut={signedOut} />}</DesktopGate>
        <Tooltips />
      </ToastProvider>
    </SettingsProvider>
  );
}

function SignedIn({ onSignedOut }: { onSignedOut: () => void }) {
  const { t } = useSettings();
  const { me, setMe, reload, signOut, signinError } = useAuth<Me>();
  // The desktop app goes back to choosing a server.
  useEffect(() => {
    if (me === null && isTauri) onSignedOut();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me]);
  if (me === undefined || (me === null && isTauri)) return <Splash />;
  if (me === null) return <SignIn appName={t("appName")} tagline={t("signInTagline")} logo="/favicon.svg" error={signinError} onSignedIn={reload} />;
  return <Shell me={me} setMe={setMe} signOut={signOut} />;
}

type Target = Pick<Thread, "threadId" | "accountId">;

function Shell({ me, setMe, signOut }: { me: Me; setMe: (me: Me) => void; signOut: () => void }) {
  const { t, f, settings } = useSettings();
  const toast = useToast();
  const { route, open, navigate, openThread } = useRouter();
  const server = useApi<ServerInfo>("/app/server").data;
  const mailboxReq = useApi<Mailbox>("/app/mailbox", true);
  const mailbox = mailboxReq.data;
  const [filters, setFilters] = useState(NO_FILTERS);
  const [serverSearch, setServerSearch] = useState(false);
  const list = useThreads(listPath(route, filters, serverSearch), open);
  const folder = route.name === "folder" ? mailbox?.accounts.flatMap((a) => a.folders).find((x) => x.id === route.id) : undefined;
  const hidden = route.name === "junk" || route.name === "trash" || folder?.role === "junk" || folder?.role === "trash";
  const threadPath = (id: string) => `/app/threads/${id}${hidden ? "?hidden=1" : ""}`;
  const threadReq = useApi<Conversation>(open ? threadPath(open) : null, true);
  const conversation = open && threadReq.for === threadPath(open) ? threadReq.data : undefined;
  const draftsReq = useApi<DraftRow[]>(route.name === "drafts" ? "/app/drafts" : null, true);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [composer, setComposer] = useState<{ key: number; start: ComposerStart } | null>(null);
  const [adding, setAdding] = useState<{ email?: string } | null>(null);
  const [discarding, setDiscarding] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Target[] | null>(null);
  const [outbox, setOutbox] = useState<string | null>(null);
  const undoLast = useRef<(() => void) | null>(null);

  const openMenu = useCallback((x: number, y: number, entries: MenuEntry[]) => setMenu(entries.length ? { x, y, entries } : null), []);
  const closeMenu = useCallback(() => setMenu(null), []);
  const account = useCallback((id: string) => mailbox?.accounts.find((a) => a.id === id), [mailbox]);
  const own = useMemo(() => new Set(mailbox?.accounts.map((a) => a.email.toLowerCase())), [mailbox]);
  const isMe = useCallback((address: string) => own.has(address.toLowerCase()), [own]);
  const { reload: reloadMailbox } = mailboxReq;

  const place = JSON.stringify(route);
  useEffect(() => {
    setSelected(new Set());
    setServerSearch(false);
  }, [place]);

  // --- Acting on conversations: on screen at once, then on the server ---

  /** Says what was done, with a way back. */
  const done = (message: string, undo: Undo) => {
    if (!undo.length) return toast(message);
    const back = async () => {
      undoLast.current = null;
      try {
        await api("/app/threads/undo", { body: { undo } });
        toast(t("undone"));
      } catch (e) {
        toast((e as Error).message, "error");
      }
      refreshAll();
    };
    undoLast.current = () => void back();
    toast(message, "info", { label: t("undo"), run: () => void back() });
  };
  const readFolder = async (id: string) => {
    try {
      const { count, undo } = await api<{ count: number; undo: Undo }>(`/app/folders/${id}/read`, { method: "POST" });
      refreshAll();
      done(count ? t("done_read", { n: count }) : t("nothingUnread"), undo);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };
  const discardDraft = async (id: string) => {
    try {
      await api(`/app/drafts/${id}`, { method: "DELETE" });
      toast(t("discarded"));
      setDiscarding(null);
    } catch (e) {
      toast((e as Error).message, "error");
    }
    refreshAll();
  };

  const run = async (action: Action, targets: Target[], options: { to?: string; quiet?: boolean } = {}) => {
    const ids = new Set(targets.map((x) => x.threadId));
    const threads = list.threads ?? [];
    const inInbox = route.name === "inbox" || route.name === "folder";
    const leaves = action === "trash" || action === "junk" || action === "delete" || (hidden && (action === "inbox" || action === "move")) || (inInbox && (action === "archive" || action === "move" || action === "inbox"));
    if (leaves) {
      if (open && ids.has(open)) {
        const at = threads.findIndex((x) => x.threadId === open);
        const next = settings.advance && innerWidth > 760 ? (threads.slice(at + 1).find((x) => !ids.has(x.threadId)) ?? threads.slice(0, Math.max(at, 0)).findLast((x) => !ids.has(x.threadId))) : undefined;
        openThread(next?.threadId ?? null);
      }
      list.patch((all) => all.filter((x) => !ids.has(x.threadId)));
    } else if (action === "read" || action === "unread" || action === "star" || action === "unstar") {
      const change = action === "read" || action === "unread" ? { unread: action === "unread" } : { flagged: action === "star" };
      list.patch((all) => all.map((x) => (ids.has(x.threadId) ? { ...x, ...change } : x)));
    }
    if (!options.quiet) setSelected(new Set());
    try {
      // Moving what was sent: from Sent, not the answers it got.
      const sent = action === "move" && route.name === "sent" ? account(targets[0].accountId)?.folders.find((f) => f.role === "sent")?.id : undefined;
      const from = route.name === "folder" ? route.id : sent;
      const { undo } = await api<{ undo: Undo }>("/app/threads/actions", { body: { action, threads: [...ids], from, to: options.to } });
      reloadMailbox();
      if (open && ids.has(open) && !leaves) threadReq.reload();
      if (options.quiet) return;
      done(t(`done_${action}`, { n: ids.size }), undo);
    } catch (e) {
      toast((e as Error).message, "error");
      refreshAll();
    }
  };
  const act: AppContextValue["act"] = (action, targets, options) => {
    if (!targets.length) return;
    if (action === "delete") return setDeleting(targets.map(({ threadId, accountId }) => ({ threadId, accountId })));
    void run(action, targets, options);
  };

  // Opening a conversation marks it as read, once.
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!open) opened.current = null;
    if (!conversation || opened.current === conversation.id) return;
    opened.current = conversation.id;
    if (conversation.messages.some((m) => !m.seen)) void run("read", [{ threadId: conversation.id, accountId: conversation.accountId }], { quiet: true });
    // The next one is ready before it's asked for.
    const threads = list.threads ?? [];
    const next = threads[threads.findIndex((x) => x.threadId === conversation.id) + 1];
    if (next) prefetch(threadPath(next.threadId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation, open]);

  // --- Writing ---

  const showComposer = (start: ComposerStart) => setComposer({ key: Date.now(), start });
  const openDraft = async (id: string) => {
    try {
      const d = await api<Draft>(`/app/drafts/${id}`);
      const { to = [], cc = [], bcc = [] } = d.recipients;
      showComposer({ draft: d, content: { ...d, to, cc, bcc } });
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };
  const compose = (request: ComposeRequest) => {
    const accounts = mailbox?.accounts ?? [];
    if (!accounts.length) return setAdding({});
    if (request.kind === "draft") return void openDraft(request.id);
    if (request.kind !== "new") return showComposer({ content: answer(request.kind, request.message, account(request.message.accountId), isMe, t, f) });
    const here = route.name === "folder" ? accounts.find((a) => a.folders.some((x) => x.id === route.id)) : "account" in route && route.account ? account(route.account) : undefined;
    const from = (request.accountId && account(request.accountId)) || here || accounts[0];
    const text = request.body ? `<div>${escapeHtml(request.body).replace(/\r?\n/g, "<br>")}</div>` : "";
    const content: Content = { accountId: from.id, to: request.to ?? [], cc: [], bcc: [], subject: request.subject ?? "", bodyHtml: text + blankBody(from), quoteHtml: "", mode: "new", sourceId: null };
    showComposer({ content });
  };

  const undoSend = async (id: string) => {
    undoLast.current = null;
    setOutbox(null);
    try {
      await api(`/app/drafts/${id}/cancel`, { method: "POST" });
      await openDraft(id);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };

  useEffect(watchUpdates, []);

  // The stylesheet reads it ("Privacy mode" in mail.css).
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute("data-privacy", settings.privacy);
  }, [settings.privacy]);

  // --- What the server says ---

  useLive((e) => {
    if (e.type === "sent") {
      setOutbox((id) => (id === e.draftId ? null : id));
      undoLast.current = null;
      toast(t("sentToast"));
      refreshAll();
    } else if (e.type === "sendFailed") {
      setOutbox((id) => (id === e.draftId ? null : id));
      toast(t("sendFailed", { error: e.error }), "error", { label: t("open"), run: () => void openDraft(e.draftId) });
      refreshAll();
    } else if (e.type === "actionFailed") toast(e.error, "error");
    else if (e.type === "mail" && settings.notifications && !(document.hasFocus() && document.visibilityState === "visible")) {
      // Shown over other apps, where nothing can blur it.
      const open = () => navigate({ name: "inbox" }, { open: e.threadId });
      if (settings.privacy) void notify(t("appName"), t("newMail", { n: e.count }), open);
      else void notify(e.count > 1 ? t("newMail", { n: e.count }) : e.from, e.count > 1 ? `${e.from}: ${e.subject}` : e.subject || t("noSubject"), open);
    }
  });

  // Back from Google's or Microsoft's sign-in page.
  useEffect(() => {
    const url = new URL(location.href);
    const connected = url.searchParams.get("connected");
    const failed = url.searchParams.get("connect_error");
    if (!connected && !failed) return;
    url.searchParams.delete("connected");
    url.searchParams.delete("connect_error");
    history.replaceState(history.state, "", url);
    toast(connected ? t("connected", { email: connected }) : failed!, connected ? "info" : "error");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const value: AppContextValue = {
    me,
    setMe,
    server,
    mailbox,
    account,
    isMe,
    reloadMailbox,
    route,
    navigate,
    open,
    openThread,
    list,
    hidden,
    selected,
    setSelected,
    act,
    readFolder: (id) => void readFolder(id),
    discardDraft: setDiscarding,
    compose,
    addAccount: (email) => setAdding({ email }),
    openMenu,
  };

  const unread = mailbox?.accounts.reduce((n, a) => n + (a.folders.find((x) => x.role === "inbox")?.unread ?? 0), 0) ?? 0;
  useEffect(() => {
    document.title = unread ? `(${unread}) ${t("appName")}` : t("appName");
    if (isTauri) void invoke("set_tray_tooltip", { text: unread ? `${t("appName")} · ${t("unreadCount", { n: unread })}` : t("appName") });
  }, [unread, t]);

  // The desktop app's tray, in step with the settings.
  useEffect(() => {
    if (isTauri) void invoke("set_close_to_tray", { enabled: settings.closeToTray });
  }, [settings.closeToTray]);
  useEffect(() => {
    if (isTauri) void invoke("set_tray_labels", { open: t("trayOpen"), compose: t("trayCompose"), quit: t("trayQuit") });
  }, [t]);
  const composeNew = useRef(() => {});
  composeNew.current = () => compose({ kind: "new" });
  useEffect(() => {
    if (!isTauri) return;
    const off = import("@tauri-apps/api/event").then(({ listen }) => listen("tray-compose", () => composeNew.current()));
    return () => void off.then((f) => f());
  }, []);

  return (
    <AppContext.Provider value={value}>
      <Frame
        app={value}
        signOut={signOut}
        conversation={conversation}
        conversationLoading={threadReq.loading}
        conversationError={threadReq.error}
        drafts={draftsReq.data}
        draftsLoading={draftsReq.loading}
        filters={filters}
        setFilters={setFilters}
        serverSearch={serverSearch}
        setServerSearch={setServerSearch}
        undo={() => undoLast.current?.()}
        menuOpen={!!menu}
      />
      {menu && <ContextMenu menu={menu} onClose={closeMenu} />}
      {composer && (
        <Composer
          key={composer.key}
          start={composer.start}
          onClose={() => setComposer(null)}
          onSent={(id, seconds) => {
            setComposer(null);
            reloadMailbox();
            invalidate("/app/drafts");
            setOutbox(id);
            undoLast.current = seconds ? () => void undoSend(id) : null;
          }}
        />
      )}
      {outbox && (
        <div className="toast sending" role="status">
          <Spinner />
          <span>{t("sending")}</span>
          {settings.undoSend > 0 && (
            <button className="toast-action" onClick={() => void undoSend(outbox)}>
              {t("undo")}
            </button>
          )}
        </div>
      )}
      {adding && <AddAccountDialog email={adding.email} onClose={() => setAdding(null)} />}
      {discarding && <ConfirmDialog title={t("discard")} text={t("discardText")} action={t("discard")} onClose={() => setDiscarding(null)} onConfirm={() => discardDraft(discarding)} />}
      {deleting && (
        <ConfirmDialog
          title={t("deleteForever")}
          text={t("deleteForeverText", { n: deleting.length })}
          action={t("deleteForever")}
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            setDeleting(null);
            await run("delete", deleting);
          }}
        />
      )}
    </AppContext.Provider>
  );
}

function Frame({
  app,
  signOut,
  conversation,
  conversationLoading,
  conversationError,
  drafts,
  draftsLoading,
  filters,
  setFilters,
  serverSearch,
  setServerSearch,
  undo,
  menuOpen,
}: {
  app: AppContextValue;
  signOut: () => void;
  conversation: Conversation | undefined;
  conversationLoading: boolean;
  conversationError: string | null;
  drafts: DraftRow[] | undefined;
  draftsLoading: boolean;
  filters: Filters;
  setFilters: (f: Filters) => void;
  serverSearch: boolean;
  setServerSearch: (on: boolean) => void;
  undo: () => void;
  menuOpen: boolean;
}) {
  const { t, settings, update } = useSettings();
  const { route, open, openThread, list, selected, setSelected, mailbox, act, compose, navigate, server, me } = app;
  const { buttons, openMove } = useAct();
  const folderName = useFolderName();
  const search = useSearch(app);
  const fetching = useFetching();
  const threads = list.threads ?? [];

  /** The selection, else the open conversation. */
  const targets = (): Thread[] | (Target & Pick<Thread, "unread" | "flagged">)[] => {
    if (selected.size) return threads.filter((x) => selected.has(x.threadId));
    const row = threads.find((x) => x.threadId === open);
    if (row) return [row];
    return conversation ? [{ threadId: conversation.id, accountId: conversation.accountId, unread: conversation.messages.some((m) => !m.seen), flagged: conversation.messages.some((m) => m.flagged) }] : [];
  };
  const doAction = (...wanted: Action[]) => {
    const on = targets();
    const b = on.length ? buttons(on).find((x) => wanted.includes(x.action)) : undefined;
    if (b) act(b.action, on);
  };
  const step = (by: number) => {
    const at = threads.findIndex((x) => x.threadId === open);
    const next = threads[at < 0 ? 0 : at + by];
    if (next) openThread(next.threadId);
  };
  const answerLast = (kind: "reply" | "replyAll" | "forward") => conversation && compose({ kind, message: conversation.messages.at(-1)! });
  const sync = () => {
    void api("/app/sync", { method: "POST" }).catch(() => {});
    refreshAll();
  };

  const shortcuts: AppShortcut[] = [
    { keys: ["1", "–", "5"], label: t("scPages"), key: ["1", "2", "3", "4", "5"], run: (k) => navigate({ name: VIEWS[Number(k) - 1] }) },
    { keys: ["J", "K"], label: t("scNext"), key: ["j", "arrowdown"], run: () => step(1) },
    { keys: ["C"], label: t("compose"), key: "c", run: () => compose({ kind: "new" }) },
    { keys: ["R"], label: t("reply"), key: "r", run: () => answerLast("reply"), enabled: !!conversation },
    { keys: ["A"], label: t("replyAll"), key: "a", run: () => answerLast("replyAll"), enabled: !!conversation },
    { keys: ["F"], label: t("forward"), key: "f", run: () => answerLast("forward"), enabled: !!conversation },
    { keys: ["Ctrl", "Enter"], label: t("scSend") },
    { keys: ["E"], label: t("scArchive"), key: "e", run: () => doAction("archive", "inbox") },
    { keys: ["#"], label: t("toTrash"), key: ["#", "delete"], run: () => doAction("trash", "delete") },
    { keys: ["!"], label: t("toJunk"), key: "!", run: () => doAction("junk") },
    { keys: ["V"], label: t("move"), key: "v", run: () => openMove(targets()) },
    { keys: ["S"], label: t("scStar"), key: "s", run: () => doAction("star", "unstar") },
    { keys: ["U"], label: t("scRead"), key: "u", run: () => doAction("read", "unread") },
    {
      keys: ["X"],
      label: t("scSelect"),
      key: "x",
      run: () => {
        if (!open) return;
        const next = new Set(selected);
        if (!next.delete(open)) next.add(open);
        setSelected(next);
      },
    },
    { keys: ["Z"], label: t("scUndo"), key: "z", run: undo },
    { keys: ["G"], label: t("scRefresh"), key: "g", run: sync },
    { keys: ["H"], label: t("privacy"), key: "h", run: () => update({ privacy: !settings.privacy }) },
  ];
  // Not listed twice: the other half of J / K.
  const handled: AppShortcut[] = [...shortcuts, { keys: [], label: "", key: ["k", "arrowup"], run: () => step(-1) }];

  const settingsPages = useSettingsPages(app, shortcuts);
  const accounts = mailbox?.accounts ?? [];
  const folder = route.name === "folder" ? accounts.flatMap((a) => a.folders.map((x) => ({ a, x }))).find(({ x }) => x.id === route.id) : undefined;
  const here = "account" in route && route.account ? app.account(route.account) : undefined;
  const unread =
    route.name === "inbox"
      ? (here ? [here] : accounts).reduce((n, a) => n + (a.folders.find((x) => x.role === "inbox")?.unread ?? 0), 0)
      : (folder?.x.unread ?? 0);
  const title = folder ? `${accountName(folder.a)} · ${folderName(folder.x)}` : route.name === "search" ? t("results", { q: route.q }) : here ? `${accountName(here)} · ${t("inbox")}` : route.name === "folder" ? "" : t(route.name === "inbox" && accounts.length > 1 ? "allInboxes" : route.name);
  const broken = accounts.find((a) => a.status === "auth");
  const none = mailbox && !accounts.length;

  return (
    <AppShell
      user={me}
      signOut={signOut}
      version={server?.version && server.version !== "dev" ? server.version : __APP_VERSION__}
      title={
        <>
          <span className={`title-text${folder || here || route.name === "search" ? " private" : ""}`}>{title}</span>
          {unread > 0 && <span className="title-count">{t("unreadCount", { n: unread })}</span>}
        </>
      }
      loading={list.loading && !list.threads}
      actions={
        <>
          <button className={`icon-button${settings.privacy ? " active" : ""}`} title={`${t(settings.privacy ? "privacyOff" : "privacyOn")} (H)`} aria-pressed={settings.privacy} onClick={() => update({ privacy: !settings.privacy })}>
            {settings.privacy ? <EyeOff /> : <Eye />}
          </button>
          <button className="icon-button" title={`${t("refresh")} (G)`} onClick={sync}>
            <span className={`refresh${fetching ? " spinning" : ""}`}><RefreshIcon /></span>
          </button>
        </>
      }
      sidebar={<MailSidebar />}
      sidebarTop={
        <button className="icon-button" title={`${t("compose")} (C)`} onClick={() => compose({ kind: "new" })}>
          <Compose />
        </button>
      }
      panel={<ThreadPanel conversation={conversation} />}
      onEscape={() => {
        if (menuOpen) return true;
        if (selected.size) return setSelected(new Set()), true;
        if (open) return openThread(null), true;
        return false;
      }}
      search={search.source}
      searchLookup={search.lookup}
      searchPlaceholder={t("searchPlaceholder")}
      settings={settingsPages}
      shortcuts={handled}
      contentClassName="mail"
      windowControls={isTauri ? <WindowControls /> : undefined}
      className={open ? "reading" : undefined}
      location={useMemo(() => ({ at: "mail" }), [JSON.stringify(route)])}
      subbar={
        <>
          <UpdateBanner />
          {broken && <AccountProblem app={app} email={broken.email} />}
        </>
      }
      fab={
        !open && !none ? (
          <button className="fab" aria-label={t("compose")} onClick={() => compose({ kind: "new" })}>
            <Compose size={20} />
          </button>
        ) : undefined
      }
    >
      <AppMenus refresh={sync} />
      {none ? (
        <Welcome />
      ) : (
        <div className={`columns pane-${settings.pane} lines-${settings.lines} spacing-${settings.spacing}${settings.snippets ? "" : " no-snippets"}${settings.avatars ? "" : " no-avatars"}`} style={{ "--list-w": `${settings.listWidth}px`, "--list-h": `${settings.listHeight}px` } as React.CSSProperties}>
          {route.name === "drafts" ? <DraftList drafts={drafts} loading={draftsLoading} /> : <ThreadList filters={filters} setFilters={setFilters} serverSearch={serverSearch} setServerSearch={setServerSearch} />}
          {settings.pane === "bottom" ? (
            <ListResize key="h" vertical size={settings.listHeight} onChange={(listHeight) => update({ listHeight })} />
          ) : (
            <ListResize key="w" size={settings.listWidth} onChange={(listWidth) => update({ listWidth })} />
          )}
          <ThreadView conversation={conversation} loading={!!open && conversationLoading} error={open ? conversationError : null} />
        </div>
      )}
    </AppShell>
  );
}
function AccountProblem({ app, email }: { app: AppContextValue; email: string }) {
  const { t } = useSettings();
  return (
    <div className="banner">
      <span>{t("accountProblem", { email })}</span>
      <button className="text-button" onClick={() => app.addAccount(email)}>
        {t("reconnect")}
      </button>
    </div>
  );
}

/** Drag the line between the list and the reading pane; double-click to reset. */
function ListResize({ size, vertical = false, onChange }: { size: number; vertical?: boolean; onChange: (size: number) => void }) {
  const variable = vertical ? "--list-h" : "--list-w";
  return (
    <div
      className="list-resize"
      role="separator"
      aria-orientation={vertical ? "horizontal" : "vertical"}
      onDoubleClick={() => onChange(vertical ? 320 : 460)}
      onPointerDown={(e) => {
        const el = e.currentTarget;
        const at = (p: { clientX: number; clientY: number }) => (vertical ? p.clientY : p.clientX);
        const from = at(e);
        const columns = el.parentElement!;
        const [min, room] = vertical ? [130, columns.clientHeight - 160] : [300, columns.clientWidth - 360];
        const clamp = (x: number) => Math.round(Math.min(Math.max(size + x - from, min), Math.max(min, room)));
        el.setPointerCapture(e.pointerId);
        const move = (m: PointerEvent) => columns.style.setProperty(variable, `${clamp(at(m))}px`);
        const up = (u: PointerEvent) => {
          el.removeEventListener("pointermove", move);
          if (Math.abs(at(u) - from) > 2) onChange(clamp(at(u)));
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up, { once: true });
      }}
    />
  );
}
