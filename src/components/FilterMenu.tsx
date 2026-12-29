// The list's filters: a menu that stays open while choosing, and the ones in use as chips under the bar.

import { useState } from "react";
import { Check, Filter, X } from "@paulbayfield/ui";
import { accountName } from "../lib/api";
import { useApp } from "../lib/app";
import { NO_FILTERS, PERIODS, SENDERS, TOGGLES, isFiltered, type Filters } from "../lib/filters";
import { useSettings } from "../lib/settings";
import { cleanEntries, ContextMenu, type MenuEntry } from "./menus";

export interface FilterProps {
  filters: Filters;
  setFilters: (f: Filters) => void;
}

/** The account can be chosen where the view covers several. */
function useAccounts() {
  const { route, mailbox } = useApp();
  const accounts = mailbox?.accounts ?? [];
  return accounts.length > 1 && route.name !== "folder" && !("account" in route && route.account) ? accounts : [];
}

export function FilterButton({ filters, setFilters }: FilterProps) {
  const { t } = useSettings();
  const accounts = useAccounts();
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const entry = (label: string, on: boolean, patch: Partial<Filters>): MenuEntry => ({ label, icon: on ? <Check size={14} /> : undefined, checked: on, stay: true, onClick: () => setFilters({ ...filters, ...patch }) });
  const active = isFiltered(filters);

  const entries = cleanEntries([
    { header: t("filters") },
    ...TOGGLES.map((k) => entry(t(`filter_${k}`), filters[k], { [k]: !filters[k] })),
    "separator",
    { header: t("filterFrom") },
    ...SENDERS.map((v) => entry(t(`filter_${v}`), filters.from === v, { from: filters.from === v ? "" : v })),
    "separator",
    { header: t("filterDate") },
    ...PERIODS.map((d) => entry(t(`filter_days_${d}`), filters.days === d, { days: filters.days === d ? 0 : d })),
    "separator",
    accounts.length > 0 && { header: t("account") },
    ...accounts.map((a) => entry(accountName(a), filters.account === a.id, { account: filters.account === a.id ? "" : a.id })),
    "separator",
    { label: t("clearFilters"), icon: <X size={14} />, disabled: !active, onClick: () => setFilters(NO_FILTERS) },
  ]);

  return (
    <>
      <button
        type="button"
        className={`icon-button${active ? " active" : ""}`}
        aria-haspopup="menu"
        aria-expanded={!!at}
        title={t("filters")}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ x: r.right - 230, y: r.bottom + 4 });
        }}
      >
        <Filter size={14} />
      </button>
      {at && <ContextMenu menu={{ ...at, entries }} onClose={() => setAt(null)} stay />}
    </>
  );
}

export function FilterChips({ filters, setFilters }: FilterProps) {
  const { t } = useSettings();
  const accounts = useAccounts();
  const account = accounts.find((a) => a.id === filters.account);
  const chips: [string, Partial<Filters>][] = [
    ...TOGGLES.filter((k) => filters[k]).map((k): [string, Partial<Filters>] => [t(`filter_${k}`), { [k]: false }]),
    ...(filters.from ? [[t(`filter_${filters.from}`), { from: "" }] as [string, Partial<Filters>]] : []),
    ...(filters.days ? [[t(`filter_days_${filters.days}`), { days: 0 }] as [string, Partial<Filters>]] : []),
    ...(account ? [[accountName(account), { account: "" }] as [string, Partial<Filters>]] : []),
  ];
  if (!chips.length) return null;
  return (
    <div className="filter-chips">
      {chips.map(([label, off]) => (
        <button key={label} className="filter-chip" title={t("removeFilter")} onClick={() => setFilters({ ...filters, ...off })}>
          {label} <X size={11} />
        </button>
      ))}
      {chips.length > 1 && (
        <button className="link-button small" onClick={() => setFilters(NO_FILTERS)}>
          {t("clearFilters")}
        </button>
      )}
    </div>
  );
}
