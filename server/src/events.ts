// Live updates: what the sync and the outbox do, pushed to the user's open pages (Server-Sent Events).
// In memory: one server process holds the mail connections, so it also knows everything that happens.

export type AppEvent =
  /** Something in the mailboxes changed: refetch. */
  | { type: "changed" }
  /** New mail in an inbox, for the notification. */
  | { type: "mail"; threadId: string; accountId: string; from: string; subject: string; count: number }
  | { type: "sent"; draftId: string }
  | { type: "sendFailed"; draftId: string; error: string }
  /** The server refused an action, which was undone here. */
  | { type: "actionFailed"; error: string };

const listeners = new Map<string, Set<(e: AppEvent) => void>>();

export function subscribe(userId: string, fn: (e: AppEvent) => void): () => void {
  const set = listeners.get(userId) ?? new Set();
  listeners.set(userId, set.add(fn));
  return () => {
    set.delete(fn);
    if (set.size === 0) listeners.delete(userId);
  };
}

const waiting = new Set<string>();

export function publish(userId: string, event: AppEvent) {
  const send = () => listeners.get(userId)?.forEach((fn) => fn(event));
  if (event.type !== "changed") return send();
  // A sync changes things many times a second: one "changed" stands for all of them.
  if (waiting.has(userId)) return;
  waiting.add(userId);
  setTimeout(() => {
    waiting.delete(userId);
    send();
  }, 250);
}
