"use client";

/**
 * Hotspot: a small mark (a star on Home's sky, a dot on the day's arc) that is a real button and opens its
 * details in a popover beside it.
 *
 * - Open: a mouse hovering it (closes again when the pointer leaves both mark and card), a tap or click (pins it
 *   open), or keyboard focus (Tab).
 * - Close: Escape (focus goes back to the mark), a pointer down outside, focus leaving mark and card, scroll,
 *   resize, or another hotspot opening: one is open at a time.
 * - Place: top layer (Popover API) or fixed, under the mark (above when there is no room), clamped to the viewport.
 * - Size: the button is at least 24px square whatever the mark looks like; the visual goes in `children`.
 * - The card follows the button in the DOM, so Tab moves from the mark into a link in its details.
 */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type HTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

const EDGE = 8;
const GAP = 6;
const LEAVE_MS = 140;
const SCROLL_GRACE_MS = 250;

type Mode = "hover" | "focus" | "pin";

function focusVisible(el: Element) {
  try {
    return el.matches(":focus-visible");
  } catch {
    return true; // no :focus-visible support: treat focus as keyboard focus
  }
}

/** The one hotspot open right now (module-wide: opening another closes it). */
let closeOpen: (() => void) | null = null;

export type HotspotProps = {
  /** Accessible name of the mark, e.g. "Finished: Fix the gate". */
  label: string;
  /** What the popover shows. */
  details: ReactNode;
  /** The mark itself (decorative; the button carries the name). */
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
} & Omit<HTMLAttributes<HTMLSpanElement>, "children" | "className" | "style">;

export function Hotspot({ label, details, children, className, style, ...rest }: HotspotProps) {
  const id = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const leave = useRef<number | null>(null);
  const [mode, setMode] = useState<Mode | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; below: boolean } | null>(null);

  const cancelLeave = () => {
    if (leave.current !== null) window.clearTimeout(leave.current);
    leave.current = null;
  };
  const close = useCallback(() => {
    if (leave.current !== null) window.clearTimeout(leave.current);
    leave.current = null;
    setMode(null);
    setPos(null);
  }, []);
  const open = useCallback(
    (m: Mode) => {
      if (closeOpen && closeOpen !== close) closeOpen();
      closeOpen = close;
      setMode((cur) => (cur === "pin" && m !== "pin" ? cur : m));
    },
    [close],
  );

  useEffect(
    () => () => {
      if (leave.current !== null) window.clearTimeout(leave.current);
      if (closeOpen === close) closeOpen = null;
    },
    [close],
  );

  // Place the card under the mark (above when there is no room), inside the viewport.
  useLayoutEffect(() => {
    if (!mode || !btn.current || !card.current) return;
    const el = card.current as HTMLDivElement & { showPopover?: () => void };
    try {
      if (el.showPopover && !el.matches(":popover-open")) el.showPopover();
    } catch {
      /* no Popover API: plain fixed positioning */
    }
    const r = btn.current.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let top = r.bottom + GAP;
    let below = true;
    if (top + h > vh - EDGE && r.top - GAP - h >= EDGE) {
      top = r.top - GAP - h;
      below = false;
    }
    const left = Math.min(Math.max(EDGE, r.left + r.width / 2 - w / 2), Math.max(EDGE, vw - w - EDGE));
    top = Math.min(Math.max(EDGE, top), Math.max(EDGE, vh - h - EDGE));
    setPos((p) => (p && p.left === left && p.top === top && p.below === below ? p : { left, top, below }));
  }, [mode]);

  useEffect(() => {
    if (!mode) return;
    const within = (t: EventTarget | null) => !!t && (btn.current?.contains(t as Node) || card.current?.contains(t as Node));
    const outside = (e: Event) => {
      if (!within(e.target)) close();
    };
    const openedAt = performance.now();
    const onScroll = (e: Event) => {
      if (card.current?.contains(e.target as Node)) return;
      if (performance.now() - openedAt > SCROLL_GRACE_MS) close();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
    };
  }, [mode, close]);

  const hoverIn = (e: ReactPointerEvent) => {
    if (e.pointerType !== "mouse") return;
    cancelLeave();
    if (mode !== "pin") open("hover");
  };
  const hoverOut = (e: ReactPointerEvent) => {
    if (e.pointerType !== "mouse" || mode !== "hover") return;
    cancelLeave();
    leave.current = window.setTimeout(close, LEAVE_MS);
  };
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key !== "Escape" || !mode) return;
    e.stopPropagation();
    close();
    btn.current?.focus({ preventScroll: true });
  };
  const onBlur = (e: ReactFocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (next && (btn.current?.contains(next) || card.current?.contains(next))) return;
    // A tap pins the card on phones that never focus buttons; only keyboard focus leaving closes it.
    if (mode === "focus" || (mode === "pin" && next)) close();
  };

  const cardId = `${id}-card`;
  const cardStyle: CSSProperties = pos ? { left: pos.left, top: pos.top } : { visibility: "hidden" };
  return (
    <span className={["k-hotspot", className].filter(Boolean).join(" ")} style={style} data-open={mode ? "" : undefined} {...rest}>
      <button
        ref={btn}
        type="button"
        className="k-hotspot-b"
        aria-label={label}
        aria-expanded={!!mode}
        aria-controls={mode ? cardId : undefined}
        onPointerEnter={hoverIn}
        onPointerLeave={hoverOut}
        onFocus={(e) => {
          // Keyboard focus only: a click focuses too, and decides for itself below.
          if (focusVisible(e.currentTarget)) open("focus");
        }}
        onBlur={onBlur}
        onKeyDown={onKey}
        onClick={() => (mode === "pin" ? close() : open("pin"))}
      >
        <span className="k-hotspot-v" aria-hidden="true">
          {children}
        </span>
      </button>
      {mode ? (
        <div
          ref={card}
          id={cardId}
          popover="manual"
          role="dialog"
          aria-label={label}
          className="k-hotspot-card"
          data-side={pos?.below === false ? "above" : "below"}
          style={cardStyle}
          onPointerEnter={hoverIn}
          onPointerLeave={hoverOut}
          onKeyDown={onKey}
          onBlur={onBlur}
        >
          {details}
        </div>
      ) : null}
    </span>
  );
}
