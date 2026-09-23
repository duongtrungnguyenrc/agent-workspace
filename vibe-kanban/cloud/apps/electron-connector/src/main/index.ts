import { app, BrowserWindow, dialog, ipcMain, session, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { PROTOCOL_VERSION } from '@vibe-kanban-cloud/contracts';
import { IPC_CHANNELS } from '../shared/ipc';
import type {
  ChooseWorkspaceRequest,
  ConfirmationRequest,
  ConfirmationResponse,
  ConnectionStatus,
  ConnectorState,
  EnrollRequest,
  LogEntry,
} from '../shared/ipc';
import { CloudConnectionService } from './services/cloud-connection.service';
import { CommandValidatorService } from './services/command-validator.service';
import { DeviceIdentityService } from './services/device-identity.service';
import { ExecutionTargetService } from './services/execution-target.service';
import { LocalCacheService } from './services/local-cache.service';
import { SecureStoreService } from './services/secure-store.service';
import { WorkspaceRegistryService } from './services/workspace-registry.service';

const APP_VERSION = '0.1.0';

let window: BrowserWindow | null = null;
let status: ConnectionStatus = 'signed-out';
let lastError: string | null = null;

let store: SecureStoreService;
let identityService: DeviceIdentityService;
let workspaces: WorkspaceRegistryService;
let cache: LocalCacheService;
let execution: ExecutionTargetService;
let connection: CloudConnectionService;

const pendingConfirmations = new Map<string, (approved: boolean) => void>();

const send = (channel: string, payload: unknown): void => {
  window?.webContents.send(channel, payload);
};

const currentState = (): ConnectorState => {
  const identity = identityService?.current() ?? null;

  return {
    status,
    cloudUrl: identity?.cloudUrl ?? '',
    deviceName: identity?.deviceName ?? null,
    deviceId: identity?.deviceId ?? null,
    organizationId: identity?.organizationId ?? null,
    appVersion: APP_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    lastError,
    pendingCommands: cache?.unsettledCommands().length ?? 0,
    unsentEvents: cache?.unsentEventCount() ?? 0,
    activeRuns: execution?.activeRunIds() ?? [],
    workspaces: workspaces?.summaries() ?? [],
  };
};

const publishState = (): void => {
  send(IPC_CHANNELS.stateChanged, currentState());
};

/**
 * Builds the window.
 *
 * Every option here is a restriction. The renderer gets no Node, no remote module, and no shared process with
 * anything else; it reaches the main process only through the preload bridge. That matters more in this
 * application than in most, because the main process holds a signing key, a device token, and the one mapping
 * from workspace identifiers to real directories.
 */
const createWindow = (): void => {
  window = new BrowserWindow({
    width: 1_040,
    height: 760,
    title: 'Vibe Kanban Connector',
    webPreferences: {
      preload: join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  // Anything that wants to leave the app goes to the real browser. A navigation inside the window would put
  // third-party content on the same origin as the page holding the bridge.
  window.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);

    return { action: 'deny' };
  });

  window.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      void shell.openExternal(url);
    }
  });

  void window.loadFile(join(__dirname, '..', 'renderer', 'index.html'));
  window.on('closed', () => {
    window = null;
  });
};

const applyContentSecurityPolicy = (): void => {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        ],
      },
    });
  });
};

const bootstrapServices = (): void => {
  store = new SecureStoreService();
  identityService = new DeviceIdentityService(store, APP_VERSION);
  workspaces = new WorkspaceRegistryService(store);
  cache = new LocalCacheService(
    join(app.getPath('userData'), 'cache', 'connector.sqlite'),
    store.cacheKey(),
  );

  execution = new ExecutionTargetService((runId, commandId, kind, payload) => {
    connection.emitEvent(runId, commandId, kind, payload);
    publishState();
  });

  connection = new CloudConnectionService(
    identityService,
    workspaces,
    cache,
    new CommandValidatorService(),
    execution,
    {
      onStatus: (next, error) => {
        status = next;
        lastError = error ?? null;
        publishState();
      },
      onLog: (entry: LogEntry) => send(IPC_CHANNELS.logAppended, entry),
      requestConfirmation: (request: ConfirmationRequest) =>
        new Promise<boolean>((resolve) => {
          pendingConfirmations.set(request.id, resolve);
          send(IPC_CHANNELS.confirmationRequested, request);

          // A prompt nobody answers must not hold a run open forever. Timing out as a refusal is the safe
          // default: the work simply does not happen.
          setTimeout(
            () => {
              if (pendingConfirmations.delete(request.id)) {
                resolve(false);
              }
            },
            5 * 60 * 1_000,
          ).unref();
        }),
    },
  );

  status = identityService.current() ? 'offline' : 'signed-out';
};

