import { spawnSync } from "node:child_process";
import { listWorkspaceFiles } from "../gateway/workspace-files.ts";

const clip = (value: unknown, limit: number) =>
  String(value ?? "").slice(0, limit);
const REVIEWER =
  "You are a careful senior engineer reviewing work in a small team. Be specific and brief. Never invent files, symbols or behaviour you were not shown. Answer in JSON only.";

/** What a run recorded about itself, trimmed to the part that explains a failure. */
export function runDigest(persistence: any, runId: string) {
  const run = persistence.run(runId);
  const events = persistence.events(runId) as any[];
  const interesting = events.filter((event) =>
    [
      "run.error",
      "output.delta",
      "runtime.terminal",
      "route.selected",
      "runtime.backend",
      "runtime.context",
      "limit.rejected",
      "tool.activity",
    ].includes(event.type),
  );
  const lines = interesting.slice(-40).map((event) => {
    const payload = event.payload || {};
    const detail =
      payload.message ||
      payload.reason ||
      payload.delta ||
      payload.summary ||
      payload.backend ||
      payload.modelId ||
      payload.status ||
      "";
    return `${event.type}: ${clip(detail, 400)}`;
  });
  return { run, text: lines.join("\n") };
}

export const triage = {
  kind: "run-triage",
  system: REVIEWER,
  prompt(digest: { run: any; text: string }) {
    return [
      "An agent run failed in a local developer tool. Explain the cause from its own event log and say what to change.",
      `Runtime: ${digest.run?.runtimeId || "unknown"}. Model: ${digest.run?.modelId || "none"}. Status: ${digest.run?.status}.`,
      "Events, oldest first:",
      digest.text || "(no events were recorded)",
      "",
      'Answer as {"cause": "one sentence", "fix": "what the person should change, one or two sentences", "confidence": "high|medium|low"}.',
      "If the log does not say why, set confidence to low and say what is missing.",
    ].join("\n");
  },
  shape(value: any) {
    if (!value?.cause) return null;
    return {
      title: clip(value.cause, 200),
      body: clip(value.fix || "", 1_000),
      payload: {
        confidence: ["high", "medium", "low"].includes(value.confidence)
          ? value.confidence
          : "low",
      },
    };
  },
};

/**
 * Deciding how a ticket should be worked before any agent starts on it.
 *
 * Until now a caller had to say which specialists to run, which meant a person chose the shape of the work and the
 * agents only carried it out. The elector makes that first decision itself: what kind of work this is, which
 * workflow governs it, and whether it is worth splitting up at all. The orchestrator then plans within that, and
 * the gates a person already approves at are untouched — the decision is agent-first, the approval is not.
 */
/**
 * Dividing one piece of work between workspaces that cannot see each other.
 *
 * The election decides the shape of the work inside one workspace — which workflow, which skills, which
 * specialists read and report. This is the other axis: two whole machines, each with its own agent and its own
 * checkout, and the question of which half is whose.
 *
 * It has to be answered by something that can read the ticket, because the whole point of co-work being
 * agent-first is that the division is not a meeting. What comes back is a proposal: parts are written down, both
 * sides see them and the reason, and either side can change or drop one. The agent decides, the people watch.
 */
