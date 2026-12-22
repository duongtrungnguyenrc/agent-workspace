import { Suspense, useState } from "react";
import { Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  AlertCircleIcon,
  BlocksIcon,
  ClipboardCheckIcon,
  HistoryIcon,
  KanbanSquareIcon,
  MenuIcon,
  NetworkIcon,
  PlusIcon,
  RotateCwIcon,
  ScrollTextIcon,
  WorkflowIcon,
} from "lucide-react";
import { AgentReloadBanner } from "@/components/AgentReloadBanner";
import { DetailSkeleton } from "@/components/DetailSkeleton";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  useWorkspaceActions,
  useWorkspaceState,
  WorkspaceOverlays,
  WorkspaceProvider,
} from "@/context/WorkspaceContext";
import { cn } from "@/lib/utils";

const navItems = [
  {
    to: "/",
    label: "Board",
    icon: KanbanSquareIcon,
    match: (path: string) => path === "/" || path.startsWith("/tickets/"),
  },
  { to: "/activity", label: "Activity", icon: HistoryIcon, match: (path: string) => path === "/activity" },
  {
    to: "/instructions",
    label: "Instructions",
    icon: ScrollTextIcon,
    match: (path: string) => path === "/instructions",
  },
  {
    to: "/skills",
    label: "Skills",
    icon: BlocksIcon,
    match: (path: string) => path === "/skills" || path.startsWith("/skills/"),
  },
  {
    to: "/workflows",
    label: "Workflow Editor",
    icon: WorkflowIcon,
    match: (path: string) => path === "/workflows" || path.startsWith("/workflows/"),
  },
  {
    to: "/sdd/runs",
    label: "Workflow Runs",
    icon: ClipboardCheckIcon,
    match: (path: string) => path === "/sdd/runs" || path === "/sdd/reviews",
  },
  {
    to: "/sdd/knowledge",
    label: "Knowledge Graph",
    icon: NetworkIcon,
    match: (path: string) => path === "/sdd/knowledge",
  },
] as const;

function AppShellInner() {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const { error, refreshing, workspaceVersion } = useWorkspaceState();
  const { refreshAll, setError, openComposer } = useWorkspaceActions();
  const [navigationOpen, setNavigationOpen] = useState(false);

  function navigationLinks(orientation: "horizontal" | "vertical") {
    return navItems.map(({ to, label, icon: Icon, match }) => {
      const active = match(pathname);
      return (
        <Button
          key={to}
          variant={active ? "secondary" : "ghost"}
          size="sm"
          className={
            orientation === "horizontal"
              ? "shrink-0 whitespace-nowrap px-2.5 text-xs font-medium"
              : "w-full justify-start px-3"
          }
          aria-current={active ? "page" : undefined}
          onClick={() => {
            void navigate({ to });
            setNavigationOpen(false);
          }}
        >
          <Icon /> {label}
        </Button>
      );
    });
  }

  return (
    <div className="min-h-screen bg-background text-foreground [--app-bar-height:57px]">
      <header className="sticky top-0 z-30 h-[var(--app-bar-height)] border-b bg-background/80 backdrop-blur supports-[backdrop-filter]:bg-background/60">
        <div className="mx-auto flex h-full max-w-[1800px] items-center gap-2 px-4 sm:px-6">
          <button
            className="flex min-w-0 shrink-0 items-center gap-2.5 rounded-md text-left"
            type="button"
            onClick={() => void navigate({ to: "/" })}
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-linear-to-br from-violet-500 to-fuchsia-500 text-white shadow-sm shadow-violet-500/30">
              <KanbanSquareIcon className="size-4" />
            </span>
            <span className="min-w-0 max-sm:hidden">
              <span className="block truncate text-sm font-semibold leading-tight">SDD Space</span>
              <span className="block truncate text-[11px] leading-tight text-muted-foreground max-xl:hidden">
                Agent tickets · plans · trace
              </span>
            </span>
          </button>
          <Sheet open={navigationOpen} onOpenChange={setNavigationOpen}>
            <SheetTrigger asChild>
              <Button className="lg:hidden" variant="ghost" size="icon" aria-label="Open navigation">
                <MenuIcon />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-[min(18rem,85vw)]" aria-describedby={undefined}>
              <SheetHeader>
                <SheetTitle>SDD Space</SheetTitle>
              </SheetHeader>
              <nav aria-label="Workspace navigation" className="grid content-start gap-1 overflow-auto px-3 pb-4">
                {navigationLinks("vertical")}
              </nav>
            </SheetContent>
          </Sheet>
          <nav
            aria-label="Workspace navigation"
            className="hidden min-w-0 flex-1 items-center gap-1 overflow-x-auto px-2 lg:flex"
          >
            {navigationLinks("horizontal")}
          </nav>
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Refresh"
                  onClick={() => void refreshAll()}
                  disabled={refreshing}
                >
                  <RotateCwIcon className={cn(refreshing && "animate-spin")} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Refresh</TooltipContent>
            </Tooltip>
            <ThemeToggle />
            <Button size="sm" className="ml-1" onClick={openComposer}>
              <PlusIcon /> <span className="max-sm:hidden">New ticket</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full min-w-0 px-4 pt-5 pb-10 sm:px-6" style={{ maxWidth: 1800 }}>
        {error ? (
          <div
            className="mb-4 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
            role="alert"
          >
            <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 break-words">{error}</span>
            <button
              className="ml-auto text-xs underline-offset-2 hover:underline"
              type="button"
              onClick={() => setError(null)}
            >
              Dismiss
            </button>
          </div>
        ) : null}

        <AgentReloadBanner
          refreshKey={workspaceVersion}
          onOpenSkills={() => void navigate({ to: "/skills" })}
          onOpenWorkflows={() => void navigate({ to: "/workflows" })}
        />

        <Suspense fallback={<DetailSkeleton />}>
          <Outlet />
        </Suspense>
      </main>
      <WorkspaceOverlays />
    </div>
  );
}

export function AppShell() {
  return (
    <WorkspaceProvider>
      <AppShellInner />
    </WorkspaceProvider>
  );
}
