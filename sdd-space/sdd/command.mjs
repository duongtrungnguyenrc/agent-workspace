#!/usr/bin/env node
import { configFile, workspaceDatabasePath } from "../workspace/storage.ts";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, readSync } from "node:fs";
import { maxSourceTextBytes } from "./contracts/sources.ts";
import { sourceChangeFilter } from "./contracts/source-changes.ts";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openDb } from "../cli/domain.mjs";
import { createLocalHumanCredentials } from "./persistence/local-human-credentials.ts";
import { id, revisionRef } from "./contracts/v0.ts";
import { initProject } from "./filesystem/init-project.ts";
import { discoverProjectRoot, loadProjectConfig } from "./filesystem/project-config.ts";
import { provisionLocalSession, provisionMemberSession, readLocalSession } from "./filesystem/local-session.ts";
import { createLocalHttpClient, LocalClientError } from "./interfaces/local-http-client.ts";

import { localApiSchema } from "./interfaces/local-api-schema.ts";
import { executeTddCycle } from "./filesystem/tdd-execution.ts";

const help = `Usage: sdd <command> [--root DIR] [--json]
  init [--project ID] [--name NAME]
  validate-config | api-schema
  bootstrap [--credential-file FILE]
  member-session --member NAME --role viewer|developer|approver --output FILE
  member-revoke --member NAME
  login | logout | status [--run ID] [--after SEQUENCE]
  sync | activate [--input FILE]
  work-item | draft | approve | run | traverse | retrieve --input FILE
  confirm-claim --input FILE
  confirm-decision-link --input FILE
  search --query TEXT
  diagnostics
  context | policy | review --run ID
  replay-context --run ID --input FILE
  policy-audit --run ID [--after SEQUENCE]
  source-import --input FILE [--source-file TEXT_FILE]
  source-inspect --input FILE
  changes [--filter all|reviewable|open|resolved] [--offset COUNT]
  change-attention
  notifications [--offset COUNT]
  ack-notification --input FILE
  conflict-feedback-report --input FILE
  review-change --change ID --input FILE
  jira-sync | jira-restrict --input CONNECTION.json --issue KEY
  verify --run ID --input FILE
  tdd-check --input FILE
  git-observe --input FILE
  git-prepare --run ID --input FILE
  git-commit-prepare --run ID --input FILE
  git-commit --run ID --input FILE
  git-deliver --run ID --input FILE
  waive-invariant --run ID --input FILE
  waiver-history --run ID [--offset COUNT]
  answer | conflict-feedback | cancel --run ID --input FILE

Online commands accept --server URL and --credential-file FILE.
The default server is http://127.0.0.1:8765.`;

const inputResources = {
  "conflict-feedback-report": "/conflict-feedback/report",
  "ack-notification": "/notifications/acknowledge",
  "confirm-claim": "/knowledge/claims/confirm",
  "confirm-decision-link": "/knowledge/decision-links/confirm",
  "work-item": "/work-items",
  "source-inspect": "/sources/inspect",
  traverse: "/knowledge/traverse",
  retrieve: "/knowledge/retrieve",
  draft: "/drafts",
  approve: "/drafts/approve",
  run: "/runs",
};
const commands = new Set([
  "init",
  "validate-config",
  "bootstrap",
  "member-session",
  "member-revoke",
  "login",
  "logout",
  "status",
  "diagnostics",
  "context",
  "review",
  "replay-context",
  "policy",
  "policy-audit",
  "search",
  "source-import",
  "jira-sync",
  "jira-restrict",
  "verify",
  "tdd-check",
  "git-observe",
  "git-prepare",
  "git-commit-prepare",
  "git-commit",
  "git-deliver",
  "changes",
  "change-attention",
  "notifications",
  "review-change",
  "waive-invariant",
  "waiver-history",
  "sync",
  "activate",
  ...Object.keys(inputResources),
  "answer",
  "conflict-feedback",
  "cancel",
]);

function show(data, json, status) {
  if (json || !status) {
    console.log(JSON.stringify(data, null, 2));
  } else if (data.valid) {
    console.log(`${data.project} config r${data.reference.revision} ${data.reference.contentHash}`);
  } else {
    for (const { file, line, column, path, message } of data.diagnostics) {
      const coordinate = line ? `:${line}:${column}` : "";
      console.error(`${file}${coordinate}${path.length ? ` (${path.join(".")})` : ""} ${message}`);
    }
  }
}

