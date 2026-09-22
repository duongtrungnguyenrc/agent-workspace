/**
 * The composer's side of tagging: what the caret is sitting in, and what the box should say once a suggestion is
 * picked. Kept away from the component so the rules can be read and tested on their own, the way the transcript is.
 */

export type MentionKind = "file" | "skill" | "workflow" | "ticket";

export type MentionItem = {
  kind: MentionKind;
  id: string;
  label: string;
  hint: string;
  /** The token body, without the trigger character the person already typed. */
  insert: string;
};

export type ActiveMention = {
  trigger: string;
  term: string;
  /** Where the trigger character sits, so replacing the tag never disturbs the rest of the line. */
  start: number;
};

export const MENTION_TRIGGERS = ["@", "/", "$"];

// A tag starts a word. Everything from the trigger to the caret is the search term, path separators included.
const ACTIVE = /(^|\s)([@/$])([^\s@]*)$/;

export const KIND_LABELS: Record<MentionKind, string> = {
  file: "file",
  skill: "skill",
  workflow: "workflow",
  ticket: "ticket",
};

/** What the picker is being asked for right now, or nothing when the caret is in ordinary prose. */
export function activeMention(
  text: string,
  caret: number,
): ActiveMention | null {
  const match = ACTIVE.exec(text.slice(0, Math.max(0, caret)));
  if (!match) return null;
  const term = match[3];
  return { trigger: match[2], term, start: caret - term.length - 1 };
}

/**
 * The box after a suggestion is taken. The tag is written qualified — `/skill:documenter` rather than `/documenter` —
 * because the message is a durable record: a month later it should still say what was pointed at, and the server
 * resolves the same token back to the same thing without guessing.
 */
export function applyMention(
  text: string,
  caret: number,
  mention: ActiveMention,
  item: MentionItem,
) {
  const token = `${mention.trigger}${item.insert}`;
  const rest = text.slice(Math.max(caret, mention.start));
  // A tag is followed by one space, so the next word starts cleanly — unless the line already has one there.
  const gap = /^\s/.test(rest) ? "" : " ";
  return {
    text: `${text.slice(0, mention.start)}${token}${gap}${rest}`,
    caret: mention.start + token.length + gap.length,
  };
}

/** One line under the box saying what the trigger just opened. */
export function mentionHint(trigger: string) {
  if (trigger === "@") return "Naming a file";
  if (trigger === "$") return "Naming a ticket";
  return "Naming a file, skill, workflow or ticket";
}

/** Groups the results by kind while keeping the server's ranking, so the list reads as sections, not a jumble. */
export function groupMentions(items: MentionItem[]) {
  const order: MentionKind[] = [];
  const groups = new Map<MentionKind, MentionItem[]>();
  for (const item of items) {
    if (!groups.has(item.kind)) {
      groups.set(item.kind, []);
      order.push(item.kind);
    }
    groups.get(item.kind)!.push(item);
  }
  return order.map((kind) => ({ kind, items: groups.get(kind)! }));
}
