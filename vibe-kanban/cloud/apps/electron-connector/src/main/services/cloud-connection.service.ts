import { randomUUID } from 'node:crypto';
import { io } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import {
  DEVICE_CHANNELS,
  PROTOCOL_VERSION,
  redact,
  toTimestamp,
} from '@vibe-kanban-cloud/contracts';
import type {
  AgentCancelPayload,
  AgentInputPayload,
  AgentStartPayload,
  CloudWelcome,
  CommandEnvelope,
  DeviceEvent,
  EventAcknowledgement,
  EventKind,
  EventPayloadMap,
  ProtocolError,
  SessionChallenge,
} from '@vibe-kanban-cloud/contracts';
import { CONNECTOR_CAPABILITIES } from '../types/connector.type';
import type { DeviceIdentity } from '../types/connector.type';
import type { CommandValidatorService } from './command-validator.service';
import type { DeviceIdentityService } from './device-identity.service';
import type { ExecutionTargetService } from './execution-target.service';
import type { LocalCacheService } from './local-cache.service';
import type { WorkspaceRegistryService } from './workspace-registry.service';
import type { ConnectionStatus, ConfirmationRequest, LogEntry } from '../../shared/ipc';

const FLUSH_INTERVAL_MS = 750;

export type ConnectionHooks = {
  onStatus(status: ConnectionStatus, error?: string): void;
  onLog(entry: LogEntry): void;
  /** Asks the person at the keyboard. Resolving false refuses the command with `permission_denied`. */
  requestConfirmation(request: ConfirmationRequest): Promise<boolean>;
};

/**
 * The outbound link.
 *
 * Everything here is written on the assumption that the connection will drop at the worst possible moment.
 * A command is stored before it is acknowledged, an event is stored before it is sent, and nothing is
 * forgotten until the cloud says it has it. That is what lets the reconnect path be simple: say what you
 * already have, ask for the rest.
 */
export class CloudConnectionService {
  private socket: Socket | null = null;

  private flushTimer: NodeJS.Timeout | null = null;

  private heartbeatTimer: NodeJS.Timeout | null = null;

  private welcome: CloudWelcome | null = null;

  constructor(
    private readonly identityService: DeviceIdentityService,
    private readonly workspaces: WorkspaceRegistryService,
    private readonly cache: LocalCacheService,
    private readonly validator: CommandValidatorService,
    private readonly execution: ExecutionTargetService,
    private readonly hooks: ConnectionHooks,
  ) {}

  get connected(): boolean {
    return this.socket?.connected === true && this.welcome !== null;
  }

  connect(): void {
    const identity = this.identityService.current();

    if (!identity) {
      this.hooks.onStatus('signed-out');

      return;
    }

    this.disconnect();
    this.hooks.onStatus('connecting');

    const socket = io(`${identity.cloudUrl}/devices`, {
      auth: { deviceToken: identity.deviceToken },
      transports: ['websocket'],
      // Reconnection is the normal state of a laptop, not an error path. The backoff is capped so a machine
      // that wakes up after hours is back within seconds rather than minutes.
      reconnection: true,
      reconnectionDelay: 1_000,
      reconnectionDelayMax: 30_000,
      randomizationFactor: 0.5,
    });

    socket.on('connect', () => {
      this.hooks.onLog({ at: toTimestamp(), level: 'info', message: 'connected; awaiting challenge' });
    });

    socket.on(DEVICE_CHANNELS.challenge, (challenge: SessionChallenge) => {
      this.sendHello(socket, identity, challenge);
    });

    socket.on(DEVICE_CHANNELS.welcome, (welcome: CloudWelcome) => {
      this.welcome = welcome;
      this.hooks.onStatus('online');
      this.hooks.onLog({
        at: toTimestamp(),
        level: 'info',
        message: `session established; ${welcome.pendingCommandIds.length} command(s) pending`,
      });
      this.startTimers(welcome.heartbeatIntervalMs);
      void this.flush();
    });

    socket.on(DEVICE_CHANNELS.command, (message: { command: CommandEnvelope }) => {
      void this.handleCommand(message?.command, identity);
    });

    socket.on(DEVICE_CHANNELS.eventAck, (acknowledgement: EventAcknowledgement) => {
      this.handleEventAck(acknowledgement);
    });

    socket.on('session.error', (error: ProtocolError) => {
      this.hooks.onStatus('error', error?.message ?? 'the cloud refused the session');
      this.hooks.onLog({
        at: toTimestamp(),
        level: 'error',
        message: `session refused: ${error?.code ?? 'unknown'} ${error?.message ?? ''}`,
      });
    });

    socket.on('disconnect', (reason: string) => {
      this.welcome = null;
      this.stopTimers();
      this.hooks.onStatus('offline');
      this.hooks.onLog({ at: toTimestamp(), level: 'warn', message: `disconnected: ${reason}` });
    });

    socket.on('connect_error', (error: Error) => {
      this.hooks.onStatus('offline', error.message);
    });

    this.socket = socket;
  }

