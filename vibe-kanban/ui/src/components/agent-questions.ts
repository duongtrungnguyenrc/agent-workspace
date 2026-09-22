/**
 * The agent's side of a conversation: what it asked, and what the person is in the middle of answering.
 *
 * Both runtimes can stop mid-run and put a question to whoever is at the keyboard — Claude through its question tool,
 * Codex through a user-input request — but they describe a question slightly differently. This normalises the two into
 * one shape, so the composer renders a question the same way whichever agent asked it, and turns the half-filled
 * answers back into the flat record a runtime expects.
 */

export const OTHER = "__other__";

export type QuestionOption = { label: string; description: string };

export type ComposerQuestion = {
  id: string;
  header: string;
  question: string;
  options: QuestionOption[];
  multiSelect: boolean;
  /** Whether a written answer is accepted beside the offered choices. Codex says so per question; Claude always allows one. */
  allowOther: boolean;
  sensitive: boolean;
};

/** What the person has put together for one question, before it is sent. */
export type QuestionDraft = { picked: string[]; other: string };

export const emptyDraft: QuestionDraft = { picked: [], other: "" };

function optionOf(raw: unknown): QuestionOption | null {
  if (typeof raw === "string")
    return raw.trim() ? { label: raw, description: "" } : null;
  if (!raw || typeof raw !== "object") return null;
  const option = raw as Record<string, unknown>;
  const label = String(option.label || option.value || "");
  return label
    ? { label, description: String(option.description || "") }
    : null;
}

export function composerQuestions(
  metadata: Record<string, any> | undefined,
): ComposerQuestion[] {
  const raw = Array.isArray(metadata?.questions) ? metadata!.questions : [];
  return raw.map((item: any, index: number) => {
    const options = (Array.isArray(item?.options) ? item.options : [])
      .map(optionOf)
      .filter(Boolean) as QuestionOption[];
    return {
      id: String(item?.id || item?.question || index),
      header: String(item?.header || ""),
      question: String(item?.question || `Question ${index + 1}`),
      options,
      multiSelect: Boolean(item?.multiSelect),
      // Undefined means the runtime did not restrict it, and a question nobody can answer freely is worse than one they can.
      allowOther: item?.allowOther !== false,
      sensitive: Boolean(item?.sensitive),
    };
  });
}

/** One question's answer as the runtime reads it: the chosen labels, with a written answer counted among them. */
export function answerValue(
  question: ComposerQuestion,
  draft: QuestionDraft = emptyDraft,
) {
  const chosen = draft.picked
    .filter((value) => value !== OTHER)
    .filter((value) =>
      question.options.some((option) => option.label === value),
    );
  const other =
    draft.picked.includes(OTHER) || !question.options.length
      ? draft.other.trim()
      : "";
  return [...chosen, other].filter(Boolean).join(", ");
}

export function questionAnswers(
  questions: ComposerQuestion[],
  drafts: Record<string, QuestionDraft>,
) {
  return Object.fromEntries(
    questions.map((question) => [
      question.id,
      answerValue(question, drafts[question.id]),
    ]),
  );
}

/** How far through a question set someone is, so a list long enough to scroll still says how much is left. */
export function answeredCount(
  questions: ComposerQuestion[],
  drafts: Record<string, QuestionDraft>,
) {
  return questions.filter((question) =>
    Boolean(answerValue(question, drafts[question.id])),
  ).length;
}

export function questionsAnswered(
  questions: ComposerQuestion[],
  drafts: Record<string, QuestionDraft>,
) {
  return questions.every((question) =>
    Boolean(answerValue(question, drafts[question.id])),
  );
}

/** What the conversation records the person as having said, so the transcript reads as a reply rather than a receipt. */
export function answerSummary(
  questions: ComposerQuestion[],
  drafts: Record<string, QuestionDraft>,
) {
  const lines = questions
    .map((question) => {
      const value = answerValue(question, drafts[question.id]);
      if (!value) return "";
      return `${question.header || question.question}: ${question.sensitive ? "••••••" : value}`;
    })
    .filter(Boolean);
  return lines.join("\n") || "Answered the agent's questions";
}

/** Picking in a single-answer question replaces what was there; in a multi-select it toggles. */
export function toggleChoice(
  question: ComposerQuestion,
  draft: QuestionDraft = emptyDraft,
  value: string,
): QuestionDraft {
  if (!question.multiSelect)
    return {
      picked: draft.picked.includes(value) ? [] : [value],
      other: draft.other,
    };
  return {
    picked: draft.picked.includes(value)
      ? draft.picked.filter((item) => item !== value)
      : [...draft.picked, value],
    other: draft.other,
  };
}
