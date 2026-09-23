import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '../shared/ipc';
import type {
  ChooseWorkspaceRequest,
  ConfirmationRequest,
  ConfirmationResponse,
  ConnectorState,
  EnrollRequest,
  LogEntry,
  WorkspaceSummary,
} from '../shared/ipc';

/**
 * The only door between the renderer and the rest of the machine.
 *
 * It is a fixed list of functions, not a generic `invoke` passthrough. That distinction is the whole point: a
 * renderer compromised by hostile content can call these seven things and nothing else — it cannot reach the
 * filesystem, the device key, the child processes, or an IPC channel that was never meant for it.
 */
const api = {
  getState: (): Promise<ConnectorState> => ipcRenderer.invoke(IPC_CHANNELS.getState),

  enroll: (request: EnrollRequest): Promise<ConnectorState> =>
    ipcRenderer.invoke(IPC_CHANNELS.enroll, request),

  signOut: (): Promise<ConnectorState> => ipcRenderer.invoke(IPC_CHANNELS.signOut),

  chooseWorkspace: (request: ChooseWorkspaceRequest): Promise<ConnectorState> =>
    ipcRenderer.invoke(IPC_CHANNELS.chooseWorkspace, request),

  listWorkspaces: (): Promise<WorkspaceSummary[]> =>
    ipcRenderer.invoke(IPC_CHANNELS.listWorkspaces),

  removeWorkspace: (workspaceId: string): Promise<ConnectorState> =>
    ipcRenderer.invoke(IPC_CHANNELS.removeWorkspace, workspaceId),

  connect: (): Promise<ConnectorState> => ipcRenderer.invoke(IPC_CHANNELS.connect),

  disconnect: (): Promise<ConnectorState> => ipcRenderer.invoke(IPC_CHANNELS.disconnect),

  resolveConfirmation: (response: ConfirmationResponse): Promise<ConnectorState> =>
    ipcRenderer.invoke(IPC_CHANNELS.resolveConfirmation, response),

  // Listeners hand back an unsubscribe function rather than exposing the emitter, so the renderer can never
  // remove a listener it did not add or enumerate the channels it was not given.
  onStateChanged: (listener: (state: ConnectorState) => void): (() => void) => {
    const handler = (_event: unknown, state: ConnectorState) => listener(state);
    ipcRenderer.on(IPC_CHANNELS.stateChanged, handler);

    return () => ipcRenderer.removeListener(IPC_CHANNELS.stateChanged, handler);
  },

  onConfirmationRequested: (listener: (request: ConfirmationRequest) => void): (() => void) => {
    const handler = (_event: unknown, request: ConfirmationRequest) => listener(request);
    ipcRenderer.on(IPC_CHANNELS.confirmationRequested, handler);

    return () => ipcRenderer.removeListener(IPC_CHANNELS.confirmationRequested, handler);
  },

  onLogAppended: (listener: (entry: LogEntry) => void): (() => void) => {
    const handler = (_event: unknown, entry: LogEntry) => listener(entry);
    ipcRenderer.on(IPC_CHANNELS.logAppended, handler);

    return () => ipcRenderer.removeListener(IPC_CHANNELS.logAppended, handler);
  },
};

contextBridge.exposeInMainWorld('connector', api);

export type ConnectorApi = typeof api;
