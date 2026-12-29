// What every part of the signed-in app can reach. The shell (sidebar, panel, search, settings,
// sign-out) is useShell() from @paulbayfield/ui.

import { createContext, useContext } from "react";
import type { MenuEntry } from "../components/menus";
import type { Account, Action, Address, Mailbox, Me, Message, ServerInfo, Thread } from "./api";
import type { Route } from "./router";
import type { ThreadList } from "./threads";

/** What to write: a new message, an answer to one, or a saved draft. */
export type ComposeRequest =
  | { kind: "new"; to?: Address[]; subject?: string; body?: string; accountId?: string }
  | { kind: "reply" | "replyAll" | "forward"; message: Message }
  | { kind: "draft"; id: string };

export interface AppContextValue {
  me: Me;
  setMe: (me: Me) => void;
  server: ServerInfo | undefined;
  mailbox: Mailbox | undefined;
  account: (id: string) => Account | undefined;
  /** Whether an address is one of the user's own. */
  isMe: (address: string) => boolean;
  reloadMailbox: () => void;
  route: Route;
  navigate: (route: Route, options?: { replace?: boolean; open?: string | null }) => void;
  /** The conversation being read. */
  open: string | null;
  openThread: (id: string | null) => void;
  list: ThreadList;
  /** This list is the trash or spam. */
  hidden: boolean;
  selected: Set<string>;
  setSelected: (s: Set<string>) => void;
  /** Archives, moves, marks… these conversations, with Undo. */
  act: (action: Action, threads: Pick<Thread, "threadId" | "accountId">[], options?: { to?: string; quiet?: boolean }) => void;
  /** Marks a whole folder as read, with Undo. */
  readFolder: (id: string) => void;
  discardDraft: (id: string) => void;
  compose: (request: ComposeRequest) => void;
  addAccount: (email?: string) => void;
  openMenu: (x: number, y: number, entries: MenuEntry[]) => void;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const v = useContext(AppContext);
  if (!v) throw new Error("useApp outside the app");
  return v;
}
