// The conversations being dragged, for the sidebar to show where they can go.

import { useSyncExternalStore } from "react";
import type { Thread } from "./api";

export type Dragged = Pick<Thread, "threadId" | "accountId">[];

let dragged: Dragged | null = null;
const listeners = new Set<() => void>();
const set = (next: Dragged | null) => {
  dragged = next;
  listeners.forEach((l) => l());
};

export function startDrag(e: React.DragEvent, threads: Dragged, label: string) {
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("application/x-mail-threads", "");
  const chip = document.createElement("div");
  chip.className = "drag-chip";
  chip.textContent = label;
  document.body.append(chip);
  e.dataTransfer.setDragImage(chip, -12, 12);
  // Later: Chrome gives up the drag if the page changes while it starts.
  setTimeout(() => {
    chip.remove();
    set(threads);
    // The mouse says nothing during a drag, so this is its end, even when the dragged row has gone
    // and can't get "dragend".
    addEventListener("mousemove", endDrag, { once: true });
  });
}

export const endDrag = () => setTimeout(() => set(null));

export const useDragged = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => dragged,
  );
