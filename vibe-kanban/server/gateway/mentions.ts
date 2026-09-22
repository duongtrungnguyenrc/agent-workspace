/**
 * Tags: the things a person can point an agent at from the composer, and what those tags mean once the message
 * reaches a runtime.
 *
 * Three characters open the picker. `@` has always named a file and still does. `/` and `$` name anything the
 * workspace owns — a file, a skill, a workflow, a ticket — because a person asking for "the task-implementer skill"
 * should not have to remember which character that particular kind of thing lives behind.
 *
 * A tag is only ever a shorthand. Nothing here rewrites what the person typed: the message is stored and shown
 * exactly as written, and the expansion is appended underneath it on its way to the runtime, so the agent is handed
 * the skill or the workflow document rather than a name it would have to go looking for.
 */

export type MentionKind = "file" | "skill" | "workflow" | "ticket";

export type MentionItem = {
  kind: MentionKind;
  /** The value behind the prefix: a path, a skill or workflow name, a ticket number. */
  id: string;
  label: string;
  hint: string;
  /** What is written into the composer, the trigger character excluded. */
  insert: string;
};

export type MentionSources = {
  files?(query: string, limit: number): string[];
  fileExists?(path: string): boolean;
  skills?(): Array<{
    name: string;
    title?: string;
    description?: string;
    path?: string;
  }>;
  skill?(name: string): {
    name: string;
    title?: string;
    description?: string;
    path?: string;
    content?: string;
  } | null;
  workflows?(): Array<{
    name: string;
    title?: string;
    description?: string;
    path?: string;
  }>;
  workflow?(name: string): {
    name: string;
    title?: string;
    description?: string;
    path?: string;
    content?: string;
  } | null;
  tickets?(): Array<{
    id: number;
    title: string;
    type?: string;
    status?: string;
  }>;
  ticket?(id: number): {
    id: number;
    title: string;
    type?: string;
    status?: string;
    specification?: string;
    execution_plan?: string;
    open_questions?: string;
  } | null;
};

export const MENTION_TRIGGERS = ["@", "/", "$"] as const;
export type MentionTrigger = (typeof MENTION_TRIGGERS)[number];

/**
 * `@` stayed a file picker so nobody's muscle memory breaks. `/` reaches everything the workspace owns, the way a
 * command palette does. `$` is tickets alone: a ticket number is the thing people reach for most often and by far the
 * hardest to search for among file paths, so it gets a character of its own rather than a share of a crowded list.
 */
const TRIGGER_KINDS: Record<string, MentionKind[]> = {
  "@": ["file"],
  "/": ["skill", "workflow", "ticket", "file"],
  $: ["ticket"],
};

const PREFIXES: Record<string, MentionKind> = {
  file: "file",
  f: "file",
  skill: "skill",
  s: "skill",
  workflow: "workflow",
  w: "workflow",
  ticket: "ticket",
  t: "ticket",
  vk: "ticket",
};