function configResult({ bundle, diagnostics }) {
  return bundle
    ? {
        valid: true,
        project: bundle.manifest.project.id,
        reference: bundle.ref,
        workflows: bundle.workflows.map(({ ref }) => ref),
      }
    : { valid: false, diagnostics };
}

function openWorkspace(root) {
  return openDb(workspaceDatabasePath(root));
}

function readInput(file) {
  if (!file) throw new Error("Use --input with a JSON file");
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error("Unable to read the JSON input file");
  }
}

function readSourceFile(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxSourceTextBytes)
      throw new Error("Use a regular UTF-8 source file up to 128 KiB");
    const buffer = Buffer.alloc(maxSourceTextBytes + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = readSync(fd, buffer, size, buffer.length - size, null);
      if (count === 0) break;
      size += count;
    }
    if (size > maxSourceTextBytes) throw new Error("Source file exceeds 128 KiB");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, size));
  } finally {
    closeSync(fd);
  }
}

async function main(argv) {
  const [command, ...args] = argv;
  if (!command || command === "--help" || command === "-h") {
    console.log(help);
    return;
  }
  if (command === "api-schema") {
    show(localApiSchema(), true);
    return;
  }
  if (!commands.has(command)) throw new Error(help);
  const jiraCommand = command === "jira-sync" || command === "jira-restrict";

  const { values } = parseArgs({
    args,
    options: {
      root: { type: "string" },
      "source-file": { type: "string" },
      ...(["waiver-history", "changes"].includes(command) && {
        offset: { type: "string" },
      }),
      ...(command === "review-change" && { change: { type: "string" } }),
      ...(command === "changes" && { filter: { type: "string" } }),
      ...(jiraCommand && {
        issue: { type: "string" },
        input: { type: "string" },
      }),
      ...(["member-session", "member-revoke"].includes(command) && {
        member: { type: "string" },
      }),
      ...(command === "member-session" && {
        role: { type: "string" },
        output: { type: "string" },
      }),
      json: { type: "boolean" },
      ...(command === "init" && {
        project: { type: "string" },
        name: { type: "string" },
      }),
      ...(command !== "init" &&
        command !== "validate-config" && {
          "credential-file": { type: "string" },
        }),
      ...(!jiraCommand &&
        !["init", "validate-config", "bootstrap", "member-session", "member-revoke"].includes(command) && {
          server: { type: "string" },
          input: { type: "string" },
          run: { type: "string" },
          after: { type: "string" },
          query: { type: "string" },
        }),
    },
  });
  const start = resolve(values.root ?? process.cwd());
  if (command === "tdd-check") {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);
    try {
      show(await executeTddCycle(start, readInput(values.input), controller.signal), true);
    } finally {
      process.removeListener("SIGINT", cancel);
      process.removeListener("SIGTERM", cancel);
    }
    return;
  }
  if (command === "init" || command === "validate-config") {
    let result;
    try {
      const name = values.name ?? (basename(start) || "Local project");
      const projectId =
        values.project ??
        (basename(start)
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, "-")
          .replace(/^-+|-+$/g, "") ||
          "local-project");
      result =
        command === "init"
          ? initProject(start, { id: projectId, name }, (workspace) => openWorkspace(workspace).close())
          : loadProjectConfig(start);
    } catch (error) {
      const message =
        error?.code === "EEXIST"
          ? "An existing .sdd/ directory was left intact"
          : "Unable to initialize the local SDD workspace";
      result = { diagnostics: [{ file: ".sdd", path: [], message }] };
    }
    show(configResult(result), values.json, true);
    if (!result.bundle) process.exitCode = 2;
    return;
  }

  const root = discoverProjectRoot(start) ?? start;
  const workspaceKey = createHash("sha256").update(root).digest("hex");
  const credential = resolve(values["credential-file"] ?? configFile("sdd-sessions", `${workspaceKey}.json`));
  if (command === "bootstrap") {
    const config = loadProjectConfig(root);
    if (!config.bundle) {
      show(configResult(config), values.json, true);
      process.exitCode = 2;
      return;
    }
    mkdirSync(dirname(credential), { recursive: true, mode: 0o700 });
    const db = openWorkspace(root);
    try {
      const provisioned = provisionLocalSession(db, config.bundle.ref.id, credential);
      show({ ...provisioned, credentialFile: credential }, values.json);
    } catch (error) {
      throw new Error(
        error?.code === "EEXIST"
          ? "Credential file already exists; select a new file to renew"
          : "Unable to provision a local owner credential",
      );
    } finally {
      db.close();
    }
    return;
  }

  let session;
  try {
    session = readLocalSession(credential);
  } catch {
    throw new Error("Unable to read a private SDD credential file");
  }
  if (command === "member-session" || command === "member-revoke") {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(values.member ?? ""))
      throw new Error("Use --member with a lowercase local member name");
    const db = openWorkspace(root);
    try {
      if (command === "member-session") {
        if (!values.output || !["viewer", "developer", "approver"].includes(values.role))
          throw new Error("Use --role viewer, developer or approver and --output with a new credential path");
        const file = resolve(values.output);
        const issued = provisionMemberSession(db, session, values.member, values.role, file);
        show({ ...issued, credentialFile: file }, values.json);
      } else {
        show(createLocalHumanCredentials(db).revokeMemberSessions(session, values.member), values.json);
      }
    } finally {
      db.close();
    }
    return;
  }
  if (jiraCommand) {
    const { syncJiraIssue, restrictJiraIssue } = await import("./interfaces/jira-source-sync.ts");
    const db = openWorkspace(root);
    try {
      const input = readInput(values.input);
      const action = command === "jira-sync" ? syncJiraIssue : restrictJiraIssue;
      show(await action(db, session, input, values.issue), values.json);
    } finally {
      db.close();
    }
    return;
  }
  if (command === "verify") {
    const { verifyLocalRun } = await import("./interfaces/verify-local-run.ts");
    const db = openWorkspace(root);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);
    try {
      const result = await verifyLocalRun(db, root, session, values.run, readInput(values.input), controller.signal);
      if (controller.signal.aborted) throw new Error("Verification was cancelled");
      if (!result) throw new Error("The requested run has no available verification step");
      show(result, values.json);
    } finally {
      process.removeListener("SIGINT", cancel);
      process.removeListener("SIGTERM", cancel);
      db.close();
    }
    return;
  }
  if (command === "git-deliver") {
    const { deliverLocalRun } = await import("./interfaces/deliver-local-run.ts");
    const db = openWorkspace(root);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);
    try {
      const result = await deliverLocalRun(db, root, session, values.run, readInput(values.input), controller.signal);
      if (controller.signal.aborted) throw new Error("Local delivery was cancelled");
      show(result, values.json);
    } finally {
      process.removeListener("SIGINT", cancel);
      process.removeListener("SIGTERM", cancel);
      db.close();
    }
    return;
  }
  if (command === "git-commit-prepare" || command === "git-commit") {
    const { localGitCommits } = await import("./interfaces/local-git-commits.ts");
    const db = openWorkspace(root);
    try {
      const operations = localGitCommits(db, root, session);
      const runId = id.parse(values.run);
      const input = readInput(values.input);
      show(
        command === "git-commit-prepare" ? operations.prepare(runId, input) : operations.approve(runId, input),
        values.json,
      );
    } finally {
      db.close();
    }
    return;
  }
  if (command === "git-prepare") {
    const { prepareLocalWorktree } = await import("./interfaces/prepare-local-worktree.ts");
    const db = openWorkspace(root);
    try {
      show(prepareLocalWorktree(db, root, session, id.parse(values.run), readInput(values.input)), values.json);
    } finally {
      db.close();
    }
    return;
  }
  if (command === "git-observe") {
    const { observeLocalGit } = await import("./interfaces/observe-local-git.ts");
    const db = openWorkspace(root);
    try {
      show(observeLocalGit(db, root, session, readInput(values.input)), values.json);
    } finally {
      db.close();
    }
    return;
  }
  if (command === "waive-invariant" || command === "waiver-history") {
    const { localInvariantWaivers } = await import("./interfaces/local-invariant-waivers.ts");
    const db = openWorkspace(root);
    try {
      const waivers = localInvariantWaivers(db, session);
      const result =
        command === "waive-invariant"
          ? waivers.grant(root, values.run, readInput(values.input))
          : waivers.history(values.run, values.offset === undefined ? 0 : Number(values.offset));
      show(result, values.json);
    } finally {
      db.close();
    }
    return;
  }
  const call = createLocalHttpClient(values.server ?? "http://127.0.0.1:8765", session);
  let result;
  if (command === "sync" || (command === "activate" && !values.input)) {
    const config = loadProjectConfig(root);
    if (!config.bundle) {
      show(configResult(config), values.json, true);
      process.exitCode = 2;
      return;
    }
    if (command === "sync") {
      result = await call("POST", "/config/revisions", config.bundle);
    } else {
      const current = await call("GET");
      result = await call("POST", "/config/activate", {
        reference: config.bundle.ref,
        expected: revisionRef.parse(current.configuration),
      });
    }
  } else if (command === "changes") {
    const query = new URLSearchParams({
      offset: values.offset ?? "0",
      filter: sourceChangeFilter.parse(values.filter ?? "all"),
    });
    result = await call("GET", `/changes?${query}`);
  } else if (command === "notifications") {
    result = await call("GET", `/notifications?offset=${encodeURIComponent(values.offset ?? "0")}`);
  } else if (command === "change-attention") {
    result = await call("GET", "/changes/attention");
  } else if (command === "review-change") {
    const change = encodeURIComponent(id.parse(values.change));
    result = await call("POST", `/changes/${change}/resolve`, readInput(values.input));
  } else if (command === "diagnostics") {
    result = await call("GET", "/diagnostics");
  } else if (command === "replay-context") {
    const runId = encodeURIComponent(id.parse(values.run));
    result = await call("POST", `/runs/${runId}/context/replay`, readInput(values.input));
  } else if (command === "policy-audit") {
    const runId = encodeURIComponent(id.parse(values.run));
    const query = values.after === undefined ? "" : `?after=${encodeURIComponent(values.after)}`;
    result = await call("GET", `/runs/${runId}/policy/decisions${query}`);
  } else if (command === "context" || command === "policy" || command === "review") {
    result = await call("GET", `/runs/${encodeURIComponent(id.parse(values.run))}/${command}`);
  } else if (command === "source-import") {
    const input = readInput(values.input);
    if (values["source-file"]) {
      if (!input || typeof input !== "object" || Array.isArray(input) || "text" in input || "filename" in input)
        throw new Error("A source file requires JSON metadata containing the key and title");
      input.filename = basename(values["source-file"]);
      input.text = readSourceFile(values["source-file"]);
    }
    result = await call("POST", "/sources/import", input);
  } else if (command === "search") {
    if (!values.query) throw new Error("Use --query to search project knowledge");
    result = await call("GET", `/knowledge/entities?query=${encodeURIComponent(values.query)}`);
  } else if (command === "logout") {
    result = await call("POST", "/session/revoke");
  } else if (command === "activate") {
    result = await call("POST", "/config/activate", readInput(values.input));
  } else if (Object.hasOwn(inputResources, command)) {
    result = await call("POST", inputResources[command], readInput(values.input));
  } else if (command === "answer" || command === "conflict-feedback" || command === "cancel") {
    const runId = encodeURIComponent(id.parse(values.run));
    result = await call("POST", `/runs/${runId}/${command}`, readInput(values.input));
  } else {
    const run = values.run ? `/runs/${encodeURIComponent(id.parse(values.run))}` : "";
    const after = run && values.after ? `?after=${encodeURIComponent(values.after)}` : "";
    result = await call("GET", run + after);
  }
  show(result, values.json);
}

export async function runSddCli(argv) {
  try {
    await main(argv);
  } catch (error) {
    const failure =
      error instanceof LocalClientError
        ? error.detail
        : {
            code: "invalid_input",
            message: error instanceof Error ? error.message : "SDD command failed",
            correlationId: randomUUID(),
          };
    if (argv.includes("--json")) console.log(JSON.stringify({ error: failure }));
    else console.error(failure.message);
    process.exitCode = 2;
  }
}
