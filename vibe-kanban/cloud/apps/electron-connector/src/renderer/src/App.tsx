import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  ConfirmationRequest,
  ConnectorState,
  LogEntry,
  WorkspaceSummary,
} from '../../shared/ipc';

const MAX_LOG_LINES = 200;

const statusLabel: Record<ConnectorState['status'], string> = {
  'signed-out': 'Not enrolled',
  offline: 'Offline',
  connecting: 'Connecting',
  online: 'Online',
  error: 'Error',
};

const EnrollForm = ({ onEnrolled }: { onEnrolled: (state: ConnectorState) => void }) => {
  const [cloudUrl, setCloudUrl] = useState('http://127.0.0.1:8090');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [organizationId, setOrganizationId] = useState('');
  const [deviceName, setDeviceName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);

    try {
      onEnrolled(
        await window.connector.enroll({
          cloudUrl,
          email,
          password,
          organizationId,
          deviceName: deviceName || 'This machine',
        }),
      );
    } catch (enrollError) {
      setError(enrollError instanceof Error ? enrollError.message : String(enrollError));
    } finally {
      // The password lives in this component's state for exactly as long as the request. Clearing it here
      // means a window left open does not keep it around.
      setPassword('');
      setBusy(false);
    }
  };

  return (
    <form className="panel" onSubmit={submit}>
      <h2>Enroll this device</h2>
      <label>
        <span>Cloud URL</span>
        <input value={cloudUrl} onChange={(event) => setCloudUrl(event.target.value)} required />
      </label>
      <label>
        <span>Email</span>
        <input
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          required
        />
      </label>
      <label>
        <span>Password</span>
        <input
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
        />
      </label>
      <label>
        <span>Organization ID</span>
        <input
          value={organizationId}
          onChange={(event) => setOrganizationId(event.target.value)}
          required
        />
      </label>
      <label>
        <span>Device name</span>
        <input
          value={deviceName}
          placeholder="This machine"
          onChange={(event) => setDeviceName(event.target.value)}
        />
      </label>
      {error ? <p className="muted" style={{ color: 'var(--error)' }}>{error}</p> : null}
      <div className="actions">
        <button className="primary" type="submit" disabled={busy}>
          {busy ? 'Enrolling…' : 'Enroll'}
        </button>
      </div>
      <p className="muted">
        The password is used once to sign in and is never stored. This device keeps a token and a keypair it
        generates locally; the cloud only ever receives the public half.
      </p>
    </form>
  );
};

const WorkspaceRow = ({
  workspace,
  onRemove,
  onRemap,
}: {
  workspace: WorkspaceSummary;
  onRemove: (workspaceId: string) => void;
  onRemap: (workspace: WorkspaceSummary) => void;
}) => (
  <div className="row">
    <div>
      <div>
        {workspace.displayName}
        {workspace.branch ? <span className="muted"> · {workspace.branch}</span> : null}
      </div>
      <div className="muted">{workspace.displayPath}</div>
      {workspace.problem ? (
        <div className="muted" style={{ color: 'var(--error)' }}>
          {workspace.problem}
        </div>
      ) : null}
    </div>
    <div style={{ display: 'flex', gap: 8 }}>
      <button type="button" onClick={() => onRemap(workspace)}>
        Remap
      </button>
      <button type="button" onClick={() => onRemove(workspace.workspaceId)}>
        Remove
      </button>
    </div>
  </div>
);

const ConfirmationDialog = ({
  request,
  onResolve,
}: {
  request: ConfirmationRequest;
  onResolve: (approved: boolean) => void;
}) => (
  <div className="confirm">
    <div className="panel">
      <h2>Allow this run on your machine?</h2>
      <div className="row">
        <span className="muted">Workspace</span>
        <span>{request.workspaceName}</span>
      </div>
      <div className="row">
        <span className="muted">Authority</span>
        <span>{request.permission}</span>
      </div>
      <p className="muted" style={{ marginTop: 12 }}>
        The plan was approved in the cloud. This step is your machine&apos;s own consent, and it is required
        because the run asks for more than read-only access.
      </p>
      <pre>{request.summary}</pre>
      <div className="actions">
        <button type="button" onClick={() => onResolve(false)}>
          Refuse
        </button>
        <button className="primary" type="button" onClick={() => onResolve(true)}>
          Allow
        </button>
      </div>
    </div>
  </div>
);