export const division = {
  kind: "work-division",
  system: REVIEWER,
  prompt(input: {
    ticket: any;
    workspaces: { name: string; code: string; theirs: boolean }[];
    said: string[];
  }) {
    const roster = input.workspaces
      .map(
        (item) =>
          `${item.code} — ${item.name}${item.theirs ? "" : " (this workspace)"}`,
      )
      .join("\n");
    return [
      "Divide this ticket between the workspaces below. Each is a separate machine with its own agent and its own copy of the repository; neither can see the other's work, so a part must be something one side can finish and describe on its own.",
      `Title: ${clip(input.ticket.title, 200)}`,
      `Requirement:\n${clip(input.ticket.raw_requirement, 3_000)}`,
      `Specification:\n${clip(input.ticket.specification, 6_000)}`,
      input.ticket.execution_plan
        ? `Plan:\n${clip(input.ticket.execution_plan, 4_000)}`
        : "",
      `Workspaces:\n${roster}`,
      input.said.length
        ? `Already said between them:\n${input.said.map((line) => clip(line, 300)).join("\n")}`
        : "",
      "",
      'Answer as {"parts": [{"title": "short, what this side delivers", "ownerCode": "one of the codes above", "focus": "one sentence on the boundary of this part"}], "reason": "one sentence on why this split"}.',
      "Give every workspace at least one part and at most three each. Parts must not overlap: two agents told to do the same thing will do it twice and then disagree about it.",
      "Prefer a boundary that is a seam in the code — a module, a layer, a surface — over a boundary that is a phase of work, because the two sides cannot wait on each other.",
    ]
      .filter(Boolean)
      .join("\n");
  },
  shape(value: any) {
    const parts = Array.isArray(value?.parts)
      ? value.parts
          .slice(0, 12)
          .map((item: any) => ({
            title: clip(item?.title, 200),
            ownerCode: String(item?.ownerCode || "")
              .toUpperCase()
              .replace(/[^A-Z0-9]/g, "")
              .slice(0, 16),
            focus: clip(item?.focus, 300),
          }))
          .filter((item: any) => item.title && item.ownerCode)
      : [];
    if (!parts.length) return null;
    return {
      title: `Split into ${parts.length} part${parts.length === 1 ? "" : "s"}`,
      body: clip(value?.reason || "", 500),
      payload: { parts, reason: clip(value?.reason || "", 500) },
    };
  },
};

export const election = {
  kind: "work-election",
  system: REVIEWER,
  prompt(input: { ticket: any; workflows: string[]; skills: string[] }) {
    return [
      "Decide how this ticket should be worked before any agent starts. You are choosing the shape of the work, not doing it.",
      `Title: ${clip(input.ticket.title, 200)}`,
      `Type: ${input.ticket.type || "unknown"}. Current kind: ${input.ticket.kind || "unspecified"}.`,
      `Requirement:\n${clip(input.ticket.raw_requirement, 3_000)}`,
      `Specification:\n${clip(input.ticket.specification, 6_000)}`,
      input.ticket.execution_plan
        ? `Existing plan:\n${clip(input.ticket.execution_plan, 4_000)}`
        : "",
      `Workflows available: ${input.workflows.join(", ") || "none"}`,
      `Skills installed: ${input.skills.join(", ") || "none"}`,
      "",
      'Answer as {"kind": "feature|bugfix|refactor|chore|docs|test", "workflow": "one of the workflows above", "skills": ["skill to load"], "specialists": [{"key": "short-name", "focus": "one sentence on what this one investigates"}], "reason": "one sentence on why this shape"}.',
      "Split into specialists only when parts can genuinely be investigated independently; at most three, and an empty list is the right answer for most tickets.",
      "A specialist reads and reports. It does not write code.",
    ]
      .filter(Boolean)
      .join("\n");
  },
  shape(value: any) {
    if (!value?.kind) return null;
    const kinds = ["feature", "bugfix", "refactor", "chore", "docs", "test"];
    const specialists = Array.isArray(value.specialists)
      ? value.specialists
          .slice(0, 3)
          .map((item: any) => ({
            key: clip(
              String(item?.key || "")
                .toLowerCase()
                .replace(/[^a-z0-9-]+/g, "-"),
              40,
            ),
            focus: clip(item?.focus, 300),
          }))
          .filter((item: any) => item.key && item.focus)
      : [];
    const skills = Array.isArray(value.skills)
      ? value.skills
          .slice(0, 6)
          .map((item: any) => clip(item, 60))
          .filter(Boolean)
      : [];
    return {
      title: specialists.length
        ? `Work it as ${value.kind} in ${specialists.length} part${specialists.length === 1 ? "" : "s"}`
        : `Work it as ${value.kind}, undivided`,
      body: clip(value.reason || "", 500),
      payload: {
        kind: kinds.includes(value.kind) ? value.kind : "chore",
        workflow: clip(value.workflow, 60) || null,
        skills,
        specialists,
      },
    };
  },
};