/**
 * The IPC surface.
 *
 * Each handler validates its own input, because the renderer is the untrusted side of this boundary even when
 * it is code from this repository. None of them returns a token, a key, or an absolute path.
 */
const registerIpc = (): void => {
  ipcMain.handle(IPC_CHANNELS.getState, () => currentState());

  ipcMain.handle(IPC_CHANNELS.enroll, async (_event, request: EnrollRequest) => {
    if (!request?.cloudUrl || !request.email || !request.organizationId) {
      throw new Error('a cloud URL, an account, and an organization are required');
    }

    await identityService.enroll(request);
    status = 'offline';
    lastError = null;
    connection.connect();
    publishState();

    return currentState();
  });

  ipcMain.handle(IPC_CHANNELS.signOut, () => {
    connection.disconnect();
    execution.shutdown();
    identityService.signOut();
    status = 'signed-out';
    publishState();

    return currentState();
  });

  ipcMain.handle(IPC_CHANNELS.chooseWorkspace, async (_event, request: ChooseWorkspaceRequest) => {
    if (!window) {
      throw new Error('the window is not open');
    }

    const picked = await dialog.showOpenDialog(window, {
      title: 'Choose the local directory for this workspace',
      properties: ['openDirectory'],
    });

    if (picked.canceled || !picked.filePaths[0]) {
      return currentState();
    }

    const root = picked.filePaths[0];
    const existing = workspaces.find(request.workspaceId);

    // Remapping a workspace identifier redirects every future command for it. The user is told exactly what
    // would change before anything is written.
    if (existing && existing.root !== root) {
      const answer = await dialog.showMessageBox(window, {
        type: 'warning',
        buttons: ['Remap', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        message: `Remap "${existing.displayName}"?`,
        detail: 'Commands for this workspace will run in the newly chosen directory instead.',
      });

      if (answer.response !== 0) {
        return currentState();
      }
    }

    workspaces.register(
      request.workspaceId,
      request.displayName || WorkspaceRegistryService.displayNameFor(root),
      root,
      true,
    );

    if (connection.connected) {
      // Reconnecting is the simplest correct way to re-advertise: the handshake is the only place the cloud
      // takes a device's workspace list, so there is one code path rather than two.
      connection.connect();
    }

    publishState();

    return currentState();
  });

  ipcMain.handle(IPC_CHANNELS.listWorkspaces, () => workspaces.summaries());

  ipcMain.handle(IPC_CHANNELS.removeWorkspace, (_event, workspaceId: string) => {
    workspaces.remove(String(workspaceId));
    publishState();

    return currentState();
  });

  ipcMain.handle(IPC_CHANNELS.connect, () => {
    connection.connect();

    return currentState();
  });

  ipcMain.handle(IPC_CHANNELS.disconnect, () => {
    connection.disconnect();
    status = identityService.current() ? 'offline' : 'signed-out';
    publishState();

    return currentState();
  });

  ipcMain.handle(IPC_CHANNELS.resolveConfirmation, (_event, response: ConfirmationResponse) => {
    const resolve = pendingConfirmations.get(response?.id ?? '');

    if (resolve) {
      pendingConfirmations.delete(response.id);
      resolve(Boolean(response.approved));
    }

    return currentState();
  });
};

// One connector per machine. A second instance would fight the first for the same device token and the same
// SQLite cache, and the cloud would see one device flapping between two sockets.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    window?.restore();
    window?.focus();
  });

  void app.whenReady().then(() => {
    applyContentSecurityPolicy();
    bootstrapServices();
    registerIpc();
    createWindow();

    if (identityService.current()) {
      connection.connect();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('before-quit', () => {
    connection?.disconnect();
    execution?.shutdown();
    cache?.close();
  });
}

export { currentState, randomUUID };
