import { z } from "zod";

export const actorKind = z.enum(["human", "agent", "service", "runner"]);
export const projectRole = z.enum([
  "viewer",
  "developer",
  "approver",
  "project_admin",
  "space_admin",
]);
export const projectAction = z.enum([
  "project.read",
  "proposal.prepare",
  "ticket.approve",
  "knowledge.confirm",
  "policy.configure",
  "identity.manage",
  "connector.configure",
  "workflow.start",
  "workflow.execute",
  "evidence.verify",
  "invariant.waive",
  "delivery.approve",
]);

type Action = z.infer<typeof projectAction>;
type Role = z.infer<typeof projectRole>;
type ActorKind = z.infer<typeof actorKind>;

const rolePermissions: Record<Role, ReadonlySet<Action>> = {
  viewer: new Set(["project.read"]),
  developer: new Set(["project.read", "proposal.prepare", "workflow.start"]),
  approver: new Set([
    "project.read",
    "ticket.approve",
    "knowledge.confirm",
    "delivery.approve",
  ]),
  project_admin: new Set([
    "project.read",
    "policy.configure",
    "invariant.waive",
    "identity.manage",
    "connector.configure",
  ]),
  space_admin: new Set([
    "project.read",
    "policy.configure",
    "invariant.waive",
    "identity.manage",
    "connector.configure",
  ]),
};

const machinePermissions: Record<
  Exclude<ActorKind, "human">,
  ReadonlySet<Action>
> = {
  agent: new Set(["project.read", "proposal.prepare"]),
  service: new Set(["project.read"]),
  runner: new Set(["project.read", "workflow.execute", "evidence.verify"]),
};

export function humanMay(role: Role, action: Action) {
  return rolePermissions[role].has(action);
}

export function machineMay(kind: Exclude<ActorKind, "human">, action: Action) {
  return machinePermissions[kind].has(action);
}
