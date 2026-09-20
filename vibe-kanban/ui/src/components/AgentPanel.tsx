import { PanelRightCloseIcon } from "lucide-react";
import { AgentConsole } from "./AgentConsole";
import { SidePanel, readPanelWidth as read } from "./SidePanel";
import { Button } from "@/components/ui/button";

const STORAGE_KEY = "vibe-kanban:agent-panel-width";

export function readPanelWidth() {
  return read(STORAGE_KEY);
}

/** The agent, docked beside the workspace. The console carries its own title and picker; this adds the way out. */
export function AgentPanel({
  open,
  sessionKey,
  width,
  onWidth,
  onClose,
  onError,
  selfId,
  isOwner = true,
}: {
  open: boolean;
  sessionKey: number;
  width: number;
  onWidth: (width: number) => void;
  onClose: () => void;
  selfId?: string | null;
  isOwner?: boolean;
  onError: (message: string) => void;
}) {
  return (
    <SidePanel
      open={open}
      label="Agent"
      width={width}
      onWidth={onWidth}
      storageKey={STORAGE_KEY}
    >
      <AgentConsole
        key={sessionKey}
        onError={onError}
        selfId={selfId}
        isOwner={isOwner}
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
    </SidePanel>
  );
}
