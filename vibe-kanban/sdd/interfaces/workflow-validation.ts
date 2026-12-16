import { workflowValidationSchemas } from "../application/validate-workflow.ts";

export const workflowValidationPath = "/sdd/v0/workflows/validate";

export function workflowValidationInterfaces() {
  const { input, success, failure } = workflowValidationSchemas();
  const response = (
    description: string,
    schema: typeof success | typeof failure,
  ) => ({
    description,
    content: { "application/json": { schema } },
  });

  return {
    openapi: {
      openapi: "3.1.0",
      info: { title: "SDD local workflow validation", version: "0" },
      paths: {
        [`/api${workflowValidationPath}`]: {
          post: {
            operationId: "validateSddWorkflow",
            requestBody: {
              required: true,
              content: { "application/json": { schema: input } },
            },
            responses: {
              200: response("Workflow revision reference", success),
              400: response(
                "Malformed or invalid workflow definition",
                failure,
              ),
              413: response(
                "Workflow definition exceeds the body limit",
                failure,
              ),
            },
          },
        },
      },
    },
    mcpTool: {
      name: "sdd_validate_workflow",
      description:
        "Validate an SDD workflow definition and return its revision reference.",
      inputSchema: input,
    },
  };
}
