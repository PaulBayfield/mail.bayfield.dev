// A row of the list under a finger: slid left or right it runs the action chosen for that side
// (Settings → Layout), held it starts a selection. The mouse keeps its own ways: drag and hover.

import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import type { SwipeButton } from "./actions";

/** Pixels before a move counts as one, before letting go runs the action, and before a hold. */
const SLOP = 10;
const ARMED = 84;
const HOLD_MS = 450;
/** The phone's own "back" gesture starts there. */
const EDGE = 20;

interface Touch {
  id: number;
  x: number;
  y: number;
  /** undefined: not known yet. */
  sliding?: boolean;
  dx: number;
}

export function SwipeRow({ left, right, disabled, onHold, children }: { left: SwipeButton | null; right: SwipeButton | null; disabled: boolean; onHold: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const touch = useRef<Touch | null>(null);
  const hold = useRef<number>(undefined);
  const leave = useRef<number>(undefined);
  /** The click that ends a swipe or a hold isn't one. */
  const swallow = useRef(false);
  const [under, setUnder] = useState<{ side: "left" | "right"; armed: boolean } | null>(null);
  useEffect(
    () => () => {
      clearTimeout(hold.current);
      clearTimeout(leave.current);
    },
    [],
  );

  const move = (x: number, animated: boolean) => {
    const row = box.current?.lastElementChild as HTMLElement | null;
    if (!row) return;
    row.style.transition = animated ? "transform 160ms ease-out" : "none";
    row.style.transform = x ? `translateX(${x}px)` : "";
  };
  const back = () => {
    move(0, true);
    leave.current = window.setTimeout(() => setUnder(null), 160);
  };

  const down = (e: PointerEvent) => {
    swallow.current = false;
    if (e.pointerType !== "touch" || !e.isPrimary) return;
    touch.current = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, sliding: disabled || e.clientX < EDGE || e.clientX > innerWidth - EDGE ? false : undefined };
    clearTimeout(hold.current);
    hold.current = window.setTimeout(() => {
      touch.current = null;
      swallow.current = true;
      navigator.vibrate?.(10);
      onHold();
    }, HOLD_MS);
  };
  const moved = (e: PointerEvent) => {
    const now = touch.current;
    if (!now || now.id !== e.pointerId) return;
    const dx = e.clientX - now.x;
    const dy = e.clientY - now.y;
    if (Math.hypot(dx, dy) > SLOP) clearTimeout(hold.current);
    if (now.sliding === undefined && Math.hypot(dx, dy) > SLOP) {
      now.sliding = Math.abs(dx) > Math.abs(dy);
      if (now.sliding) {
        clearTimeout(leave.current);
        swallow.current = true;
      }
    }
    if (!now.sliding) return;
    const side = dx > 0 ? "right" : "left";
    const action = side === "right" ? right : left;
    // Nothing on that side: it gives a little, and comes back.
    now.dx = action ? dx : dx * 0.15;
    move(now.dx, false);
    const armed = !!action && Math.abs(dx) >= ARMED;
    if (armed && !under?.armed) navigator.vibrate?.(8);
    if (under?.side !== side || under.armed !== armed) setUnder({ side, armed });
  };
  const up = (e: PointerEvent) => {
    clearTimeout(hold.current);
    const now = touch.current;
    if (!now || now.id !== e.pointerId) return;
    touch.current = null;
    if (!now.sliding) return;
    const action = now.dx > 0 ? right : left;
    if (e.type === "pointercancel" || !action || Math.abs(now.dx) < ARMED) return back();
    if (!action.leaves) {
      back();
      return action.run();
    }
    move(Math.sign(now.dx) * (box.current?.offsetWidth ?? innerWidth), true);
    leave.current = window.setTimeout(() => {
      action.run();
      // Still in this list after all (all mail, a search): it slides back.
      leave.current = window.setTimeout(back, 60);
    }, 160);
  };

  const shown = under && (under.side === "right" ? right : left);
  return (
    <div
      ref={box}
      className={`swipe${under ? " swiping" : ""}`}
      onPointerDown={down}
      onPointerMove={moved}
      onPointerUp={up}
      onPointerCancel={up}
      onClickCapture={(e) => {
        if (!swallow.current) return;
        swallow.current = false;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {under && (
        <div className={`swipe-under ${under.side}${under.armed ? " armed" : ""}${shown ? ` is-${shown.kind}` : ""}`} aria-hidden>
          {shown?.icon}
          <span>{shown?.label}</span>
        </div>
      )}
      {children}
    </div>
  );
}
