// What the list keeps, whatever the view: each filter narrows the others (server/src/threads.ts).

export interface Filters {
  unread: boolean;
  starred: boolean;
  files: boolean;
  /** Addressed to the account itself, rather than in copy or through a list. */
  direct: boolean;
  /** People the user has written to, newsletters, or everything but them. */
  from: "" | "known" | "news" | "nonews";
  /** Received in the last days; 0: any time. 1: today. */
  days: 0 | 1 | 7 | 30 | 365;
  account: string;
}

export const NO_FILTERS: Filters = { unread: false, starred: false, files: false, direct: false, from: "", days: 0, account: "" };
export const TOGGLES = ["unread", "starred", "files", "direct"] as const;
export const SENDERS = ["known", "news", "nonews"] as const;
export const PERIODS = [1, 7, 30, 365] as const;

export const isFiltered = (f: Filters) => (Object.keys(NO_FILTERS) as (keyof Filters)[]).some((k) => f[k] !== NO_FILTERS[k]);

export function addFilters(q: URLSearchParams, f: Filters) {
  for (const k of TOGGLES) if (f[k]) q.set(k, "1");
  if (f.from) q.set("from", f.from);
  if (f.days) {
    // From midnight here, so the list's address stays the same all day.
    const since = new Date();
    since.setHours(0, 0, 0, 0);
    since.setDate(since.getDate() - f.days + 1);
    q.set("since", since.toISOString());
  }
  if (f.account && !q.has("account") && !q.has("folder")) q.set("account", f.account);
}
