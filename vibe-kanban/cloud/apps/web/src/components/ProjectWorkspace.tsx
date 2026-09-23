import { useCallback, useEffect, useState } from 'react';
import { READ_ONLY_SCOPE } from '@vibe-kanban-cloud/contracts';
import type { PermissionScope } from '@vibe-kanban-cloud/contracts';
import { Button, Empty, Muted, Panel, Row } from './Primitives';
import { STATE_TONE } from '../lib/format';
import type { ApiClient } from '../lib/api-client';
import type { Approval, Device, Project, Run, Workspace } from '../types/api';

const WRITE_SCOPE: PermissionScope = { ...READ_ONLY_SCOPE, mode: 'workspace-write', approval: 'on-request' };

export const ProjectWorkspace = ({
  client,
  organizationId,
  project,
  onOpenRun,
}: {
  client: ApiClient;
  organizationId: string;
  project: Project;
  onOpenRun: (run: Run) => void;
}) => {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [prompt, setPrompt] = useState('Summarize the repository layout.');
  const [workspaceId, setWorkspaceId] = useState('');
  const [writeMode, setWriteMode] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [nextWorkspaces, nextDevices, nextRuns, nextApprovals] = await Promise.all([
      client.listWorkspaces(organizationId, project.id),
      client.listDevices(organizationId),
      client.listRuns(organizationId, project.id),
      client.listApprovals(organizationId, project.id),
    ]);

    setWorkspaces(nextWorkspaces);
    setDevices(nextDevices);
    setRuns(nextRuns);
    setApprovals(nextApprovals);
    setWorkspaceId((current) => current || nextWorkspaces[0]?.id || '');
  }, [client, organizationId, project.id]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const startRun = async () => {
    setError(null);

    try {
      // A write-capable run needs an approved plan. Raising one here keeps the console honest about the rule
      // rather than hiding it: the plan text is the prompt, and it is what the approval is bound to.
      const approvalId = writeMode
        ? (
            await client.decideApproval(
              organizationId,
              (await client.requestApproval(organizationId, project.id, prompt, WRITE_SCOPE)).id,
              'approved',
            )
          ).id
        : undefined;

      const run = await client.createRun(organizationId, project.id, {
        workspaceId,
        runtime: 'echo',
        prompt,
        permission: writeMode ? WRITE_SCOPE : READ_ONLY_SCOPE,
        ...(approvalId ? { approvalId } : {}),
      });

      await reload();
      onOpenRun(run);
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : String(startError));
    }
  };

  const onlineDevices = devices.filter((device) => device.state === 'online');

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel
        title="Start a run"
        action={<Muted>{onlineDevices.length} device(s) online</Muted>}
      >
        <label className="mb-3 block">
          <span className="mb-1 block text-xs text-[var(--color-muted)]">Workspace</span>
          <select
            value={workspaceId}
            onChange={(event) => setWorkspaceId(event.target.value)}
            className="w-full rounded-lg border border-[var(--color-line)] bg-[var(--color-surface)] px-3 py-2 text-sm"
          >
            {workspaces.length === 0 ? <option value="">No workspaces registered</option> : null}
            {workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>
                {workspace.displayName}
              </option>
            ))}
          </select>
        </label>
        <label className="mb-3 block">
          <span className="mb-1 block text-xs text-[var(--color-muted)]">Prompt</span>
          <textarea
            value={prompt}
            rows={4}
            onChange={(event) => setPrompt(event.target.value)}
            className="w-full rounded-lg border border-[var(--color-line)] bg-[var(--color-surface)] px-3 py-2 text-sm outline-none focus:border-[var(--color-accent)]"
          />
        </label>
        <label className="mb-3 flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={writeMode}
            onChange={(event) => setWriteMode(event.target.checked)}
          />
          Allow writing to the workspace
          <Muted>(raises an approval, and the device asks locally too)</Muted>
        </label>
        {error ? <p className="mb-2 text-xs text-rose-600">{error}</p> : null}
        <div className="flex justify-end">
          <Button variant="primary" onClick={() => void startRun()} disabled={!workspaceId}>
            Start
          </Button>
        </div>
      </Panel>

      <Panel
        title="Workspaces"
        action={
          <Button
            onClick={() => {
              const displayName = window.prompt('Workspace name');

              if (displayName) {
                void client
                  .createWorkspace(organizationId, project.id, displayName)
                  .then(() => reload());
              }
            }}
          >
            Register
          </Button>
        }
      >
        {workspaces.length === 0 ? (
          <Empty>
            Register a workspace here, then map it to a local directory in the connector using its ID.
          </Empty>
        ) : (
          workspaces.map((workspace) => (
            <Row key={workspace.id}>
              <div>
                <div className="text-sm">{workspace.displayName}</div>
                <Muted>{workspace.id}</Muted>
              </div>
              <Muted>{workspace.defaultBranch ?? '—'}</Muted>
            </Row>
          ))
        )}
      </Panel>

      <Panel title="Runs" action={<Button onClick={() => void reload()}>Refresh</Button>}>
        {runs.length === 0 ? (
          <Empty>No runs yet.</Empty>
        ) : (
          runs.map((run) => (
            <Row key={run.id}>
              <button type="button" className="text-left" onClick={() => onOpenRun(run)}>
                <div className="text-sm">{run.prompt.slice(0, 64)}</div>
                <Muted>
                  {run.runtime} · {run.createdAt.slice(0, 19).replace('T', ' ')}
                </Muted>
              </button>
              <span className={`text-xs font-medium ${STATE_TONE[run.state] ?? ''}`}>{run.state}</span>
            </Row>
          ))
        )}
      </Panel>

      <Panel title="Devices">
        {devices.length === 0 ? (
          <Empty>No devices enrolled. Run the Electron connector and enroll it against this organization.</Empty>
        ) : (
          devices.map((device) => (
            <Row key={device.id}>
              <div>
                <div className="text-sm">{device.name}</div>
                <Muted>
                  {device.platform} · v{device.appVersion}
                </Muted>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={`text-xs ${device.state === 'online' ? 'text-emerald-600' : 'text-[var(--color-muted)]'}`}
                >
                  {device.state}
                </span>
                {device.state !== 'revoked' ? (
                  <Button
                    variant="danger"
                    onClick={() =>
                      void client
                        .revokeDevice(organizationId, device.id, 'revoked from the console')
                        .then(() => reload())
                    }
                  >
                    Revoke
                  </Button>
                ) : null}
              </div>
            </Row>
          ))
        )}
      </Panel>

      <Panel title="Approvals">
        {approvals.length === 0 ? (
          <Empty>No plans have been submitted for approval.</Empty>
        ) : (
          approvals.slice(0, 10).map((approval) => (
            <Row key={approval.id}>
              <div>
                <div className="text-sm">{approval.planText.slice(0, 60)}</div>
                <Muted>{approval.planRevision.slice(0, 22)}…</Muted>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs">{approval.state}</span>
                {approval.state === 'pending' ? (
                  <Button
                    onClick={() =>
                      void client
                        .decideApproval(organizationId, approval.id, 'approved')
                        .then(() => reload())
                    }
                  >
                    Approve
                  </Button>
                ) : null}
              </div>
            </Row>
          ))
        )}
      </Panel>
    </div>
  );
};
