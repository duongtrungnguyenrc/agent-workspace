import { fail } from "../../cli/errors.mjs";
export function agentAssignmentEnvironment(env) {
  const ticket = env.SDD_AGENT_TICKET_ID;
  const token = env.SDD_ASSIGNMENT_TOKEN;
  if (ticket === undefined && token === undefined) return null;
  if (
    !/^[1-9]\d*$/.test(ticket ?? "") ||
    !Number.isSafeInteger(Number(ticket)) ||
    !/^[A-Za-z0-9_-]{43}$/.test(token ?? "")
  ) {
    fail("Managed agent integration requires a valid SDD_AGENT_TICKET_ID and SDD_ASSIGNMENT_TOKEN");
  }
  return { id: Number(ticket), token };
}
