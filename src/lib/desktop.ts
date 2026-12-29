// What only the desktop app does (src-tauri/). On the web, links simply open in a new tab.

import { api, type DraftFile } from "./api";

export const isTauri = "__TAURI_INTERNALS__" in window;

/** The native side's `mail://` protocol, which adds the session to every call (see proxy.rs). */
export const PROXY = /windows/i.test(navigator.userAgent) ? "http://mail.localhost" : "mail://localhost";

export async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const core = await import("@tauri-apps/api/core");
  return core.invoke<T>(command, args);
}

export function openExternal(url: string) {
  if (!isTauri) return void window.open(url, "_blank", "noopener,noreferrer");
  void import("@tauri-apps/plugin-opener").then(({ openUrl }) => openUrl(url));
}

export async function uploadFile(draftId: string, file: File): Promise<DraftFile> {
  if (!isTauri) {
    const form = new FormData();
    form.append("file", file);
    return api<DraftFile>(`/app/drafts/${draftId}/files`, { form });
  }
  const core = await import("@tauri-apps/api/core");
  const headers = { "x-draft": draftId, "x-name": encodeURIComponent(file.name), "x-type": encodeURIComponent(file.type || "application/octet-stream") };
  // The native side answers with plain strings.
  return core.invoke<DraftFile>("upload_file", await file.arrayBuffer(), { headers }).catch((e) => {
    throw new Error(String(e));
  });
}

/** Desktop: into Downloads, then shown in its folder. `href` is a partUrl(). */
export const saveFile = (href: string, name: string) => {
  const url = new URL(href);
  return invoke<void>("save_file", { path: url.pathname + url.search, name }).catch((e) => {
    throw new Error(String(e));
  });
};

/** Whether the app launches (hidden in the tray) when the user logs in. */
export async function getAutostart(): Promise<boolean> {
  return (await import("@tauri-apps/plugin-autostart")).isEnabled();
}

export async function setAutostart(on: boolean): Promise<void> {
  const { enable, disable } = await import("@tauri-apps/plugin-autostart");
  await (on ? enable() : disable());
}
