#!/usr/bin/env node
import { parseArgs } from "./args.mjs";
import { agentAssignmentEnvironment } from "../sdd/runtime/assignment-environment.mjs";
import { runAgentNativeHook, nativeHarnesses } from "./agent-native-hook.mjs";
import { continuationDecision } from "./managed-action.mjs";
import { workspaceRoot } from "../workspace/paths.mjs";
import { workspaceDatabasePath } from "../workspace/storage.ts";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

// Dispatch unrelated tools without initializing the workspace or loading the application.
async function dispatch(args) {
  const binding = agentAssignmentEnvironment(process.env);
  const mode = process.env.SDD_AGENT_WORKFLOW;
  if (mode === "read-only" || (!binding && mode !== "work")) return args.harness === "antigravity" ? {} : undefined;
  let diagnostic;
  try {
    return await runAgentNativeHook(
      {
        open() {
          const path = workspaceDatabasePath(workspaceRoot);
          if (!existsSync(path)) throw new Error("Workspace database unavailable");
          const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
          diagnostic = new DatabaseSync(path);
          return diagnostic;
        },
        async dispatch(request) {
          const { dispatchManagedEvent, openHookDatabase } = await import("./hook-runtime.mjs");
          return dispatchManagedEvent(
            () => (diagnostic = openHookDatabase(workspaceDatabasePath(workspaceRoot))),
            request,
          );
        },
      },
      binding?.id,
      args,
    );
  } finally {
    diagnostic?.close();
  }
}

if (process.argv[2] === "agent-hooks" && process.argv[3] === "dispatch") {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args._.length !== 2 || !nativeHarnesses.includes(args.harness)) throw new Error("Invalid native hook dispatch");
    const output = await dispatch(args);
    if (output) console.log(JSON.stringify(output));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
} else if (process.argv[2] === "agent-hooks" && process.argv[3] === "decide") {
  // The shell command is only a carrier. Native preflight alone has the session identity.
  if (process.argv.length !== 6 || !continuationDecision.test(process.argv.slice(4).join(" "))) {
    console.error("Invalid native hook decision");
    process.exitCode = 2;
  } else console.log("Only a matching native hook can record this decision.");
} else await import("./workspace-main.mjs");
