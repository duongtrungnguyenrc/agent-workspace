import { useCallback, useEffect, useRef, useState } from "react";
import { PanelRightCloseIcon } from "lucide-react";
import { AgentConsole } from "./AgentConsole";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const MIN_WIDTH = 360;
const MAX_WIDTH = 900;
const STORAGE_KEY = "vibe-kanban:agent-panel-width";

export function readPanelWidth() {
  try {
    const stored = Number(window.localStorage.getItem(STORAGE_KEY));
    return Number.isFinite(stored) && stored >= MIN_WIDTH
      ? Math.min(stored, MAX_WIDTH)
      : 460;
  } catch {
    return 460;
  }
}

/**
 * The agent docks beside the workspace rather than over it, the way an editor's assistant panel does: the board stays
 * scrollable and clickable while a run is going, with no overlay and no focus trap. Below a wide screen there is no
 * room to split, so it sits over the page instead, still without blocking what is behind it.
 */
export function AgentPanel({
  open,
  sessionKey,
  width,
  note,
  onWidth,
  onClose,
  onError,
}: {
  open: boolean;
  sessionKey: number;
  /** A note handed over from elsewhere in the app, for the composer to pick up. */
  note?: { text: string; at: number } | null;
  width: number;
  onWidth: (width: number) => void;
  onClose: () => void;
  onError: (message: string) => void;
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
            MAX_WIDTH,
            Math.max(MIN_WIDTH, window.innerWidth - event.clientX),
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
        window.localStorage.setItem(STORAGE_KEY, String(width));
      } catch {
        /* a private window keeps the default */
      }
    };
  }, [dragging, onPointerMove, width]);

  if (!open) return null;

  return (
    <aside
      className={cn(
        "sticky top-[var(--app-bar-height)] z-20 flex h-[calc(100dvh-var(--app-bar-height))] shrink-0 flex-col border-l bg-background xl:w-[var(--agent-panel-width)]",
        // Narrow screens have nothing to split, so the panel sits over the page instead of pushing it.
        "max-xl:fixed max-xl:inset-y-0 max-xl:top-[var(--app-bar-height)] max-xl:right-0 max-xl:h-[calc(100dvh-var(--app-bar-height))] max-xl:w-[min(28rem,100vw)] max-xl:shadow-2xl",
      )}
      style={
        {
          ["--agent-panel-width" as string]: `${width}px`,
        } as React.CSSProperties
      }
      aria-label="Agent"
    >
      <div
        role="separator"
        aria-label="Resize the agent panel"
        aria-orientation="vertical"
        className="absolute inset-y-0 -left-1 w-2 cursor-col-resize max-xl:hidden hover:bg-primary/20"
        onPointerDown={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
      />
      {/* The console carries its own title and conversation picker, so the panel adds only the way out. */}
      <div className="flex min-h-0 flex-1 flex-col p-3">
        <AgentConsole
          key={sessionKey}
          note={note}
          onError={onError}
          action={
            <Button
              size="icon"
              variant="ghost"
              className="size-7 text-muted-foreground"
              aria-label="Close the agent panel"
              onClick={onClose}
            >
              <PanelRightCloseIcon className="size-4" />
            </Button>
          }
        />
      </div>
    </aside>
  );
}
