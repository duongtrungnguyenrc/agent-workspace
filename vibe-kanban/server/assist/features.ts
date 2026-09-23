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

const TICKET_WRITER =
  "You are a business analyst writing a ticket for a small engineering team. Turn the request into something a developer can pick up without asking what was meant. Never invent scope, systems or acceptance the request does not imply. Answer in JSON only.";

/**
 * A ticket drafted from a sentence.
 *
 * The composer asks for a title, a type, a requirement, a specification and — for a task — a checklist, which is a lot
 * of blank boxes to face when what you have is "the export times out on big accounts". This fills them in from that
 * sentence and hands the result back to the form rather than creating anything: what gets created is still whatever a
 * person decided to submit, edits and all.
 */
export const ticketDraft = {
  kind: "ticket-draft",
  system: TICKET_WRITER,
  prompt(request: string, context: { types: string[]; kinds: string[] }) {
    return [
      "Draft a ticket from this request.",
      `Request:\n${clip(request, 6_000)}`,
      "",
      `"type" is one of ${context.types.join(", ")}: a group is an area of product, a feature is something a user can do, a task is one piece of implementation.`,
      `"kind" is one of ${context.kinds.join(", ")} and describes a task only; leave it empty otherwise.`,
      "",
      'Answer as {"title": "verb + noun, at most 80 characters", "type": "...", "kind": "...", "raw_requirement": "the request in the asker\'s own terms", "specification": "markdown with Context, Requirements, Acceptance Criteria", "execution_plan": "markdown checklist of top-level `- [ ] step` lines, tasks only"}.',
      "Write the specification as the sections named above and nothing else. Keep every claim traceable to the request; where it is silent, say so rather than deciding.",
    ].join("\n");
  },
  shape(
    value: any,
    context: { types: string[]; kinds: string[] },
  ): {
    title: string;
    type: string;
    kind: string;
    raw_requirement: string;
    specification: string;
    execution_plan: string;
  } | null {
    if (!value || typeof value !== "object") return null;
    const title = clip(value.title, 200).trim();
    if (!title) return null;
    const type = context.types.includes(value.type) ? value.type : "task";
    const kind =
      type === "task" && context.kinds.includes(value.kind) ? value.kind : "";
    return {
      title,
      type,
      kind,
      raw_requirement: clip(value.raw_requirement, 8_000).trim(),
      specification: clip(value.specification, 20_000).trim(),
      // A checklist belongs to a task; anything else gets one it cannot use.
      execution_plan:
        type === "task" ? clip(value.execution_plan, 20_000).trim() : "",
    };
  },
};
