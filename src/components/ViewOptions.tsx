// How the mail is laid out: the reading pane's place, the lines and spacing of the list. The whole
// set is in Settings → Layout; the most used ones are also in the list's View menu.

import { Check, PageHeader, Row, Select, Switch, useShell } from "@paulbayfield/ui";
import { SWIPES, useSettings, type Settings } from "../lib/settings";
import type { MenuEntry } from "./menus";

const PANES = ["right", "bottom", "off"] as const;
const LINES = ["auto", "one", "two", "three"] as const;
const SPACINGS = ["compact", "normal", "roomy"] as const;

export function useViewMenu() {
  const { t, settings, update } = useSettings();
  return (openAll: () => void): MenuEntry[] => {
    const choice = <K extends keyof Settings>(key: K, value: Settings[K], label: string): MenuEntry => ({ label, icon: settings[key] === value ? <Check size={14} /> : undefined, onClick: () => update({ [key]: value } as Partial<Settings>) });
    return [
      { header: t("readingPane") },
      ...PANES.map((v) => choice("pane", v, t(`pane_${v}`))),
      "separator",
      { header: t("listLines") },
      ...LINES.map((v) => choice("lines", v, t(`lines_${v}`))),
      "separator",
      { header: t("spacing") },
      ...SPACINGS.map((v) => choice("spacing", v, t(`spacing_${v}`))),
      "separator",
      { label: t("moreOptions"), onClick: openAll },
    ];
  };
}

/** A small drawing of each layout. */
function Sketch({ pane }: { pane: (typeof PANES)[number] }) {
  const line = (y: number, w: number, x = 28) => <rect key={y} x={x} y={y} width={w} height="4" rx="2" className="ink" />;
  return (
    <svg viewBox="0 0 120 76" aria-hidden>
      <rect x="0.5" y="0.5" width="119" height="75" rx="7" className="page" />
      <path d="M0.5 7.5a7 7 0 0 1 7-7H21v75H7.5a7 7 0 0 1-7-7z" className="side" />
      {pane === "right" && <>{[12, 24, 36, 48, 60].map((y) => line(y, 28))}<path d="M63 1v74" className="rule" /><rect x="71" y="12" width="26" height="5" rx="2.5" className="mark" />{[24, 33, 42].map((y) => line(y, 40, 71))}</>}
      {pane === "bottom" && <>{[8, 17, 26].map((y) => line(y, 84))}<path d="M21 36h98" className="rule" /><rect x="28" y="43" width="26" height="5" rx="2.5" className="mark" />{[54, 63].map((y) => line(y, 76))}</>}
      {pane === "off" && [12, 24, 36, 48, 60].map((y) => line(y, 84))}
    </svg>
  );
}

export function LayoutPage() {
  const { t, settings, update } = useSettings();
  const { mobile } = useShell();
  const touch = mobile || matchMedia("(any-pointer: coarse)").matches;
  return (
    <>
      <PageHeader title={t("layout")} hint={t(mobile ? "layoutHintPhone" : "layoutHint")} />
      {touch &&
        (["swipeRight", "swipeLeft"] as const).map((side) => (
          <Row key={side} label={t(side)} hint={side === "swipeRight" ? t("swipeHint") : undefined}>
            <Select value={settings[side]} options={SWIPES.map((v) => [v, t(`swipe_${v}`)])} onChange={(v) => update({ [side]: v })} />
          </Row>
        ))}
      {/* On phones there's one column: the list, or the conversation. */}
      {!mobile && <Row label={t("readingPane")} stack>
        <div className="pane-choices" role="radiogroup" aria-label={t("readingPane")}>
          {PANES.map((v) => (
            <button key={v} role="radio" aria-checked={settings.pane === v} className={settings.pane === v ? "active" : ""} onClick={() => update({ pane: v })}>
              <Sketch pane={v} />
              {t(`pane_${v}`)}
            </button>
          ))}
        </div>
      </Row>}
      <Row label={t("listLines")} hint={t("listLinesHint")}>
        <Select value={settings.lines} options={LINES.map((v) => [v, t(`lines_${v}`)])} onChange={(lines) => update({ lines })} />
      </Row>
      <Row label={t("spacing")}>
        <Select value={settings.spacing} options={SPACINGS.map((v) => [v, t(`spacing_${v}`)])} onChange={(spacing) => update({ spacing })} />
      </Row>
      <Row label={t("showSnippets")} hint={t("showSnippetsHint")}>
        <Switch checked={settings.snippets} onChange={(snippets) => update({ snippets })} />
      </Row>
      <Row label={t("showAvatars")}>
        <Switch checked={settings.avatars} onChange={(avatars) => update({ avatars })} />
      </Row>
      <Row label={t("showFaces")} hint={t("showFacesHint")}>
        <Switch checked={settings.faces} onChange={(faces) => update({ faces })} />
      </Row>
      <Row label={t("whiteMail")} hint={t("whiteMailHint")}>
        <Switch checked={settings.whiteMail} onChange={(whiteMail) => update({ whiteMail })} />
      </Row>
      <Row label={t("groupDates")} hint={t("groupDatesHint")}>
        <Switch checked={settings.groupDates} onChange={(groupDates) => update({ groupDates })} />
      </Row>
    </>
  );
}
