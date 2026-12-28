import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
const cli = resolve(process.argv[2] ?? "sdd-space/release/cli/sdd.mjs");
const dir = mkdtempSync(join(tmpdir(), "sdd-intercept-"));
const samples = [];
try {
  for (let i = 0; i < 5; i++)
    for (const host of ["codex", "claude-code", "copilot", "antigravity"]) {
      const name = { codex: "exec_command", "claude-code": "Bash", copilot: "bash", antigravity: "run_command" }[host];
      for (const [command, deny] of [
        ["sdd tdd-check --root . --input run.json", true],
        ["sdd ticket verify 8", true],
        ["git status", false],
        ["echo sdd ticket verify 8", false],
      ]) {
        const args =
          host === "codex" ? { cmd: command } : host === "antigravity" ? { CommandLine: command } : { command };
        const payload =
          host === "copilot"
            ? { toolName: name, toolArgs: args }
            : host === "antigravity"
              ? { hookEventName: "PreToolUse", toolCall: { name, args } }
              : { hook_event_name: "PreToolUse", tool_name: name, tool_input: args };
        const start = performance.now();
        const result = spawnSync(
          process.execPath,
          [cli, "agent-hooks", "dispatch", "--harness", host, ...(host === "copilot" ? ["--event", "preToolUse"] : [])],
          {
            env: {
              PATH: process.env.PATH,
              SDD_WORKSPACE: dir,
              SDD_DB: join(dir, "db"),
              SDD_AGENT_TICKET_ID: "7",
              SDD_ASSIGNMENT_TOKEN: "a".repeat(43),
            },
            cwd: dir,
            input: JSON.stringify(payload),
            encoding: "utf8",
          },
        );
        if (result.status !== 0) throw Error(result.stderr);
        const out = JSON.parse(result.stdout);
        const denied =
          (out.hookSpecificOutput?.permissionDecision ?? out.permissionDecision ?? out.decision) === "deny";
        samples.push({ host, command, deny, denied, ms: performance.now() - start });
      }
    }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
const times = samples.map((s) => s.ms).sort((a, b) => a - b);
const summary = {
  count: times.length,
  falseAllow: samples.filter((s) => s.deny && !s.denied).length,
  falseDeny: samples.filter((s) => !s.deny && s.denied).length,
  p50: times[Math.ceil(times.length * 0.5) - 1],
  p95: times[Math.ceil(times.length * 0.95) - 1],
};
console.log(JSON.stringify(summary));
if (process.argv[3]) {
  writeFileSync(process.argv[3] + ".json", JSON.stringify({ cli, summary, samples }, null, 2));
  writeFileSync(
    process.argv[3] + ".md",
    "# Native hook dispatch\n\nCold CLI with synthetic assignment, two denials and two unrelated commands per harness. Durations in ms.\n\n" +
      Object.entries(summary)
        .map(([k, v]) => "- " + k + " " + v)
        .join("\n") +
      "\n",
  );
}
if (summary.falseAllow || summary.falseDeny || summary.p50 >= 100 || summary.p95 >= 250) process.exitCode = 1;
