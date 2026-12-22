import { readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { SddError } from "../cli/errors.mjs";
import { workspaceRoot } from "./paths.mjs";

export const workspaceConfigFile = "sdd-workspace.json";

const workspaceConfigSchema = z
  .object({
    baseBranch: z.string().trim().min(1),
    sources: z.array(z.string().trim().min(1)),
  })
  .passthrough();

export function readWorkspaceConfig(root = workspaceRoot) {
  const resolvedRoot = resolve(root);
  const configPath = join(resolvedRoot, workspaceConfigFile);
  let contents;
  try {
    contents = readFileSync(configPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") throw new SddError(`Workspace configuration not found: ${configPath}`);
    throw error;
  }

  let value;
  try {
    value = JSON.parse(contents);
  } catch (error) {
    if (error instanceof SyntaxError) throw new SddError(`Invalid JSON in workspace configuration: ${configPath}`);
    throw error;
  }

  const parsed = workspaceConfigSchema.safeParse(value);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new SddError(`Invalid workspace configuration at ${configPath}: ${details}`);
  }
  const invalidSource = parsed.data.sources.find((source) => {
    if (source.includes("*") || source.includes("?") || isAbsolute(source)) return true;
    const path = relative(resolvedRoot, resolve(resolvedRoot, source));
    return !path || path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path);
  });
  if (invalidSource) {
    throw new SddError(
      `Invalid workspace configuration at ${configPath}: sources must be workspace-relative directory paths without globs (${invalidSource})`,
    );
  }

  return {
    root: resolvedRoot,
    configFile: workspaceConfigFile,
    config: parsed.data,
  };
}
