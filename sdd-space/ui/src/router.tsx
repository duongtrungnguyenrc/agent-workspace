import { lazy } from "react";
import { createRootRoute, createRoute, createRouter, Link } from "@tanstack/react-router";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/ui/button";

const BoardRoute = lazy(() => import("@/routes/BoardRoute").then(({ BoardRoute }) => ({ default: BoardRoute })));
const TicketDetailRoute = lazy(() =>
  import("@/routes/TicketDetailRoute").then(({ TicketDetailRoute }) => ({ default: TicketDetailRoute })),
);
const RuntimeRoute = lazy(() => import("@/routes/RuntimeRoute"));
const ActivityRoute = lazy(() =>
  import("@/routes/ActivityRoute").then(({ ActivityRoute }) => ({ default: ActivityRoute })),
);
const InstructionsRoute = lazy(() =>
  import("@/routes/InstructionsRoute").then(({ InstructionsRoute }) => ({ default: InstructionsRoute })),
);
const SkillsListRoute = lazy(() =>
  import("@/routes/SkillsRoute").then(({ SkillsListRoute }) => ({ default: SkillsListRoute })),
);
const SkillDetailRoute = lazy(() =>
  import("@/routes/SkillsRoute").then(({ SkillDetailRoute }) => ({ default: SkillDetailRoute })),
);
const WorkflowRoute = lazy(() =>
  import("@/routes/WorkflowRoute").then(({ WorkflowRoute }) => ({ default: WorkflowRoute })),
);
const SddKnowledgeRoute = lazy(() =>
  import("@/routes/SddKnowledgeRoute").then(({ SddKnowledgeRoute }) => ({ default: SddKnowledgeRoute })),
);

const rootRoute = createRootRoute({
  component: AppShell,
  notFoundComponent: () => (
    <div className="grid justify-items-start gap-3 rounded-lg border bg-card p-6">
      <h1 className="text-lg font-semibold">Page not found</h1>
      <p className="text-sm text-muted-foreground">The requested workspace route does not exist.</p>
      <Button asChild size="sm">
        <Link to="/">Back to Board</Link>
      </Button>
    </div>
  ),
});

const boardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: BoardRoute,
});

const ticketDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/tickets/$ticketId",
  component: TicketDetailRoute,
});

const activityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/activity",
  component: ActivityRoute,
});

const instructionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/instructions",
  component: InstructionsRoute,
});

const skillsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/skills",
  component: SkillsListRoute,
});

const skillDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/skills/$skillName",
  component: SkillDetailRoute,
});

const workflowsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/workflows",
  component: WorkflowRoute,
});

const workflowDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/workflows/$workflowName",
  component: WorkflowRoute,
});

const sddKnowledgeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/sdd/knowledge",
  component: SddKnowledgeRoute,
});

const routeTree = rootRoute.addChildren([
  boardRoute,
  ticketDetailRoute,
  createRoute({ getParentRoute: () => rootRoute, path: "/runtime", component: RuntimeRoute }),
  activityRoute,
  instructionsRoute,
  skillsRoute,
  skillDetailRoute,
  workflowsRoute,
  workflowDetailRoute,
  sddKnowledgeRoute,
]);

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
