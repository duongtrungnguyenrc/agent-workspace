import type { DatabaseSync } from "node:sqlite";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { recordAudit } from "../../server/security/audit.ts";
import { createCredentialVault } from "../../server/security/vault.ts";
import { SourceConnectorError } from "../application/source-connector.ts";
import { createLocalHumanCredentials } from "../persistence/local-human-credentials.ts";
import { createLocalProjectAuthority } from "../persistence/local-project-authority.ts";
import { createSourceImports } from "../persistence/source-imports.ts";
import { writeTransaction } from "../persistence/transaction.ts";
import { jiraSourceConfig, withJiraSource } from "./jira-mcp-source.ts";

type Session = { projectId: string; token: string };

function connectorPermission(db: DatabaseSync, session: Session) {
  const credentials = createLocalHumanCredentials(db);
  const authority = createLocalProjectAuthority(db);
  return () => {
    const actor = credentials.authenticate(session.token);
    if (
      !actor ||
      actor.projectId !== session.projectId ||
      !authority.authorize(actor.id, session.projectId, "connector.configure")
    )
      throw new Error(
        "Jira source management requires a current local project administrator session",
      );
    return actor;
  };
}

function jiraTarget(input: unknown, key: unknown) {
  const config = jiraSourceConfig.safeParse(input);
  if (
    !config.success ||
    typeof key !== "string" ||
    !/^[A-Z][A-Z0-9_]*-[0-9]+$/.test(key) ||
    key.length > 100
  )
    throw new Error(
      "Jira source management requires valid connection metadata and an issue key",
    );
  if (!key.startsWith(`${config.data.jiraProject}-`))
    throw new SourceConnectorError("not_found");
  return { config: config.data, key, provider: `jira-${config.data.cloudId}` };
}

export function restrictJiraIssue(
  db: DatabaseSync,
  session: Session,
  input: unknown,
  key: unknown,
) {
  const requireConnectorPermission = connectorPermission(db, session);
  const sources = createSourceImports(db);
  return writeTransaction(db, () => {
    const actor = requireConnectorPermission();
    const target = jiraTarget(input, key);
    const sourceId = sources.restrictImported(
      session.projectId,
      target.provider,
      target.key,
    );
    recordAudit(db, {
      action: "sdd.source.restricted",
      status: "succeeded",
      actor: actor.id,
      detail: { projectId: session.projectId, sourceId },
    });
    return { sourceId, availability: "restricted" as const };
  });
}

export async function syncJiraIssue(
  db: DatabaseSync,
  session: Session,
  input: unknown,
  key: unknown,
  options?: { fetch?: FetchLike; keyPath?: string },
) {
  const requireConnectorPermission = connectorPermission(db, session);
  requireConnectorPermission();
  const target = jiraTarget(input, key);
  const vault = createCredentialVault(db, { keyPath: options?.keyPath });
  const signal = AbortSignal.timeout(25_000);
  const sources = createSourceImports(db);
  const refresh = writeTransaction(db, () => {
    requireConnectorPermission();
    return sources.beginRefresh(session.projectId, target.provider, target.key);
  });
  function recordFailure(problem: SourceConnectorError): never {
    const recorded = writeTransaction(db, () => {
      requireConnectorPermission();
      return sources.failRefresh(refresh, problem);
    });
    throw recorded ? problem : new SourceConnectorError("superseded");
  }
  const item = await withJiraSource(
    target.config,
    vault,
    signal,
    async (connector) =>
      connector.normalize(await connector.fetch(target.key, signal)),
    options?.fetch,
  ).catch((error: unknown) =>
    recordFailure(
      error instanceof SourceConnectorError
        ? error
        : new SourceConnectorError("unauthorized"),
    ),
  );
  try {
    return sources.completeRefresh(refresh, item, requireConnectorPermission);
  } catch (error) {
    if (error instanceof SourceConnectorError && error.code !== "superseded")
      recordFailure(error);
    throw error;
  }
}
