import { Environment } from "@marcbachmann/cel-js";
import { z } from "zod";

const flags = z.strictObject({
  approvalAccepted: z.boolean(),
  changesRequested: z.boolean(),
  verificationPassed: z.boolean(),
  contextReady: z.boolean(),
  contextConflicted: z.boolean().default(false),
});

const names = new Set([...Object.keys(flags.shape), "true", "false"]);
const environment = new Environment({
  limits: { maxAstNodes: 64, maxDepth: 12, maxCallArguments: 0 },
});
for (const name of Object.keys(flags.shape))
  environment.registerVariable(name, "bool");

export function compileWorkflowCondition(expression: string) {
  if (
    !expression.length ||
    expression.length > 512 ||
    !/^[A-Za-z()&|!=\s]+$/.test(expression) ||
    (expression.match(/[A-Za-z]+/g) ?? []).some((name) => !names.has(name))
  ) {
    throw new Error("Use only workflow flags and boolean CEL operators");
  }
  const condition = environment.parse(expression);
  const validation = condition.check();
  if (!validation.valid || validation.type !== "bool") {
    throw new Error(
      "Workflow transition must be a valid boolean CEL expression",
    );
  }
  return (input: z.input<typeof flags>) =>
    condition(flags.parse(input)) === true;
}
