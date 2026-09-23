/**
 * Commands: the only way the cloud asks a device to do anything.
 *
 * A command is self-describing and self-limiting. It names its actor, its target device and workspace, the exact
 * authority it claims, the approval revision that granted that authority, and the instant it stops being valid. A
 * device that cannot verify all of those refuses it, which means a replayed or redirected command is inert rather
 * than dangerous.
 */
import type {
  ActorContext,
  ApprovalId,
  CommandId,
  CommandTarget,
  CorrelationContext,
  RunId,
  Timestamp,
} from '../identifiers';
import type { PermissionScope } from '../runtime/permissions';

export const COMMAND_KINDS = [
  'agent.start',
  'agent.input',
  'agent.cancel',
  'agent.resume',
  'workspace.inspect',
] as const;

export type CommandKind = (typeof COMMAND_KINDS)[number];

/** What the agent should be told to do, and with which local runtime. No absolute path appears here. */
export type AgentStartPayload = {
  runtime: 'codex' | 'claude-code' | 'echo';
  prompt: string;
  /** Workspace-relative instruction files the connector should load before the prompt. */
  instructionFiles: string[];
  skills: string[];
  workflow?: { name: string; stage: string };
  /** Opaque provider/model selection resolved by the cloud; the device passes it through, it does not interpret it. */
  route?: { providerId: string; modelId: string };
  /** Resume handle from a previous session on this device, when the run is continuing rather than starting. */
  resumeId?: string;
};

export type AgentInputPayload = {
  /** The `requestId` from the `input.requested` event this answers. */
  requestId: string;
  text: string;
};

export type AgentCancelPayload = {
  reason: string;
  /** When true the connector kills the child process rather than asking it to wind down. */
  force: boolean;
};

export type AgentResumePayload = {
  resumeId: string;
};

export type WorkspaceInspectPayload = {
  /** Workspace-relative globs. The connector rejects anything that escapes the mapped root. */
  include: string[];
  maxBytes: number;
};

export type CommandPayloadMap = {
  'agent.start': AgentStartPayload;
  'agent.input': AgentInputPayload;
  'agent.cancel': AgentCancelPayload;
  'agent.resume': AgentResumePayload;
  'workspace.inspect': WorkspaceInspectPayload;
};

/**
 * The plan a write-capable run was approved against.
 *
 * `revision` is the hash of the approved plan text. The device recomputes nothing, but the cloud refuses to
 * dispatch when the stored approval's revision no longer matches the current plan, so an edited plan cannot ride
 * an old approval into execution.
 */
export type ApprovalBinding = {
  approvalId: ApprovalId;
  planRevision: string;
  approvedBy: string;
  approvedAt: Timestamp;
};

export type CommandEnvelope<Kind extends CommandKind = CommandKind> = {
  protocolVersion: number;
  commandId: CommandId;
  /**
   * Stable across every retry of the same intent. The device stores it and answers a repeat with the original
   * outcome instead of starting a second process.
   */
  idempotencyKey: string;
  kind: Kind;
  runId: RunId;
  issuedAt: Timestamp;
  expiresAt: Timestamp;
  actor: ActorContext;
  target: CommandTarget;
  permission: PermissionScope;
  approval?: ApprovalBinding;
  correlation: CorrelationContext;
  payload: CommandPayloadMap[Kind];
  /** Base64 ed25519 signature over the canonical form of this envelope with `signature` removed. */
  signature: string;
};

/** A command as the cloud builds it, before it has been signed. */
export type UnsignedCommandEnvelope<Kind extends CommandKind = CommandKind> = Omit<
  CommandEnvelope<Kind>,
  'signature'
>;

export const isCommandKind = (value: unknown): value is CommandKind =>
  typeof value === 'string' && (COMMAND_KINDS as readonly string[]).includes(value);

/** `true` once `at` has passed the envelope's expiry. Clock skew is the caller's problem to bound. */
export const isCommandExpired = (
  command: Pick<CommandEnvelope, 'expiresAt'>,
  at: Date = new Date(),
): boolean => Date.parse(command.expiresAt) <= at.getTime();

/**
 * Commands that change a run's authority, so the connector must hold a local confirmation before running them.
 * Input and cancel inherit the authority the run already has and never widen it.
 */
export const commandCanEscalate = (kind: CommandKind): boolean =>
  kind === 'agent.start' || kind === 'agent.resume';
