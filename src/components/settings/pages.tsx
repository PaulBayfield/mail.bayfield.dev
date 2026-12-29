// Mail's settings: the shared pages from @paulbayfield/ui with Mail's rows in them, and Accounts.
// And Mail's own shortcuts, listed with the shared ones.

import { AboutPage, AppWindow, Columns, Info, Keyboard, Mail, PreferencesPage, ProfilePage, Row, SecurityPage, Select, Shield, ShortcutsPage, Sliders, Switch, UserIcon, useToast, type AppShortcut, type SettingsGroup } from "@paulbayfield/ui";
import type { AppContextValue } from "../../lib/app";
import { isTauri } from "../../lib/desktop";
import { askNotifications } from "../../lib/live";
import { useSettings } from "../../lib/settings";
import { LayoutPage } from "../ViewOptions";
import { AccountsPage } from "./AccountsPage";
import { DesktopPage } from "./DesktopPage";

function MailRows() {
  const { t, settings, update } = useSettings();
  const toast = useToast();
  return (
    <>
      <Row label={t("notifications")} hint={t("notificationsHint")}>
        <Switch
          checked={settings.notifications}
          onChange={async (on) => {
            if (on && !(await askNotifications())) return toast(t("notificationsBlocked"), "error");
            update({ notifications: on });
          }}
        />
      </Row>
      <Row label={t("privacy")} hint={t("privacyHint")}>
        <Switch checked={settings.privacy} onChange={(privacy) => update({ privacy })} />
      </Row>
      <Row label={t("images")} hint={t("imagesHint")}>
        <Select value={settings.images} options={[[false, t("imagesAsk")], [true, t("imagesAlways")]]} onChange={(images) => update({ images })} />
      </Row>
      <Row label={t("undoSend")} hint={t("undoSendHint")}>
        <Select value={settings.undoSend} options={[[0, t("off")], ...[5, 10, 20, 30].map((n): [number, string] => [n, t("seconds", { n })])]} onChange={(undoSend) => update({ undoSend })} />
      </Row>
      <Row label={t("advance")}>
        <Select value={settings.advance} options={[[true, t("advanceNext")], [false, t("advanceList")]]} onChange={(advance) => update({ advance })} />
      </Row>
    </>
  );
}

export function useSettingsPages(app: AppContextValue, shortcuts: AppShortcut[]): SettingsGroup[] {
  const { t } = useSettings();
  const provider = app.server?.oidc?.name;
  return [
    {
      label: t("settings"),
      items: [
        { id: "profile", label: t("profile"), icon: <UserIcon />, render: () => <ProfilePage provider={provider} /> },
        {
          id: "preferences",
          label: t("preferences"),
          icon: <Sliders />,
          render: () => (
            <PreferencesPage appName={t("appName")}>
              <MailRows />
            </PreferencesPage>
          ),
        },
        { id: "layout", label: t("layout"), icon: <Columns />, render: () => <LayoutPage /> },
        { id: "accounts", label: t("accounts"), icon: <Mail />, render: () => <AccountsPage app={app} /> },
        { id: "security", label: t("security"), icon: <Shield />, render: () => <SecurityPage provider={provider} /> },
        ...(isTauri ? [{ id: "desktop", label: t("desktop"), icon: <AppWindow />, render: () => <DesktopPage /> }] : []),
      ],
    },
    {
      label: t("appName"),
      items: [
        { id: "shortcuts", label: t("shortcuts"), icon: <Keyboard />, render: () => <ShortcutsPage shortcuts={shortcuts} panel /> },
        { id: "about", label: t("about"), icon: <Info />, render: () => <AboutPage appName={t("appName")} description={t("aboutText")} repo="PaulBayfield/mail.bayfield.dev" /> },
      ],
    },
  ];
}
