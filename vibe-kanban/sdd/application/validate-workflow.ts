import { randomUUID } from "node:crypto";
import { z } from "zod";
import { hashJson } from "./content-hash.ts";
import { errorEnvelope, revisionRef, workflow } from "../contracts/v0.ts";

const success = z.strictObject({
  valid: z.literal(true),
  reference: revisionRef,
});

const failure = z.strictObject({
  valid: z.literal(false),
  error: errorEnvelope,
});

export function invalidWorkflow(
  message: string,
  details?: z.infer<typeof errorEnvelope>["details"],
): z.infer<typeof failure> {
  return {
    valid: false,
    error: {
      code: "invalid_input",
      message,
      details,
      correlationId: randomUUID(),
    },
  };
}

export function validateWorkflow(
  input: unknown,
): z.infer<typeof success> | z.infer<typeof failure> {
  const result = workflow.safeParse(input);
  if (!result.success) {
    return invalidWorkflow(
      "Invalid workflow definition",
      result.error.issues.map(({ path, message }) => ({
        path: path.map((segment) =>
          typeof segment === "symbol" ? String(segment) : segment,
        ),
        message,
      })),
    );
  }
  const { id, revision } = result.data;
  const contentHash = hashJson(result.data);

  return { valid: true, reference: { id, revision, contentHash } };
}

export function validateWorkflowJson(input: string) {
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    return invalidWorkflow("Workflow definition must be valid JSON");
  }
  return validateWorkflow(value);
}

export function workflowValidationSchemas() {
  return {
    input: z.toJSONSchema(workflow, { io: "input" }),
    success: z.toJSONSchema(success),
    failure: z.toJSONSchema(failure),
  };
}
