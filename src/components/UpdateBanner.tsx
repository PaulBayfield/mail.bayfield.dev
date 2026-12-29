// Desktop app: a new version is ready to install.

import { useSettings } from "../lib/settings";
import { installUpdate, updateLater, useUpdater, type UpdateState } from "../lib/updater";

export function useUpdateText() {
  const { t } = useSettings();
  return (u: UpdateState) => {
    if (u.status === "available") return t("updateReady", { version: u.version! });
    if (u.status === "downloading") return t("updateDownloading", { percent: u.progress === undefined ? "" : `${Math.round(u.progress * 100)} %` });
    if (u.status === "installing") return t("updateInstalling");
    if (u.status === "error") return t(u.version ? "updateFailed" : "updateCheckError");
    if (u.status === "checking") return t("updateChecking");
    return u.status === "none" ? t("updateNone") : "";
  };
}

export function UpdateBanner() {
  const { t } = useSettings();
  const u = useUpdater();
  const text = useUpdateText();
  // A failed check isn't worth interrupting for: Settings says it.
  if (!u.version || u.later) return null;
  return (
    <div className="banner update-banner">
      <span>{text(u)}</span>
      {(u.status === "available" || u.status === "error") && (
        <>
          <button className="text-button" onClick={() => void installUpdate()}>{t("installUpdate")}</button>
          <button className="link-button small" onClick={updateLater}>{t("updateLater")}</button>
        </>
      )}
    </div>
  );
}
