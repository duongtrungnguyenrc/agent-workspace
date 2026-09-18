import { AgentConsole } from "./AgentConsole";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";

type Props = { open: boolean; sessionKey: number; onOpenChange: (open: boolean) => void; onError: (message: string) => void };

/** The agent lives beside whatever page you are on, so a ticket stays visible while the agent works. */
export function AgentDrawer({ open, sessionKey, onOpenChange, onError }: Props) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 p-4 sm:max-w-2xl lg:max-w-3xl xl:max-w-4xl">
        <SheetHeader className="sr-only">
          <SheetTitle>Agent</SheetTitle>
          <SheetDescription>Talk to the agent, answer what it asks, and follow every step of the run.</SheetDescription>
        </SheetHeader>
        <AgentConsole key={sessionKey} onError={onError} />
      </SheetContent>
    </Sheet>
  );
}
