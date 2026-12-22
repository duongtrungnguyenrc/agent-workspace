import { useNavigate, useParams } from "@tanstack/react-router";
import { WorkflowPage } from "@/components/WorkflowPage";
import { useWorkspaceActions, useWorkspaceState } from "@/context/WorkspaceContext";

export function WorkflowRoute() {
  const params = useParams({ strict: false }) as { workflowName?: string };
  const navigate = useNavigate();
  const { workspaceVersion } = useWorkspaceState();
  const { setError } = useWorkspaceActions();

  return (
    <WorkflowPage
      name={params.workflowName ?? null}
      refreshKey={workspaceVersion}
      onBack={() => void navigate({ to: "/" })}
      onSelectWorkflow={(name) =>
        name
          ? void navigate({ to: "/workflows/$workflowName", params: { workflowName: name } })
          : void navigate({ to: "/workflows" })
      }
      onOpenTicket={(id) => void navigate({ to: "/tickets/$ticketId", params: { ticketId: String(id) } })}
      onError={setError}
    />
  );
}
