import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export const MIN_PANEL_WIDTH = 360;
export const MAX_PANEL_WIDTH = 900;

/** What a panel opens at before anybody has dragged it, and what it reopens at afterwards. */
export function readPanelWidth(storageKey: string, fallback = 460) {
  try {
    const stored = Number(window.localStorage.getItem(storageKey));
    return Number.isFinite(stored) && stored >= MIN_PANEL_WIDTH
      ? Math.min(stored, MAX_PANEL_WIDTH)
      : fallback;
  } catch {
    return fallback;
  }
}

/**
 * A panel docked beside the workspace rather than over it, the way an editor's assistant panel is.
 *
 * The board stays scrollable and clickable while something is going on in here: no overlay, no focus trap. Below
 * a wide screen there is no room to split, so it sits over the page instead — still without blocking what is
 * behind it.
 *
 * Shared rather than copied because the agent and co-work are meant to feel like the same kind of thing: the same
 * edge, the same drag handle, the same remembered width. Two panels that behaved almost alike would read as a
 * mistake, and this is the sort of "almost" that drifts.
 */
export function SidePanel({
  open,
  label,
  width,
  onWidth,
  storageKey,
  children,
}: {
  open: boolean;
  label: string;
  width: number;
  onWidth: (width: number) => void;
  storageKey: string;
  children: React.ReactNode;
}) {
  const [dragging, setDragging] = useState(false);
  const frame = useRef<number | null>(null);

  const onPointerMove = useCallback(
    (event: PointerEvent) => {
      if (frame.current !== null) return;
      frame.current = window.requestAnimationFrame(() => {
        frame.current = null;
        onWidth(
          Math.min(
            MAX_PANEL_WIDTH,
            Math.max(MIN_PANEL_WIDTH, window.innerWidth - event.clientX),
          ),
        );
      });
    },
    [onWidth],
  );

  useEffect(() => {
    if (!dragging) return;
    const stop = () => setDragging(false);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", stop);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", stop);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
      frame.current = null;
      try {
        window.localStorage.setItem(storageKey, String(width));
      } catch {
        /* a private window keeps the default */
      }
    };
  }, [dragging, onPointerMove, width, storageKey]);

  if (!open) return null;

  return (
    <aside
      className={cn(
        "sticky top-[var(--app-bar-height)] z-20 flex h-[calc(100dvh-var(--app-bar-height))] shrink-0 flex-col border-l bg-background xl:w-[var(--side-panel-width)]",
        "max-xl:fixed max-xl:inset-y-0 max-xl:top-[var(--app-bar-height)] max-xl:right-0 max-xl:h-[calc(100dvh-var(--app-bar-height))] max-xl:w-[min(28rem,100vw)] max-xl:shadow-2xl",
      )}
      style={
        {
          ["--side-panel-width" as string]: `${width}px`,
        } as React.CSSProperties
      }
      aria-label={label}
    >
      <div
        role="separator"
        aria-label={`Resize the ${label.toLowerCase()} panel`}
        aria-orientation="vertical"
        className="absolute inset-y-0 -left-1 w-2 cursor-col-resize max-xl:hidden hover:bg-primary/20"
        onPointerDown={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
      />
      <div className="flex min-h-0 flex-1 flex-col p-3">{children}</div>
    </aside>
  );
}