  disconnect(): void {
    this.stopTimers();
    this.welcome = null;

    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
  }

  /**
   * The hello.
   *
   * It carries the resume state before it carries anything else: how far each run was acknowledged, which
   * commands are already held, which runs still have a live process. The cloud reconciles against that rather
   * than assuming a fresh start, which is what keeps a reconnect from duplicating work or losing a transcript.
   */
  private sendHello(socket: Socket, identity: DeviceIdentity, challenge: SessionChallenge): void {
    socket.emit(DEVICE_CHANNELS.hello, {
      protocolVersion: PROTOCOL_VERSION,
      deviceId: identity.deviceId,
      appVersion: process.env.npm_package_version ?? '0.1.0',
      platform: identity.platform,
      capabilities: CONNECTOR_CAPABILITIES,
      workspaces: this.workspaces.advertisements(),
      resume: {
        acknowledgedSequenceByRun: this.cache.acknowledgedSequenceByRun(),
        knownCommandIds: this.cache.knownCommandIds(),
        activeRunIds: this.execution.activeRunIds(),
      },
      challengeSignature: this.identityService.answerChallenge(challenge.nonce),
    });
  }

  private async handleCommand(raw: unknown, identity: DeviceIdentity): Promise<void> {
    const outcome = this.validator.validate(raw, identity, this.workspaces);

    if (!outcome.ok) {
      const commandId = (raw as CommandEnvelope | undefined)?.commandId;

      if (commandId) {
        this.acknowledge(commandId, 'rejected', outcome.error.code);
      }

      this.hooks.onLog({
        at: toTimestamp(),
        level: 'warn',
        message: `refused a command: ${outcome.error.code} ${outcome.error.message}`,
      });

      return;
    }

    const { command, workspace, needsConfirmation } = outcome;

    // Store before acknowledging. A crash between these two lines must redeliver, not disappear, and the
    // cloud's redelivery is only safe because what lands here is deduplicated by command id.
    const isNew = this.cache.recordCommand(command);
    this.acknowledge(command.commandId, 'received');

    if (!isNew) {
      this.hooks.onLog({
        at: toTimestamp(),
        level: 'info',
        message: `ignored a redelivered ${command.kind} for run ${command.runId}`,
      });

      return;
    }

    if (needsConfirmation) {
      const approved = await this.hooks.requestConfirmation({
        id: randomUUID(),
        runId: command.runId,
        workspaceName: workspace.displayName,
        summary: (command.payload as AgentStartPayload).prompt?.slice(0, 400) ?? command.kind,
        permission: `${command.permission.mode}, network ${command.permission.network}${
          command.permission.secrets ? ', secrets' : ''
        }`,
      });

      if (!approved) {
        this.cache.markCommandState(command.commandId, 'rejected');
        this.acknowledge(command.commandId, 'rejected', 'permission_denied');
        this.emitEvent(command.runId, command.commandId, 'run.error', {
          code: 'permission_denied',
          message: 'the person at this device declined the run',
          retryable: false,
        });

        return;
      }
    }

    this.acknowledge(command.commandId, 'accepted');
    this.cache.markCommandState(command.commandId, 'accepted');
    this.execute(command, workspace.workspaceId);
  }