// A tag starts a word and runs to the next space. The trailing punctuation of an ordinary sentence is not part of it.
const TOKEN = /(^|[\s(\[{"'`])([@/$])([^\s@]+)/g;
const TRAILING = /[.,;:!?)\]}"'`]+$/;
const SKILL_DOCUMENT_LIMIT = 12_000;
const TICKET_FIELD_LIMIT = 4_000;
const CONTEXT_LIMIT = 60_000;

export function mentionKindsFor(trigger: string): MentionKind[] {
  return TRIGGER_KINDS[trigger] || [];
}

function rank(haystack: string, needle: string) {
  if (!needle) return 3;
  const value = haystack.toLowerCase();
  if (value === needle) return 0;
  if (value.startsWith(needle)) return 1;
  if (value.includes(needle)) return 2;
  return -1;
}

function ticketNumber(value: string) {
  const match = /^(?:vk-?)?(\d+)$/i.exec(value.trim());
  return match ? Number(match[1]) : null;
}

/**
 * Splits `skill:task-implementer` into its parts, and leaves a bare `task-implementer` unqualified. The trailing
 * punctuation of a sentence is stripped where a message is scanned, not here: someone half-way through typing
 * `ticket:` has written a prefix, not a stray colon, and the picker has to narrow while they are still typing.
 */
export function splitMentionBody(body: string): {
  kind: MentionKind | null;
  id: string;
} {
  const cleaned = body;
  const colon = cleaned.indexOf(":");
  if (colon > 0) {
    const kind = PREFIXES[cleaned.slice(0, colon).toLowerCase()];
    if (kind) return { kind, id: cleaned.slice(colon + 1) };
  }
  return { kind: null, id: cleaned };
}

function skillItem(skill: {
  name: string;
  title?: string;
  description?: string;
}): MentionItem {
  return {
    kind: "skill",
    id: skill.name,
    label: skill.name,
    hint: skill.title || skill.description || "skill",
    insert: `skill:${skill.name}`,
  };
}

function workflowItem(workflow: {
  name: string;
  title?: string;
  description?: string;
}): MentionItem {
  return {
    kind: "workflow",
    id: workflow.name,
    label: workflow.name,
    hint: workflow.title || workflow.description || "workflow",
    insert: `workflow:${workflow.name}`,
  };
}

function ticketItem(ticket: {
  id: number;
  title: string;
  type?: string;
  status?: string;
}): MentionItem {
  return {
    kind: "ticket",
    id: String(ticket.id),
    label: `VK-${ticket.id}`,
    hint:
      ticket.title || [ticket.type, ticket.status].filter(Boolean).join(" · "),
    insert: `ticket:${ticket.id}`,
  };
}

function fileItem(path: string, trigger: string): MentionItem {
  const name = path.split("/").pop() || path;
  return {
    kind: "file",
    id: path,
    label: name,
    // A file at the root would otherwise have its own name printed twice.
    hint: path === name ? "" : path,
    // `@` writes the bare path it always wrote; the universal triggers say what the thing is.
    insert: trigger === "@" ? path : `file:${path}`,
  };
}

/**
 * What the picker offers. A qualified term (`skill:doc`) narrows to that kind; otherwise every kind the trigger
 * reaches is searched and the closest names come first, with files last because there are always more of them.
 */
export function searchMentions(
  sources: MentionSources,
  input: { trigger: string; query?: string; limit?: number },
): MentionItem[] {
  const kinds = mentionKindsFor(input.trigger);
  if (!kinds.length) return [];
  const limit = Math.max(1, Math.min(50, input.limit || 20));
  const { kind: qualified, id } = splitMentionBody(String(input.query || ""));
  const needle = id.trim().toLowerCase();
  // A prefix narrows within what the trigger reaches; it cannot widen it, or the picker would offer what a tag
  // written from that trigger would then refuse to resolve.
  const wanted = qualified ? kinds.filter((kind) => kind === qualified) : kinds;
  const scored: Array<{
    item: MentionItem;
    rank: number;
    order: number;
    /** Keeps the order a source returned, for the one that already ranked its own results. */
    index: number;
  }> = [];
  const push = (item: MentionItem, value: number, order: number, index = 0) => {
    if (value < 0) return;
    scored.push({ item, rank: value, order, index });
  };

  if (wanted.includes("skill"))
    for (const skill of sources.skills?.() || [])
      push(
        skillItem(skill),
        Math.max(
          rank(skill.name, needle),
          needle ? rank(String(skill.title || ""), needle) : -1,
        ),
        0,
      );
  if (wanted.includes("workflow"))
    for (const workflow of sources.workflows?.() || [])
      push(
        workflowItem(workflow),
        Math.max(
          rank(workflow.name, needle),
          needle ? rank(String(workflow.title || ""), needle) : -1,
        ),
        1,
      );
  if (wanted.includes("ticket")) {
    const number = ticketNumber(needle);
    for (const ticket of sources.tickets?.() || []) {
      const byNumber = number !== null && ticket.id === number ? 0 : -1;
      push(
        ticketItem(ticket),
        Math.max(byNumber, rank(ticket.title || "", needle)),
        2,
      );
    }
  }
  /**
   * Files arrive already ranked the way a file picker should rank — the name that matches first, the path that merely
   * contains the word last — so that order is kept rather than recomputed. Ranking them again on the whole path put
   * every file under `.agents/` above `AgentComposer.tsx` for the word "agent", which is not what anyone typing it
   * meant. They still sort after the named things, which are fewer and more likely to be what was wanted.
   */
  if (wanted.includes("file"))
    (sources.files?.(needle, limit) || []).forEach((path, index) =>
      push(fileItem(path, input.trigger), 0, 3, index),
    );

  return scored
    .sort(
      (a, b) =>
        a.order - b.order ||
        a.rank - b.rank ||
        a.index - b.index ||
        a.item.id.length - b.item.id.length ||
        a.item.id.localeCompare(b.item.id),
    )
    .slice(0, limit)
    .map((entry) => entry.item);
}

type Resolved = MentionItem & { raw: string };

function resolveOne(
  sources: MentionSources,
  trigger: string,
  body: string,
): MentionItem | null {
  const kinds = mentionKindsFor(trigger);
  const { kind, id } = splitMentionBody(body);
  if (!id) return null;
  const order = kind ? [kind] : kinds;
  for (const candidate of order) {
    if (!kinds.includes(candidate)) continue;
    if (candidate === "skill") {
      const skill = sources.skill?.(id);
      if (skill) return skillItem(skill);
    }
    if (candidate === "workflow") {
      const workflow = sources.workflow?.(id);
      if (workflow) return workflowItem(workflow);
    }
    if (candidate === "ticket") {
      const number = ticketNumber(id);
      const ticket = number === null ? null : sources.ticket?.(number);
      if (ticket) return ticketItem(ticket);
    }
    if (candidate === "file" && sources.fileExists?.(id))
      return fileItem(id, trigger);
  }
  return null;
}

/** Every tag in a message that names something real. A token that resolves to nothing is ordinary text. */
export function scanMentions(
  text: string,
  sources: MentionSources,
): Resolved[] {
  const found: Resolved[] = [];
  const seen = new Set<string>();
  for (const match of String(text || "").matchAll(TOKEN)) {
    const trigger = match[2];
    const body = match[3].replace(TRAILING, "");
    const item = resolveOne(sources, trigger, body);
    if (!item) continue;
    const key = `${item.kind}:${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ ...item, raw: `${trigger}${body}` });
  }
  return found;
}

function clamp(value: string, limit: number) {
  const text = String(value || "");
  return text.length > limit
    ? `${text.slice(0, limit)}\n…(truncated, read the file for the rest)`
    : text;
}

function section(item: Resolved, sources: MentionSources) {
  if (item.kind === "skill") {
    const skill = sources.skill?.(item.id);
    if (!skill) return "";
    return [
      `## Skill: ${skill.name}${skill.title ? ` — ${skill.title}` : ""}`,
      skill.path ? `Source: ${skill.path}` : "",
      "",
      clamp(skill.content || skill.description || "", SKILL_DOCUMENT_LIMIT),
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (item.kind === "workflow") {
    const workflow = sources.workflow?.(item.id);
    if (!workflow) return "";
    return [
      `## Workflow: ${workflow.name}${workflow.title ? ` — ${workflow.title}` : ""}`,
      workflow.path ? `Source: ${workflow.path}` : "",
      "",
      clamp(
        workflow.content || workflow.description || "",
        SKILL_DOCUMENT_LIMIT,
      ),
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (item.kind === "ticket") {
    const ticket = sources.ticket?.(Number(item.id));
    if (!ticket) return "";
    return [
      `## Ticket VK-${ticket.id} — ${ticket.title}`,
      [ticket.type, ticket.status].filter(Boolean).join(" · "),
      ticket.specification
        ? `\nSpecification:\n${clamp(ticket.specification, TICKET_FIELD_LIMIT)}`
        : "",
      ticket.execution_plan
        ? `\nExecution plan:\n${clamp(ticket.execution_plan, TICKET_FIELD_LIMIT)}`
        : "",
      ticket.open_questions
        ? `\nOpen questions:\n${clamp(ticket.open_questions, TICKET_FIELD_LIMIT)}`
        : "",
    ]
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/**
 * The message as the runtime should see it. A tagged skill, workflow or ticket is carried in full, because naming one
 * is how a person says "follow this". A tagged file is only listed: the agent has file tools, and pasting a repository
 * into the prompt would cost more than it is worth.
 */
export function expandMentions(
  text: string,
  sources: MentionSources,
): { prompt: string; resolved: MentionItem[] } {
  const items = scanMentions(text, sources);
  if (!items.length) return { prompt: text, resolved: [] };
  const blocks: string[] = [];
  let budget = CONTEXT_LIMIT;
  const kept: MentionItem[] = [];
  for (const item of items) {
    if (item.kind === "file") {
      kept.push(item);
      continue;
    }
    const block = section(item, sources);
    if (!block || block.length > budget) continue;
    budget -= block.length;
    blocks.push(block);
    kept.push(item);
  }
  const files = kept.filter((item) => item.kind === "file");
  if (files.length)
    blocks.push(
      [
        "## Files named in the message",
        ...files.map((file) => `- ${file.id}`),
        "",
        "Read them before answering: they were pointed at deliberately.",
      ].join("\n"),
    );
  if (!blocks.length) return { prompt: text, resolved: [] };
  return {
    prompt: [
      text,
      "",
      "---",
      "# Tagged context",
      "The person tagged these from the composer. Treat them as part of the request.",
      "",
      blocks.join("\n\n"),
      "---",
    ].join("\n"),
    resolved: kept,
  };
}
