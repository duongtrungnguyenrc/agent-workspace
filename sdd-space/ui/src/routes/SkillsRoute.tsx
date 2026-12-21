import { useNavigate, useParams } from "@tanstack/react-router";
import { SkillDetailPage } from "@/components/SkillDetailPage";
import { SkillsPage } from "@/components/SkillsPage";
import { useWorkspaceActions, useWorkspaceState } from "@/context/WorkspaceContext";

export function SkillsListRoute() {
  const navigate = useNavigate();
  const { workspaceVersion } = useWorkspaceState();
  const { setError } = useWorkspaceActions();

  return (
    <SkillsPage
      refreshKey={workspaceVersion}
      onBack={() => void navigate({ to: "/" })}
      onOpen={(name) => void navigate({ to: "/skills/$skillName", params: { skillName: name } })}
      onError={setError}
    />
  );
}

export function SkillDetailRoute() {
  const { skillName } = useParams({ from: "/skills/$skillName" });
  const navigate = useNavigate();
  const { workspaceVersion } = useWorkspaceState();
  const { setError } = useWorkspaceActions();

  return (
    <SkillDetailPage
      name={skillName}
      refreshKey={workspaceVersion}
      onBack={() => void navigate({ to: "/skills" })}
      onOpenWorkflow={(name) =>
        name
          ? void navigate({ to: "/workflows/$workflowName", params: { workflowName: name } })
          : void navigate({ to: "/workflows" })
      }
      onError={setError}
    />
  );
}