export const App = () => {
  const [state, setState] = useState<ConnectorState | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [confirmation, setConfirmation] = useState<ConfirmationRequest | null>(null);

  useEffect(() => {
    void window.connector.getState().then(setState);

    const offState = window.connector.onStateChanged(setState);
    const offConfirm = window.connector.onConfirmationRequested(setConfirmation);
    const offLog = window.connector.onLogAppended((entry) => {
      setLogs((previous) => [...previous, entry].slice(-MAX_LOG_LINES));
    });

    return () => {
      offState();
      offConfirm();
      offLog();
    };
  }, []);

  const resolveConfirmation = useCallback(
    (approved: boolean) => {
      if (!confirmation) {
        return;
      }

      void window.connector.resolveConfirmation({ id: confirmation.id, approved });
      setConfirmation(null);
    },
    [confirmation],
  );

  const addWorkspace = useCallback(async () => {
    const workspaceId = window.prompt('Cloud workspace ID');

    if (!workspaceId) {
      return;
    }

    setState(
      await window.connector.chooseWorkspace({
        workspaceId: workspaceId.trim(),
        displayName: window.prompt('Display name') ?? '',
      }),
    );
  }, []);

  if (!state) {
    return <div className="app">Loading…</div>;
  }

  return (
    <div className="app">
      <div className="panel">
        <div className="row">
          <span className="status">
            <span className={`dot ${state.status}`} />
            {statusLabel[state.status]}
          </span>
          <span className="muted">
            v{state.appVersion} · protocol {state.protocolVersion}
          </span>
        </div>
        {state.deviceName ? (
          <>
            <div className="row">
              <span className="muted">Device</span>
              <span>{state.deviceName}</span>
            </div>
            <div className="row">
              <span className="muted">Cloud</span>
              <span>{state.cloudUrl}</span>
            </div>
            <div className="row">
              <span className="muted">Queued locally</span>
              <span>
                {state.pendingCommands} command(s) · {state.unsentEvents} unsent event(s)
              </span>
            </div>
            <div className="row">
              <span className="muted">Active runs</span>
              <span>{state.activeRuns.length}</span>
            </div>
            <div className="actions">
              <button type="button" onClick={() => void window.connector.signOut()}>
                Sign out
              </button>
              {state.status === 'online' ? (
                <button type="button" onClick={() => void window.connector.disconnect()}>
                  Disconnect
                </button>
              ) : (
                <button className="primary" type="button" onClick={() => void window.connector.connect()}>
                  Connect
                </button>
              )}
            </div>
          </>
        ) : null}
        {state.lastError ? (
          <p className="muted" style={{ color: 'var(--error)' }}>
            {state.lastError}
          </p>
        ) : null}
      </div>

      {state.status === 'signed-out' ? <EnrollForm onEnrolled={setState} /> : null}

      {state.status !== 'signed-out' ? (
        <div className="panel">
          <h2>Workspaces</h2>
          {state.workspaces.length === 0 ? (
            <p className="muted">
              No workspaces yet. Register one in the cloud console, then map it to a directory here.
            </p>
          ) : (
            state.workspaces.map((workspace) => (
              <WorkspaceRow
                key={workspace.workspaceId}
                workspace={workspace}
                onRemap={(target) =>
                  void window.connector
                    .chooseWorkspace({
                      workspaceId: target.workspaceId,
                      displayName: target.displayName,
                    })
                    .then(setState)
                }
                onRemove={(workspaceId) =>
                  void window.connector.removeWorkspace(workspaceId).then(setState)
                }
              />
            ))
          )}
          <div className="actions">
            <button className="primary" type="button" onClick={() => void addWorkspace()}>
              Map a workspace
            </button>
          </div>
        </div>
      ) : null}

      <div className="panel">
        <h2>Activity</h2>
        <div className="log">
          {logs.length === 0 ? (
            <span className="muted">Nothing yet.</span>
          ) : (
            logs.map((entry, index) => (
              <div key={`${entry.at}-${index}`} className={entry.level}>
                {entry.at.slice(11, 19)} {entry.message}
              </div>
            ))
          )}
        </div>
      </div>

      {confirmation ? (
        <ConfirmationDialog request={confirmation} onResolve={resolveConfirmation} />
      ) : null}
    </div>
  );
};
