// Device preferences, kept in localStorage: the shared ones (theme, language, layout) from
// @paulbayfield/ui, plus Mail's own.

import { createSettings, type BaseSettings, type Formats, type Lang } from "@paulbayfield/ui";
import { strings, type StringKey } from "./i18n";

export interface Settings extends BaseSettings {
  /** The conversation list's width, beside the reading pane. */
  listWidth: number;
  /** Seconds a sent message waits, for Undo. */
  undoSend: number;
  /** Show pictures from the internet without asking. */
  images: boolean;
  notifications: boolean;
  /** Opens the next conversation once one is archived or deleted. */
  advance: boolean;
  /** Accounts whose folders are unfolded in the sidebar. */
  openAccounts: string[];
  /** Desktop app: closing the window hides it. */
  closeToTray: boolean;
}

function mailFormats(lang: Lang, shared: Formats) {
  const day = new Intl.DateTimeFormat(shared.locale, { day: "numeric", month: "short" });
  const old = new Intl.DateTimeFormat(shared.locale, { day: "2-digit", month: "2-digit", year: "2-digit" });
  const full = new Intl.DateTimeFormat(shared.locale, { weekday: "short", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" });
  return {
    lang,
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
  defaults: { panel: false, listWidth: 460, undoSend: 10, images: false, notifications: false, advance: true, openAccounts: [], closeToTray: true },
  strings,
  formats: mailFormats,
});

export const SettingsProvider = store.SettingsProvider;
export const useSettings = store.useSettings;
export type T = ReturnType<typeof useSettings>["t"];
export type F = ReturnType<typeof useSettings>["f"];
