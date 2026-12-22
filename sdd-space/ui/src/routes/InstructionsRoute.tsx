import { useNavigate } from "@tanstack/react-router";
import { InstructionsPage } from "@/components/InstructionsPage";
import { useWorkspaceActions, useWorkspaceState } from "@/context/WorkspaceContext";

export function InstructionsRoute() {
  const navigate = useNavigate();
  const { workspaceVersion } = useWorkspaceState();
  const { setError } = useWorkspaceActions();

  return (
    <InstructionsPage
      refreshKey={workspaceVersion}
      onBack={() => void navigate({ to: "/" })}
      onError={setError}
    />
  );
}
