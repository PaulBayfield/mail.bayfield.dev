// Address-bar routing: /inbox, /starred… a view over every account, /inbox/:account one of them,
// /folder/:id, /search?q=. The open conversation is ?t=<id>.

import { useCallback, useEffect, useRef, useState } from "react";

export const VIEWS = ["inbox", "starred", "sent", "drafts", "all", "junk", "trash"] as const;
export type View = (typeof VIEWS)[number];
export type Route = { name: View; account?: string } | { name: "folder"; id: string } | { name: "search"; q: string };

function read(): { route: Route; open: string | null } {
  const [first, second] = location.pathname.replace(/^\/+|\/+$/g, "").split("/");
  const query = new URLSearchParams(location.search);
  const open = query.get("t");
  if (first === "folder" && second) return { route: { name: "folder", id: second }, open };
  if (first === "search") return { route: { name: "search", q: query.get("q") ?? "" }, open };
  const view = VIEWS.find((v) => v === first) ?? "inbox";
  return { route: { name: view, ...(second ? { account: second } : {}) }, open };
}

function url(route: Route, open: string | null) {
  const q = new URLSearchParams();
  let path: string;
  if (route.name === "folder") path = `/folder/${route.id}`;
  else if (route.name === "search") {
    path = "/search";
    q.set("q", route.q);
  } else path = route.account ? `/${route.name}/${route.account}` : `/${route.name}`;
  if (open) q.set("t", open);
  return q.size ? `${path}?${q}` : path;
}

export function useRouter() {
  const [state, setState] = useState(read);
  /** Going back to the list, which the browser does a little later. */
  const leaving = useRef(false);

  useEffect(() => {
    const onPop = () => {
      leaving.current = false;
      setState(read());
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  /** Goes to a list, with nothing open. */
  const navigate = useCallback((route: Route, options: { replace?: boolean; open?: string | null } = {}) => {
    const next = { route, open: options.open ?? null };
    history[options.replace ? "replaceState" : "pushState"](null, "", url(next.route, next.open));
    setState(next);
  }, []);

  /** Opens a conversation (null: closes it). Only the first one opened adds a step to go back to. */
  const open = useCallback((id: string | null) => {
    const now = read();
    if (now.open === id || leaving.current) return;
    if (!id && history.state?.opened) {
      // The step added when it was opened goes too, or "back" would first do nothing.
      leaving.current = true;
      history.back();
    } else if (now.open || !id) history.replaceState(history.state, "", url(now.route, id));
    else history.pushState({ opened: true }, "", url(now.route, id));
    setState({ route: now.route, open: id });
  }, []);

  return { ...state, navigate, openThread: open };
}
