/**
 * Identifier vocabulary shared by the cloud control plane and the Electron connector.
 *
 * Every cloud-facing identifier is opaque to the device, and every device-facing identifier is opaque to the cloud.
 * The one rule the whole trust boundary rests on lives here: a workspace crosses the wire as a `WorkspaceId`, never
 * as a filesystem path. The mapping from `WorkspaceId` to an absolute local directory exists only inside Electron.
 */
export type Id = string;

/** ISO-8601 instant with millisecond precision, always UTC. */
export type Timestamp = string;

export type OrganizationId = Id;
export type ProjectId = Id;
export type UserId = Id;
export type DeviceId = Id;
export type WorkspaceId = Id;
export type RunId = Id;
export type CommandId = Id;
export type EventId = Id;
export type ApprovalId = Id;
export type LeaseId = Id;

/** Who asked for the work. Every command, event, and audit record carries one. */
export type ActorContext = {
  organizationId: OrganizationId;
  projectId: ProjectId;
  userId: UserId;
};

/** Where the work must run. A command is refused unless the connected device matches both fields. */
export type CommandTarget = {
  deviceId: DeviceId;
  workspaceId: WorkspaceId;
};

/** Ties a browser request, a cloud command, a local process, and the events it produced into one traceable chain. */
export type CorrelationContext = {
  correlationId: Id;
  causationId?: Id;
};

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export const isTimestamp = (value: unknown): value is Timestamp =>
  typeof value === 'string' && ISO_INSTANT.test(value);

export const toTimestamp = (value: Date | number = Date.now()): Timestamp =>
  new Date(value).toISOString();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const isId = (value: unknown): value is Id =>
  typeof value === 'string' && UUID.test(value);
