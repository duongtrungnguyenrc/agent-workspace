import { z } from "zod";
import { knowledgeSearchInput } from "../contracts/knowledge.ts";
import { localProjectApi, localRoutes } from "../contracts/local-api.ts";
import { sourceChangeFilter } from "../contracts/source-changes.ts";
import { errorEnvelope, id } from "../contracts/v0.ts";

export function localApiSchema() {
  const sharedError = {
    description: "Structured local API error",
    content: {
      "application/json": {
        schema: z.toJSONSchema(z.strictObject({ error: errorEnvelope })),
      },
    },
  };
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [operationId, route] of Object.entries(localRoutes)) {
    const path = localProjectApi + route.path.replace(/:([A-Za-z]+)/g, "{$1}");
    const parameters: Array<Record<string, unknown>> = Array.from(
      route.path.matchAll(/:([A-Za-z]+)/g),
      ([, name]) => ({
        name,
        in: "path",
        required: true,
        schema: z.toJSONSchema(id),
      }),
    );
    if (operationId === "inspectRun" || operationId === "inspectPolicyAudit") {
      parameters.push({
        name: "after",
        in: "query",
        required: false,
        schema: { type: "integer", minimum: 0 },
      });
    }
    if (operationId === "reviewInbox" || operationId === "listSourceChanges") {
      parameters.push({
        name: "offset",
        in: "query",
        required: false,
        schema: { type: "integer", minimum: 0, maximum: 10_000 },
      });
    }
    if (operationId === "listSourceChanges") {
      parameters.push({
        name: "filter",
        in: "query",
        required: false,
        schema: z.toJSONSchema(sourceChangeFilter.default("all"), {
          io: "input",
        }),
      });
    }
    if (operationId === "searchKnowledge") {
      const schema = z.toJSONSchema(knowledgeSearchInput, { io: "input" });
      for (const [name, property] of Object.entries(schema.properties ?? {})) {
        parameters.push({
          name,
          in: "query",
          required: name === "query",
          schema: property,
        });
      }
    }
    paths[path] ??= {};
    paths[path][route.method] = {
      operationId,
      parameters,
      ...("body" in route && {
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: z.toJSONSchema(route.body, { io: "input" }),
            },
          },
        },
      }),
      responses: {
        200: {
          description: "Successful operation",
          content: {
            "application/json": { schema: z.toJSONSchema(route.output) },
          },
        },
        400: sharedError,
        401: sharedError,
        403: sharedError,
        404: sharedError,
        409: sharedError,
        413: sharedError,
        500: sharedError,
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "SDD local application API", version: "0" },
    security: [{ LocalBearer: [] }],
    components: {
      securitySchemes: { LocalBearer: { type: "http", scheme: "bearer" } },
    },
    paths,
  };
}