  private execute(command: CommandEnvelope, workspaceId: string): void {
    const workspace = this.workspaces.find(workspaceId);

    if (!workspace) {
      return;
    }

    try {
      switch (command.kind) {
        case 'agent.start':
        case 'agent.resume': {
          this.cache.markRunActive(command.runId);
          this.execution.start(
            command.runId,
            command.commandId,
            workspace,
            command.permission,
            command.payload as AgentStartPayload,
          );
          break;
        }
        case 'agent.input': {
          const payload = command.payload as AgentInputPayload;

          if (!this.execution.input(command.runId, payload.text)) {
            this.emitEvent(command.runId, command.commandId, 'run.error', {
              code: 'runtime_interrupted',
              message: 'there is no running process to answer',
              retryable: false,
            });
          }

          break;
        }
        case 'agent.cancel': {
          const payload = command.payload as AgentCancelPayload;
          this.execution.cancel(command.runId, payload.force);
          this.cache.markRunFinished(command.runId);
          break;
        }
        default:
          break;
      }

      this.cache.markCommandState(command.commandId, 'settled');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.cache.markCommandState(command.commandId, 'settled');
      this.emitEvent(command.runId, command.commandId, 'run.error', {
        code: 'workspace_invalid',
        message,
        retryable: false,
      });
    }
  }

  /**
   * Records an event locally, then lets the flush loop send it.
   *
   * Nothing emits straight to the socket. Going through the outbox means an event produced while the link is
   * down is indistinguishable from one produced while it is up, which removes a whole class of "only breaks
   * offline" bugs.
   */
  emitEvent<Kind extends EventKind>(
    runId: string,
    commandId: string | null,
    kind: Kind,
    payload: EventPayloadMap[Kind],
  ): void {
    this.cache.appendEvent({
      protocolVersion: PROTOCOL_VERSION,
      eventId: randomUUID(),
      runId,
      commandId,
      at: toTimestamp(),
      kind,
      payload: redact(payload),
    } as Omit<DeviceEvent, 'localSequence'>);

    if (kind === 'run.completed' || kind === 'run.error') {
      this.cache.markRunFinished(runId);
    }
  }

  private async flush(): Promise<void> {
    if (!this.connected || !this.socket) {
      return;
    }

    const events = this.cache.unsentEvents();

    if (events.length === 0) {
      return;
    }

    this.socket.emit(DEVICE_CHANNELS.events, { events });
  }

  private handleEventAck(acknowledgement: EventAcknowledgement): void {
    if (!acknowledgement?.runId) {
      return;
    }

    this.cache.recordCloudAcknowledgement(acknowledgement.runId, acknowledgement.throughSequence);

    // The cloud acknowledges by its own sequence; the device prunes by its local one. Mapping between them
    // through the events still in the outbox avoids having to store the cloud's numbering per event.
    const pending = this.cache.unsentEvents(1_000).filter(
      (event) => event.runId === acknowledgement.runId,
    );
    const highestLocal = pending.reduce(
      (highest, event) => Math.max(highest, event.localSequence),
      0,
    );

    if (highestLocal > 0) {
      this.cache.acknowledgeEvents(acknowledgement.runId, highestLocal);
    }
  }

  private acknowledge(
    commandId: string,
    status: 'received' | 'accepted' | 'rejected',
    reason?: string,
  ): void {
    this.socket?.emit(DEVICE_CHANNELS.commandAck, {
      commandId,
      status,
      at: toTimestamp(),
      ...(reason ? { reason } : {}),
    });
  }

  private startTimers(heartbeatIntervalMs: number): void {
    this.stopTimers();
    this.flushTimer = setInterval(() => void this.flush(), FLUSH_INTERVAL_MS);
    this.heartbeatTimer = setInterval(() => {
      this.socket?.emit(DEVICE_CHANNELS.heartbeat, { at: toTimestamp() });
      this.cache.prune();
    }, Math.max(heartbeatIntervalMs, 5_000));
  }

  private stopTimers(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }

    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
}
