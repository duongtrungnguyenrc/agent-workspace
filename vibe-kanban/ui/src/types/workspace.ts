import type { TicketStatus } from "./kanban";

export type SkillRole = "core" | "plugin";
export type SkillAgent = "claude" | "codex";

export interface SkillFile {
  path: string;
  size: number;
  updated_at: string;
}

export interface SkillSummary {
  name: string;
  path: string;
  title: string;
  description: string;
  workflow: string | null;
  metadata: Record<string, string>;
  role: SkillRole;
  files: SkillFile[];
  links: Record<SkillAgent, boolean>;
  updated_at: string;
  hash: string;
  warnings: string[];
}

export interface SkillCollection {
  root: string;
  targets: Record<SkillAgent, boolean>;
  template: boolean;
  fingerprint: string;
  snapshot: Record<string, string>;
  skills: SkillSummary[];
}

export interface SkillDocument {
  path: string;
  content: string;
}

export interface SkillDetail extends SkillSummary {
  content: string;
  documents: SkillDocument[];
  targets: Record<SkillAgent, boolean>;
}

/** Where a skill came from, recorded in .marketplace.json next to its SKILL.md. */
export interface SkillProvenance {
  source: string;
  marketplace: string;
  url: string;
  entry: string;
  commit: string;
  installedAt: string;
}

export interface MarketplaceSource {
  id: string;
  url: string;
  name: string;
  ref: string | null;
  /** The folder inside the repository the skills live in, when the source names one. */
  path: string | null;
  addedAt: string;
  /** Whether the repository has already been cloned into the local cache. */
  cached: boolean;
}

export interface MarketplaceEntry {
  entry: string;
  name: string;
  description: string;
  workflow: string | null;
  files: number;
  installed: boolean;
  /** True when the installed skill of that name came from this marketplace. */
  from: boolean;
}

export interface MarketplaceListing extends MarketplaceSource {
  commit: string;
  entries: MarketplaceEntry[];
}

export interface MarketplaceCollection {
  sources: MarketplaceSource[];
  installed: { name: string; source: SkillProvenance }[];
}

export interface MarketplaceInstall {
  installed: string;
  from: string;
  entry: string;
  commit: string;
  files: number;
}

export type StageGate = "none" | "approval" | "local_review" | "ask_user";
export type NodeType = "stage" | "branch" | "workflow";

export interface NodePosition {
  x: number;
  y: number;
}

export interface WorkflowBranch {
  label: string;
  next: string;
}

export interface WorkflowNodeInput {
  key: string;
  title: string;
  type: NodeType;
  gate: StageGate;
  next: string | null;
  branches: WorkflowBranch[];
  /** Skills the agent must use in this stage. */
  skills: string[];
  /** For a `workflow` node: the workflow this stage runs. `next` decides whether control returns here. */
  workflow: string | null;
  instructions: string;
  position: NodePosition | null;
}

export interface WorkflowNode extends WorkflowNodeInput {
  order: number;
  reachable: boolean;
}

export interface WorkflowSettings {
  base_branch: string;
  implementation_scope: string;
}

export interface WorkflowInput {
  name: string;
  title: string;
  description: string;
  intro: string;
  default: boolean;
  settings: WorkflowSettings;
  start: string;
  nodes: WorkflowNodeInput[];
}

export interface WorkspaceRevision {
  id: number;
  kind: "workflow" | "skill";
  name: string;
  change: string;
  actor?: "user" | "file";
  summary: string;
  created_at: string;
}

export interface WorkflowDrift {
  ticket_id: number;
  title: string;
  status: TicketStatus;
  workflow_name: string | null;
  workflow_version: string | null;
  revisions: WorkspaceRevision[];
}

export interface Workflow extends WorkflowInput {
  source: "default" | "file";
  path: string;
  updated_at: string | null;
  version: string;
  nodes: WorkflowNode[];
  gates: { approval: boolean; local_review: boolean };
  /** The union of this workflow's gates and those of the workflows it hands off to. */
  effective_gates: { approval: boolean; local_review: boolean };
  calls: string[];
  warnings: string[];
  gate_options: StageGate[];
  end_key: string;
  rendered: string;
}

export interface WorkflowCollection {
  root: string;
  source: "default" | "file";
  default_workflow: string;
  workflows: Workflow[];
  drift: WorkflowDrift[];
}

export interface AgentReloadReminder {
  acknowledged_revision: number;
  latest_revision: number;
  needs_restart: boolean;
  skills: string[];
  workflows: string[];
  revisions: WorkspaceRevision[];
}

export interface WorkspaceStatus {
  reminder: AgentReloadReminder;
  drift: WorkflowDrift[];
}

export type InstructionName = "agents" | "projects";