export const planReview = {
  kind: "plan-review",
  system: REVIEWER,
  prompt(ticket: any) {
    return [
      "Review this execution plan before a human approves it. Only report what is missing or risky; say nothing about style.",
      `Title: ${clip(ticket.title, 200)}`,
      `Kind: ${ticket.kind || "unspecified"}`,
      `Requirement:\n${clip(ticket.raw_requirement, 4_000)}`,
      `Specification:\n${clip(ticket.specification, 6_000)}`,
      `Execution plan:\n${clip(ticket.execution_plan, 8_000)}`,
      ticket.open_questions
        ? `Open questions:\n${clip(ticket.open_questions, 3_000)}`
        : "",
      "",
      'Answer as {"verdict": "ready|needs-work", "findings": [{"severity": "high|medium|low", "text": "one sentence"}], "missing": ["step the plan should have"]}.',
      "At most five findings. An empty findings list with verdict ready is a valid answer.",
    ]
      .filter(Boolean)
      .join("\n");
  },
  shape(value: any) {
    if (!value || !Array.isArray(value.findings)) return null;
    const findings = value.findings
      .slice(0, 5)
      .map((item: any) => ({
        severity: ["high", "medium", "low"].includes(item?.severity)
          ? item.severity
          : "low",
        text: clip(item?.text, 300),
      }))
      .filter((item: any) => item.text);
    const missing = Array.isArray(value.missing)
      ? value.missing
          .slice(0, 5)
          .map((item: any) => clip(item, 200))
          .filter(Boolean)
      : [];
    return {
      title:
        value.verdict === "ready" && !findings.length
          ? "The plan looks ready"
          : `${findings.length + missing.length} thing${findings.length + missing.length === 1 ? "" : "s"} to check before approving`,
      body: "",
      payload: {
        verdict: value.verdict === "ready" ? "ready" : "needs-work",
        findings,
        missing,
      },
    };
  },
};

/** The change a ticket actually made, read from git rather than from what the agent said it did. */
export function ticketDiff(root: string, ticket: any, maxBytes = 120_000) {
  const base = ticket.base_commit || "";
  const head = ticket.head_commit || ticket.branch || "";
  if (!base || !head)
    return { text: "", reason: "the ticket has no base and head commit yet" };
  const result = spawnSync(
    "git",
    ["-C", root, "diff", "--no-color", `${base}..${head}`],
    { encoding: "utf8", timeout: 10_000, maxBuffer: 32 * 1024 * 1024 },
  );
  if (result.error || result.status !== 0)
    return {
      text: "",
      reason: `git could not produce the diff (${clip(result.stderr || result.error?.message, 200)})`,
    };
  const text = String(result.stdout || "");
  if (!text.trim())
    return {
      text: "",
      reason: "the range is empty, so there is nothing to review",
    };
  return {
    text: text.slice(0, maxBytes),
    reason: text.length > maxBytes ? "the diff was truncated for review" : "",
  };
}

export const diffReview = {
  kind: "diff-review",
  system: REVIEWER,
  prompt(ticket: any, diff: string) {
    return [
      "Review this change before a human confirms it. Report defects, missing tests and risky edits. Ignore formatting.",
      `Ticket: ${clip(ticket.title, 200)}`,
      ticket.execution_plan
        ? `The plan it should follow:\n${clip(ticket.execution_plan, 4_000)}`
        : "",
      "Unified diff:",
      diff,
      "",
      'Answer as {"verdict": "looks-good|needs-work", "findings": [{"severity": "high|medium|low", "file": "path", "text": "one sentence"}]}.',
      "At most six findings, most serious first. Only report what the diff shows.",
    ]
      .filter(Boolean)
      .join("\n");
  },
  shape(value: any) {
    if (!value || !Array.isArray(value.findings)) return null;
    const findings = value.findings
      .slice(0, 6)
      .map((item: any) => ({
        severity: ["high", "medium", "low"].includes(item?.severity)
          ? item.severity
          : "low",
        file: clip(item?.file, 200),
        text: clip(item?.text, 300),
      }))
      .filter((item: any) => item.text);
    return {
      title: findings.length
        ? `${findings.length} thing${findings.length === 1 ? "" : "s"} to look at in this change`
        : "The change looks consistent with the plan",
      body: "",
      payload: {
        verdict: value.verdict === "looks-good" ? "looks-good" : "needs-work",
        findings,
      },
    };
  },
};

