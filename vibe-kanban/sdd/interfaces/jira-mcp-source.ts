import { hashJson } from "../application/content-hash.ts";
import { redactSensitiveValue } from "../../server/gateway/security.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  SourceConnectorError,
  type SourceConnector,
  type SourceConnection,
} from "../application/source-connector.ts";
import { id } from "../contracts/v0.ts";
import { sourceItemInput } from "../contracts/sources.ts";

const endpoint = new URL("https://mcp.atlassian.com/v2/mcp");
const tools = ["getJiraIssue", "searchJiraIssuesUsingJql"] as const;
type ReadTool = (typeof tools)[number];

const issueKey = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]*-[0-9]+$/)
  .max(100);
const jiraProject = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/);
const site = z.url().refine((value) => {
  const url = new URL(value);
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    url.hostname.endsWith(".atlassian.net") &&
    url.origin === value
  );
});
export const jiraSourceConfig = z.strictObject({
  id: id.max(95),
  credentialRef: id.max(100),
  cloudId: id.max(95),
  jiraProject,
  site,
  permissionScope: z.array(id.max(100)).max(100),
});

const jiraIssue = z.object({
  key: issueKey,
  fields: z.object({
    summary: z.string().trim().min(1).max(240),
    description: z.json().optional(),
    updated: z
      .string()
      .min(1)
      .max(240)
      .refine((value) => Number.isFinite(Date.parse(value))),
    status: z.object({ name: z.string() }).optional(),
    project: z.object({ key: jiraProject }),
    security: z.object({ id }).nullable().optional(),
    comment: z
      .object({
        comments: z
          .array(
            z.object({
              body: z.json(),
              visibility: z.json().optional(),
              updated: z.string().optional(),
            }),
          )
          .max(100),
      })
      .optional(),
    attachment: z
      .array(
        z.object({ filename: z.string(), mimeType: z.string().optional() }),
      )
      .max(100)
      .optional(),
  }),
});
const issuePage = z.object({
  issues: z.array(jiraIssue).max(50),
  nextPageToken: z.string().min(1).max(4096).optional(),
  isLast: z.boolean().optional(),
});
type Issue = z.output<typeof jiraIssue>;

type ReadCall = (
  tool: ReadTool,
  args: Record<string, string | number | string[]>,
  signal: AbortSignal,
) => Promise<unknown>;

const toolError = z.object({
  status: z.number().int().optional(),
  statusCode: z.number().int().optional(),
});

const fields = [
  "summary",
  "description",
  "updated",
  "status",
  "project",
  "comment",
  "attachment",
  "security",
];
function parsePayload<T>(schema: z.ZodType<T>, value: unknown) {
  const result = schema.safeParse(value);
  if (!result.success) throw new SourceConnectorError("invalid_response");
  return result.data;
}

function toolPayload(result: z.output<typeof CallToolResultSchema>) {
  if (result.structuredContent) return result.structuredContent;
  const text = result.content.filter((item) => item.type === "text");
  if (text.length === 1) {
    try {
      return JSON.parse(text[0].text) as unknown;
    } catch {
      return undefined;
    }
  }
}

export function createJiraSourceConnector(
  input: z.input<typeof jiraSourceConfig>,
  call: ReadCall,
): SourceConnector<Issue> {
  const config = jiraSourceConfig.parse(input);
  function enforceProject(issue: Issue) {
    if (
      issue.fields.project.key !== config.jiraProject ||
      !issue.key.startsWith(`${config.jiraProject}-`)
    )
      throw new SourceConnectorError("invalid_response");
    return issue;
  }

  async function search(
    query: string,
    cursor: string | undefined,
    signal: AbortSignal,
  ) {
    const jql = `project = "${config.jiraProject}" ${query}`;
    const result = parsePayload(
      issuePage,
      await call(
        "searchJiraIssuesUsingJql",
        {
          cloudId: config.cloudId,
          jql,
          maxResults: 25,
          fields,
          ...(cursor && { nextPageToken: cursor }),
        },
        signal,
      ),
    );
    return {
      items: result.issues.map(enforceProject),
      nextCursor: result.isLast ? undefined : result.nextPageToken,
    };
  }

  return {
    async fetch(input, signal) {
      const key = issueKey.parse(input);
      if (!key.startsWith(`${config.jiraProject}-`))
        throw new SourceConnectorError("not_found");
      const issue = enforceProject(
        parsePayload(
          jiraIssue,
          await call(
            "getJiraIssue",
            {
              cloudId: config.cloudId,
              issueIdOrKey: key,
              fields,
            },
            signal,
          ),
        ),
      );
      if (issue.key !== key) throw new SourceConnectorError("invalid_response");
      return issue;
    },
    search(query, cursor, signal) {
      const terms = query.trim().match(/[\p{L}\p{N}_-]+/gu) ?? [];
      if (terms.length === 0)
        throw new SourceConnectorError("invalid_response");
      const plainText = terms.join(" ").slice(0, 160);
      return search(
        `AND text ~ "${plainText}" ORDER BY updated DESC, key ASC`,
        cursor,
        signal,
      );
    },
    async listChanges(cursor, signal) {
      const page = await search(
        "ORDER BY updated DESC, key ASC",
        cursor,
        signal,
      );
      return {
        items: page.items.map((item) => ({
          key: item.key,
          operation: "updated" as const,
          upstreamRevision: item.fields.updated,
        })),
        nextCursor: page.nextCursor,
      };
    },
    normalize(input) {
      const item = enforceProject(parsePayload(jiraIssue, input));
      const { comment, ...fields } = item.fields;
      const permissions = [...config.permissionScope];
      if (fields.security) {
        permissions.push(
          `jira-security-${hashJson({ cloudId: config.cloudId, level: fields.security.id })}`,
        );
      }
      const normalized = {
        ...item,
        fields: {
          ...fields,
          ...(comment && {
            comment: {
              comments: comment.comments.filter(
                ({ visibility }) => visibility == null,
              ),
            },
          }),
        },
      };
      return sourceItemInput.parse({
        provider: `jira-${config.cloudId}`,
        externalKey: item.key,
        title: item.fields.summary,
        origin: "issue_tracker",
        locator: new URL(`/browse/${item.key}`, config.site).href,
        upstreamRevision: item.fields.updated,
        permissionScope: permissions,
        text: JSON.stringify(redactSensitiveValue(normalized)),
      });
    },
  };
}