export interface InstructionDocument {
  name: InstructionName;
  title: string;
  description: string;
  path: "AGENTS.md" | "PROJECTS.md";
  exists: boolean;
  content: string;
  hash: string;
  updated_at: string | null;
}

export interface InstructionCollection {
  root: string;
  instructions: InstructionDocument[];
}

export interface WorkspaceChangeEvent {
  kind: "skills" | "workflow" | "instructions";
  source: "api" | "fs";
  at: string;
}

export type MemberRole = "owner" | "editor" | "viewer";

/** A person in this workspace. The owner is whoever runs it; everyone else joined through an invite link. */
export interface WorkspaceMember {
  id: string;
  displayName: string;
  role: MemberRole;
  inviteId: string | null;
  /** Null when they can see the whole workspace; a ticket id when they were invited to one piece of it. */
  scopeTicketId: number | null;
  color: string;
  createdAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
}

export interface WorkspaceIdentity {
  member: WorkspaceMember | null;
  role: MemberRole;
  lanEnabled: boolean;
  /** How this browser reached the workspace. A remote session is its own thing, unrelated to who else is here. */
  connection?: {
    via: "local" | "lan" | "public";
    remote: boolean;
    host: string | null;
  };
}

/** Someone connected right now. Ephemeral: the server keeps this in memory and a restart clears it. */
export interface PresentMember {
  id: string;
  displayName: string;
  role: MemberRole;
  color: string;
  view: string;
  ticketId: number | null;
  sessionId: string | null;
  at: number;
  /** How many tabs this person has open. */
  connections: number;
}

/** Something waiting on one person: they were named, or a ticket was handed to them. */
export interface WorkspaceMention {
  id: string;
  memberId: string;
  kind: "mention" | "handoff";
  subjectType: string;
  subjectId: string;
  text: string;
  createdBy: string;
  createdAt: string;
  readAt: string | null;
  resolvedAt: string | null;
}

export interface WorkspaceInvite {
  id: string;
  label: string;
  role: Exclude<MemberRole, "owner">;
  createdAt: string;
  expiresAt: string | null;
  maxUses: number | null;
  uses: number;
  /** Set when the invite was made from a ticket: joining lands there and the ticket is waiting in their inbox. */
  ticketId: number | null;
  /** "ticket" hands over that ticket and the work under it; "workspace" hands over everything. */
  scope: "workspace" | "ticket";
  revokedAt: string | null;
  active: boolean;
  /** Present only in the response that created it: the token is never stored, so this is the only chance to copy it. */
  token?: string;
}

export type TunnelProviderId = "cloudflared" | "ngrok" | "tailscale" | "manual";

/** A public address for this workspace, published by a provider running on this machine. */
export interface TunnelState {
  provider: TunnelProviderId | null;
  status: "off" | "starting" | "live" | "failed";
  url: string | null;
  error: string | null;
  startedAt: string | null;
  available: TunnelProviderId[];
}

export interface TunnelSettings extends TunnelState {
  providers: {
    id: TunnelProviderId;
    label: string;
    installed: boolean;
    install: string;
    account: boolean;
    /** Whether this workspace can fetch it, and whether the copy in use is the one it fetched. */
    installable?: boolean;
    managed?: boolean;
    manual?: string;
    source?: string | null;
  }[];
  /** Sharing needs a workspace password first, because loopback stops granting ownership once it is on. */
  authConfigured: boolean;
}

/** Another Vibe Kanban seen on this network. Joining it still needs an invite from whoever runs it. */
export interface DiscoveredPeer {
  id: string;
  name: string;
  /** What to give somebody instead of an address, so an invitation survives this machine moving. */
  code: string;
  url: string;
  requiresInvite: boolean;
  address: string;
  firstSeen: string;
  lastSeen: string;
}

export interface DiscoverySettings {
  listening: boolean;
  advertising: string | null;
  peers: DiscoveredPeer[];
  name: string;
  /** This workspace's own identity code, which is what an invitation names rather than an address. */
  code: string;
  lanEnabled: boolean;
  /** Where this workspace answers on the local network, which needs no tunnel at all. */
  lanUrl: string | null;
  addresses: { name: string; address: string }[];
  enabled: boolean;
  /** Reaching this workspace from the network needs a password, which the first time means setting one. */
  authConfigured: boolean;
}

/** Another Vibe Kanban, on somebody else's machine, paired with this one. Both stay whole. */
export interface WorkspacePeer {
  id: string;
  name: string;
  url: string;
  direction: "invited" | "accepted";
  createdAt: string;
  lastPingAt: string | null;
  lastPongAt: string | null;
  revokedAt: string | null;
  online: boolean;
}

