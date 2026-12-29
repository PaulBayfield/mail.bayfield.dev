// Live updates from the server (Server-Sent Events), and notifications for new mail.

import { useEffect, useRef } from "react";
import { invalidate, refreshLive } from "@paulbayfield/ui";
import { mediaUrl } from "./api";
import { isTauri } from "./desktop";
import { REFRESH_EVENT } from "./threads";

export type LiveEvent =
  | { type: "changed" }
  | { type: "mail"; threadId: string; accountId: string; from: string; subject: string; count: number }
  | { type: "sent"; draftId: string }
  | { type: "sendFailed"; draftId: string; error: string }
  | { type: "actionFailed"; error: string };

/** Everything on screen, fetched again. */
export function refreshAll() {
  invalidate("/app/threads/");
  refreshLive();
  window.dispatchEvent(new Event(REFRESH_EVENT));
}

export function useLive(onEvent: (e: LiveEvent) => void) {
  const latest = useRef(onEvent);
  latest.current = onEvent;
  useEffect(() => {
    // A long sync says "changed" several times a second: refresh at most once a second.
    let timer: number | undefined;
    let last = 0;
    const refresh = () => {
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        last = Date.now();
        refreshAll();
      }, Math.max(50, 1000 - (Date.now() - last)));
    };
    const handle = (data: string) => {
      const e = JSON.parse(data) as LiveEvent;
      if (e.type === "changed") refresh();
      latest.current(e);
    };

    let stop: () => void;
    if (isTauri) {
      // The desktop app's native side holds the connection (it knows the session), and passes it on.
      let off: (() => void)[] = [];
      let gone = false;
      void import("@tauri-apps/api/event").then(async ({ listen }) => {
        const all = await Promise.all([listen<string>("live", (e) => handle(e.payload)), listen("live-ready", refresh)]);
        if (gone) all.forEach((f) => f());
        else off = all;
      });
      stop = () => {
        gone = true;
        off.forEach((f) => f());
      };
    } else {
      let connected = false;
      const es = new EventSource(mediaUrl("/events"));
      // After a reconnection, catch up on what was missed.
      es.addEventListener("ready", () => {
        if (connected) refresh();
        connected = true;
      });
      es.addEventListener("update", (e) => handle((e as MessageEvent<string>).data));
      stop = () => es.close();
    }
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, []);
}

/** Asks for the permission; false when it's refused. */
export async function askNotifications(): Promise<boolean> {
  if (isTauri) {
    const n = await import("@tauri-apps/plugin-notification");
    return (await n.isPermissionGranted()) || (await n.requestPermission()) === "granted";
  }
  if (!("Notification" in window)) return false;
  return Notification.permission === "granted" || (await Notification.requestPermission()) === "granted";
}

export async function notify(title: string, body: string, onClick: () => void) {
  if (isTauri) {
    const n = await import("@tauri-apps/plugin-notification");
    if (await n.isPermissionGranted()) n.sendNotification({ title, body });
    return;
  }
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const n = new Notification(title, { body, icon: "/favicon.svg" });
  n.onclick = () => {
    window.focus();
    onClick();
    n.close();
  };
}