type CredentialVault = {
  withCredential<T>(
    ref: string,
    action: (secret: string) => Promise<T>,
  ): Promise<T>;
};

export async function withJiraSource<T>(
  input: z.input<typeof jiraSourceConfig>,
  vault: CredentialVault,
  signal: AbortSignal,
  action: (
    connector: SourceConnector<Issue>,
    connection: SourceConnection,
  ) => Promise<T>,
  fetch?: FetchLike,
) {
  const config = jiraSourceConfig.parse(input);
  const connection = {
    id: config.id,
    provider: "jira",
    credentialRef: config.credentialRef,
    permissionScope: config.permissionScope,
  };
  return vault.withCredential(connection.credentialRef, async (key) => {
    const client = new Client({ name: "sdd-jira-source", version: "0.1.0" });
    const transport = new StreamableHTTPClientTransport(endpoint, {
      fetch,
      requestInit: {
        headers: { Authorization: `Bearer ${key}` },
        redirect: "error",
        signal,
      },
    });
    const timeout = 8_000;
    const options = { timeout, signal };
    const connectorError = (error: unknown) => {
      const status =
        error && typeof error === "object" && "code" in error
          ? error.code
          : undefined;
      if (status === 401 || status === 403)
        return new SourceConnectorError("unauthorized");
      if (status === 429) return new SourceConnectorError("rate_limited");
      return new SourceConnectorError("unavailable");
    };

    try {
      await client.connect(transport, options);
      const found = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const list = await client.listTools(
          cursor ? { cursor } : undefined,
          options,
        );
        for (const tool of list.tools) found.add(tool.name);
        cursor = list.nextCursor;
        if (tools.every((tool) => found.has(tool)) || !cursor) break;
      }
      if (!tools.every((tool) => found.has(tool)))
        throw new SourceConnectorError("invalid_response");

      const read: ReadCall = async (tool, args, requestSignal) => {
        const callSignal = AbortSignal.any([signal, requestSignal]);
        for (let attempt = 0; ; attempt++) {
          try {
            const response = await client.callTool(
              { name: tool, arguments: args },
              undefined,
              {
                timeout,
                signal: callSignal,
              },
            );
            const result = parsePayload(CallToolResultSchema, response);
            const payload = toolPayload(result);
            if (result.isError) {
              const error = toolError.safeParse(payload);
              if (error.success) {
                const { status, statusCode } = error.data;
                const code = statusCode ?? status;
                // An issue-tool result can report issue access separately from
                // HTTP failures of the MCP connection or session.
                if (
                  tool === "getJiraIssue" &&
                  (code === 403 || code === 404) &&
                  (status === undefined || status === code)
                )
                  throw new SourceConnectorError("restricted");
              }
              throw new SourceConnectorError("unavailable");
            }
            if (payload === undefined)
              throw new SourceConnectorError("invalid_response");
            return payload;
          } catch (error) {
            const problem =
              error instanceof SourceConnectorError
                ? error
                : connectorError(error);
            if (
              attempt > 0 ||
              callSignal.aborted ||
              !["rate_limited", "unavailable"].includes(problem.code)
            )
              throw problem;
            await delay(500, undefined, { signal: callSignal });
          }
        }
      };

      return await action(createJiraSourceConnector(config, read), connection);
    } catch (error) {
      throw error instanceof SourceConnectorError
        ? error
        : connectorError(error);
    } finally {
      await client.close().catch(() => undefined);
    }
  });
}