export interface PeerInvite {
  id: string;
  label: string;
  createdAt: string;
  expiresAt: string | null;
  usedAt: string | null;
  usedBy: string | null;
  revokedAt: string | null;
  active: boolean;
  /** Present only on the response that created it. */
  token?: string;
}

export interface PeerSettings {
  peers: WorkspacePeer[];
  invites: PeerInvite[];
  self: { name: string; url: string | null } | null;
}

/** Another workspace asked to take part of a ticket, or asking us to. */
/**
 * A link between this workspace and another about one ticket.
 *
 * Neither side can read anything of the other's workspace through it. What crosses is what the two sides
 * deliberately say about this one piece of work — which is what makes co-work different from letting somebody in.
 */
export interface TicketCowork {
  id: string;
  /** The ticket on THIS machine. Null on an invitation that has not been taken up yet. */
  ticketId: number | null;
  peerUrl: string;
  peerName: string;
  /** What they are called on the network, independent of where they are answering. */
  peerCode: string;
  direction: "sent" | "received";
  status: CoworkStatus;
  /** What this side was asked to take on, once the work was divided. */
  part: string;
  /** The same ticket as they know it — a different number on their machine. */
  remoteTicketId: number | null;
  /** `CODE#secret`, shown only on the side that minted it. */
  joinCode: string;
  title: string;
  /** True once both sides hold each other's secret, which is what makes the link usable. */
  live: boolean;
  /** Whether they have answered lately. A quiet link is not broken — it can simply be offered again. */
  online: boolean;
  lastPingAt: string | null;
  lastPongAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastSyncAt: string | null;
  /** The shared conversation, when it was asked for alongside the link. */
  messages?: CoworkMessage[];
  /** The work divided, when it was asked for alongside the link. */
  parts?: CoworkPart[];
  /** Their ticket's state as they last reported it — how far along, and whether their agent is running. */
  theirState: CoworkPeerState;
}

/** One piece of the work, belonging to one of the two workspaces by its code. */
export interface CoworkPart {
  id: string;
  coworkId: string;
  ownerCode: string;
  title: string;
  status: "todo" | "doing" | "blocked" | "review" | "done";
  progress: number;
  createdAt: string;
  updatedAt: string;
}

/** What a workspace says about its own half, taken from its ticket rather than typed by anybody. */
export interface CoworkPeerState {
  workspace?: string;
  code?: string;
  ticket?: string;
  status?: string;
  review?: string | null;
  progress?: number;
  agentRunning?: boolean;
  at?: string;
}

export type CoworkStatus =
  | "invited"
  | "accepted"
  | "declined"
  | "working"
  | "reviewing"
  | "done";

/** One turn in the shared conversation: somebody talking, an agent's turn, a part handed over, a review back. */
export interface CoworkMessage {
  id: string;
  coworkId: string;
  origin: "ours" | "theirs";
  kind: "note" | "agent" | "part" | "review" | "status";
  author: string;
  body: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface SecurityStatus {
  lanEnabled: boolean;
  /** True while this workspace has a public address, which requires everyone to sign in. */
  shared?: boolean;
  authenticationRequired: boolean;
  authenticated: boolean;
}

export interface CredentialMetadata {
  id: string;
  label: string;
  present: true;
  version: number;
  hint: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuthSession {
  id: string;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string;
  remoteAddress: string;
  userAgent: string;
}

export interface AuditEvent {
  id: number;
  action: string;
  status: string;
  actor: string;
  remote_address: string;
  detail: Record<string, unknown>;
  created_at: string;
}

export interface SecuritySettings {
  lanEnabled: boolean;
  bindHost: string;
  authConfigured: boolean;
  sessionTtlHours: number;
  allowedOrigins: string[];
  restartRequired: boolean;
  vault: {
    available: boolean;
    valid: boolean;
    error: string;
    source: "environment" | "file" | "missing";
    credentialCount: number;
  };
  credentials: CredentialMetadata[];
  sessions: AuthSession[];
  audit: AuditEvent[];
}

/** A model's answer about something in the workspace, kept as a card a person accepts or dismisses. */
export interface AssistSuggestion {
  id: string;
  kind: string;
  subjectType: string;
  subjectId: string;
  status: "open" | "accepted" | "dismissed" | "failed";
  title: string;
  body: string;
  payload: Record<string, any>;
  modelId: string;
  runId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowTelemetry {
  available: boolean;
  since: number;
  tickets: number;
  stages: Record<
    "intakeToApproval" | "approvalToStart" | "startToReview" | "reviewToClose",
    { medianHours: number; samples: number }
  >;
  localReview: { reviewed: number; bounced: number; bounceRate: number };
  nowBlocked: number;
  withOpenQuestions: number;
  workflows: Array<{ name: string; tickets: number }>;
}
