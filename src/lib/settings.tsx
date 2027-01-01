// Device preferences, kept in localStorage: the shared ones (theme, language, layout) from
// @paulbayfield/ui, plus Mail's own.

import { createSettings, type BaseSettings, type Formats, type Lang } from "@paulbayfield/ui";
import { strings, type StringKey } from "./i18n";

/** What sliding a conversation does, on a touch screen. */
export const SWIPES = ["archive", "trash", "read", "star", "move", "junk", "none"] as const;
export type Swipe = (typeof SWIPES)[number];

export interface Settings extends BaseSettings {
  /** The conversation list's width, beside the reading pane. */
  listWidth: number;
  /** Its height, above the reading pane. */
  listHeight: number;
  /** Where a conversation opens: beside the list, under it, or in its place. */
  pane: "right" | "bottom" | "off";
  /** Lines per conversation in the list; auto: one or two, as its width allows. */
  lines: "auto" | "one" | "two" | "three";
  spacing: "compact" | "normal" | "roomy";
  /** The beginning of the text, after the subject. */
  snippets: boolean;
  avatars: boolean;
  /** Senders' pictures, rather than only their initial. */
  faces: boolean;
  /** Every message on white, instead of only those that need it. */
  whiteMail: boolean;
  /** Today, Yesterday, Last week… between the conversations. */
  groupDates: boolean;
  /** Seconds a sent message waits, for Undo. */
  undoSend: number;
  /** Show pictures from the internet without asking. */
  images: boolean;
  notifications: boolean;
  /** Blurs mail, people and accounts until the pointer is on them. */
  privacy: boolean;
  /** Opens the next conversation once one is archived or deleted. */
  advance: boolean;
  /** Sliding a conversation to the right, and to the left. */
  swipeRight: Swipe;
  swipeLeft: Swipe;
  /** Accounts whose folders are unfolded in the sidebar. */
  openAccounts: string[];
  /** Desktop app: closing the window hides it. */
  closeToTray: boolean;
}

function mailFormats(lang: Lang, shared: Formats) {
  const day = new Intl.DateTimeFormat(shared.locale, { day: "numeric", month: "short" });
  const old = new Intl.DateTimeFormat(shared.locale, { day: "2-digit", month: "2-digit", year: "2-digit" });
  const full = new Intl.DateTimeFormat(shared.locale, { weekday: "short", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" });
  const relative = new Intl.RelativeTimeFormat(shared.locale, { numeric: "auto" });
  const month = new Intl.DateTimeFormat(shared.locale, { month: "long" });
  const monthYear = new Intl.DateTimeFormat(shared.locale, { month: "long", year: "numeric" });
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  return {
    lang,
    /** The list's headings: "Today", "Yesterday", "This week", "Last week", then months. */
    dateGroup(iso: string) {
      const d = new Date(iso);
      const now = new Date();
      const days = Math.round((midnight(now) - midnight(d)) / 86400_000);
      if (days <= 0) return capital(relative.format(0, "day"));
      if (days === 1) return capital(relative.format(-1, "day"));
      // Weeks start on Monday.
      const today = (now.getDay() + 6) % 7;
      if (days <= today) return capital(relative.format(0, "week"));
      if (days <= today + 7) return capital(relative.format(-1, "week"));
      return capital((d.getFullYear() === now.getFullYear() ? month : monthYear).format(d));
    },
    /** In the list: "14:30" today, "21 Nov" this year, then the date. */
    when(iso: string) {
      const d = new Date(iso);
      const now = new Date();
      if (d.toDateString() === now.toDateString()) return shared.time(d);
      return (now.getTime() - d.getTime() < 300 * 86400_000 ? day : old).format(d);
    },
    /** On a message: "5 min ago", then the date and time. */
    ago: (iso: string) => (Date.now() - new Date(iso).getTime() < 20 * 3600_000 ? shared.relative(iso) : shared.dateTime(iso)),
    fullDate: (iso: string) => full.format(new Date(iso)),
  };
}

const store = createSettings<Settings, StringKey, ReturnType<typeof mailFormats>>({
  app: "mail",
  defaults: { panel: false, listWidth: 460, listHeight: 320, pane: "right", lines: "auto", spacing: "normal", snippets: true, avatars: true, faces: true, whiteMail: false, groupDates: true, undoSend: 10, images: false, notifications: false, privacy: false, advance: true, swipeRight: "archive", swipeLeft: "trash", openAccounts: [], closeToTray: true },
  strings,
  formats: mailFormats,
});

export const SettingsProvider = store.SettingsProvider;
export const useSettings = store.useSettings;
export type T = ReturnType<typeof useSettings>["t"];
export type F = ReturnType<typeof useSettings>["f"];
