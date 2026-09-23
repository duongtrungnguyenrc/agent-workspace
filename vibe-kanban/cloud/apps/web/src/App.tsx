import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiClient, apiBaseUrl } from './lib/api-client';
import { Button, Empty, Muted, Panel, Row } from './components/Primitives';
import { ProjectWorkspace } from './components/ProjectWorkspace';
import { RunDetail } from './components/RunDetail';
import { SignIn } from './components/SignIn';
import type { AuthSession, OrganizationSummary, Project, Run } from './types/api';

export const App = () => {
  const client = useMemo(() => new ApiClient(apiBaseUrl()), []);
  const [session, setSession] = useState<AuthSession | null>(client.currentSession);
  const [organizations, setOrganizations] = useState<OrganizationSummary[]>([]);
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState<Project | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadOrganizations = useCallback(async () => {
    try {
      const next = await client.listOrganizations();
      setOrganizations(next);
      setOrganizationId((current) => current ?? next[0]?.id ?? null);
    } catch (loadError) {
      // A stored session whose refresh token has expired lands here. Signing out is the honest recovery.
      setSession(null);
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    }
  }, [client]);

  useEffect(() => {
    if (session) {
      void loadOrganizations();
    }
  }, [session, loadOrganizations]);

  useEffect(() => {
    if (!organizationId) {
      setProjects([]);

      return;
    }

    void client.listProjects(organizationId).then((next) => {
      setProjects(next);
      setProject((current) =>
        current && next.some((entry) => entry.id === current.id) ? current : (next[0] ?? null),
      );
    });
  }, [client, organizationId]);

  if (!session) {
    return <SignIn client={client} onSignedIn={setSession} />;
  }

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4 p-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h1 className="text-base font-semibold">Vibe Kanban Cloud</h1>
          <select
            value={organizationId ?? ''}
            onChange={(event) => {
              setOrganizationId(event.target.value || null);
              setRun(null);
            }}
            className="rounded-lg border border-[var(--color-line)] bg-[var(--color-panel)] px-2 py-1 text-sm"
          >
            {organizations.length === 0 ? <option value="">No organizations</option> : null}
            {organizations.map((organization) => (
              <option key={organization.id} value={organization.id}>
                {organization.name} ({organization.role})
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-center gap-2">
          <Muted>{session.user.email}</Muted>
          <Button
            onClick={() => {
              client.logout();
              setSession(null);
            }}
          >
            Sign out
          </Button>
        </div>
      </header>

      {error ? <p className="text-xs text-rose-600">{error}</p> : null}

      {organizations.length === 0 ? (
        <Panel
          title="Create an organization"
          action={
            <Button
              variant="primary"
              onClick={() => {
                const name = window.prompt('Organization name');

                if (name) {
                  void client.createOrganization(name).then(() => loadOrganizations());
                }
              }}
            >
              Create
            </Button>
          }
        >
          <Empty>
            Everything else — projects, devices, workspaces, runs — belongs to an organization. Create one to
            begin.
          </Empty>
        </Panel>
      ) : null}

      {organizationId && !run ? (
        <Panel
          title="Projects"
          action={
            <Button
              onClick={() => {
                const name = window.prompt('Project name');

                if (name) {
                  void client
                    .createProject(organizationId, name)
                    .then((created) => setProjects((previous) => [...previous, created]));
                }
              }}
            >
              New project
            </Button>
          }
        >
          {projects.length === 0 ? (
            <Empty>No projects yet.</Empty>
          ) : (
            projects.map((entry) => (
              <Row key={entry.id}>
                <button type="button" className="text-left" onClick={() => setProject(entry)}>
                  <div className="text-sm">{entry.name}</div>
                  <Muted>{entry.slug}</Muted>
                </button>
                {project?.id === entry.id ? <Muted>selected</Muted> : null}
              </Row>
            ))
          )}
        </Panel>
      ) : null}

      {organizationId && project && !run ? (
        <ProjectWorkspace
          client={client}
          organizationId={organizationId}
          project={project}
          onOpenRun={setRun}
        />
      ) : null}

      {organizationId && run ? (
        <RunDetail
          client={client}
          organizationId={organizationId}
          run={run}
          onBack={() => setRun(null)}
        />
      ) : null}
    </div>
  );
};
