// Desktop app: new versions, from the signed installers of the GitHub releases (latest.json), as in
// Calendar, Notes and Devices. The web app is updated with the server: see Settings → About.

import { useSyncExternalStore } from "react";
import type { Update } from "@tauri-apps/plugin-updater";
import { isTauri } from "./desktop";

const EVERY = 6 * 60 * 60_000;

export interface UpdateState {
  status: "idle" | "checking" | "none" | "available" | "downloading" | "installing" | "error";
  version?: string;
  /** 0 to 1, once the size is known. */
  progress?: number;
  /** Put off until the app is started again. */
  later?: boolean;
}

let state: UpdateState = { status: "idle" };
let update: Update | null = null;
const listeners = new Set<() => void>();
const set = (next: UpdateState) => {
  state = next;
  listeners.forEach((l) => l());
};

export const useUpdater = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );

const busy = () => state.status === "checking" || state.status === "downloading" || state.status === "installing";

export async function checkUpdate() {
  if (busy()) return;
  const before = state;
  set({ status: "checking" });
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    update = await check();
    set(update ? { status: "available", version: update.version, later: before.version === update.version && before.later } : { status: "none" });
  } catch (e) {
    console.error("Update check failed", e);
    set(before.status === "available" ? before : { status: "error" });
  }
}

/** Installs over this version, then restarts. On Windows the installer closes and reopens the app itself. */
export async function installUpdate() {
  if (busy() || !update) return;
  const { version } = update;
  set({ status: "downloading", version });
  try {
    let total = 0;
    let received = 0;
    await update.downloadAndInstall((e) => {
      if (e.event === "Started") total = e.data.contentLength ?? 0;
      else if (e.event === "Progress") {
        received += e.data.chunkLength;
        set({ status: "downloading", version, progress: total ? Math.min(received / total, 1) : undefined });
      } else set({ status: "installing", version });
    });
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  } catch (e) {
    console.error("Update failed", e);
    set({ status: "error", version });
  }
}

export const updateLater = () => set({ ...state, later: true });

/** A little after the start, then every few hours. */
export function watchUpdates() {
  if (!isTauri) return;
  const first = setTimeout(() => void checkUpdate(), 5000);
  const timer = setInterval(() => void checkUpdate(), EVERY);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