export const questionAnswer = {
  kind: "question-answer",
  system:
    "You are the engineer who knows this repository. Answer the question directly, in one or two sentences, and cite the files you relied on. If the repository does not answer it, say so. Answer in JSON only.",
  prompt(ticket: any, question: string, files: string[]) {
    return [
      "Draft an answer to a question asked on a ticket, for a person to confirm.",
      `Ticket: ${clip(ticket.title, 200)}`,
      ticket.specification
        ? `Specification:\n${clip(ticket.specification, 4_000)}`
        : "",
      files.length
        ? `Files in the workspace that look related:\n${files.join("\n")}`
        : "",
      `Question: ${clip(question, 500)}`,
      "",
      'Answer as {"answer": "one or two sentences", "evidence": ["path or symbol"], "confidence": "high|medium|low"}.',
      "Use low confidence when you are guessing, and say what you would need to be sure.",
    ]
      .filter(Boolean)
      .join("\n");
  },
  shape(value: any) {
    if (!value?.answer) return null;
    return {
      title: clip(value.answer, 400),
      body: "",
      payload: {
        answer: clip(value.answer, 2_000),
        evidence: Array.isArray(value.evidence)
          ? value.evidence
              .slice(0, 6)
              .map((item: any) => clip(item, 200))
              .filter(Boolean)
          : [],
        confidence: ["high", "medium", "low"].includes(value.confidence)
          ? value.confidence
          : "low",
      },
    };
  },
};

/** Files worth showing the model when drafting an answer, chosen from the words the question and ticket use. */
export function relatedFiles(
  root: string,
  question: string,
  ticket: any,
  limit = 20,
) {
  const words = `${question} ${ticket?.title || ""}`
    .toLowerCase()
    .split(/[^a-z0-9_.-]+/)
    .filter(
      (word) =>
        word.length > 3 &&
        ![
          "should",
          "which",
          "where",
          "these",
          "there",
          "about",
          "would",
          "could",
          "ticket",
        ].includes(word),
    )
    .slice(0, 6);
  const found = new Set<string>();
  for (const word of words) {
    for (const path of listWorkspaceFiles(root, word, 6)) {
      found.add(path);
      if (found.size >= limit) return [...found];
    }
  }
  return [...found];
}

export const workflowReview = {
  kind: "workflow-review",
  system: REVIEWER,
  prompt(name: string, document: string, telemetry: string) {
    return [
      "This workflow describes how agents move a ticket from intake to close. Telemetry from real tickets follows.",
      "Propose concrete edits to the workflow document where the numbers justify them. Do not rewrite it wholesale.",
      `Workflow: ${name}`,
      `Document:\n${clip(document, 8_000)}`,
      `Telemetry:\n${telemetry}`,
      "",
      'Answer as {"findings": [{"stage": "stage key", "text": "what the numbers show", "change": "the edit to make"}]}.',
      "At most four findings. Say nothing about a stage the telemetry does not cover.",
    ].join("\n");
  },
  shape(value: any) {
    if (!value || !Array.isArray(value.findings)) return null;
    const findings = value.findings
      .slice(0, 4)
      .map((item: any) => ({
        stage: clip(item?.stage, 80),
        text: clip(item?.text, 300),
        change: clip(item?.change, 300),
      }))
      .filter((item: any) => item.text);
    return {
      title: findings.length
        ? `${findings.length} suggested change${findings.length === 1 ? "" : "s"} to this workflow`
        : "The telemetry does not suggest a change",
      body: "",
      payload: { findings },
    };
  },
};
