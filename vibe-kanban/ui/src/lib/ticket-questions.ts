/**
 * Reads the open-questions markdown a ticket carries, so each question can be answered where it is asked instead of in
 * a comment that nobody can match back to it. The shape is the one the CLI writes: a heading per category, one list
 * item per question, and any answer as an indented blockquote under it.
 */
export type TicketQuestion = {
  /** 1-based within its category: what the answer endpoint expects. */
  position: number;
  text: string;
  answer: string;
  answeredBy: string;
  options: string[];
};

export type TicketQuestionGroup = {
  category: string;
  label: string;
  audience: string;
  questions: TicketQuestion[];
};

const CATEGORIES: Record<string, { label: string; audience: string }> = {
  requirement: { label: "Requirement", audience: "BA / Product Owner" },
  design: { label: "Design", audience: "Designer / UX" },
  technical: { label: "Technical", audience: "Tech Lead / Developers" },
  operations: { label: "Operations", audience: "DevOps / Admin / PM" },
};

const HEADING = /^##\s+(\w+)/;
const ITEM = /^([-*]|\d+[.)])\s+(.+?)\s*$/;
const NESTED = /^\s+([-*]|\d+[.)])\s+(.+?)\s*$/;
const ANSWER = /^\s+>\s+\*\*Answer(?:\s*\(([^)]*)\))?:\*\*\s?(.*)$/i;
const QUOTED = /^\s+>\s?(.*)$/;
// "(yes/no)", "(Postgres or MySQL)": a short parenthetical at the end is the agent offering a choice.
const PARENTHETICAL = /\(([^()]{2,80})\)\s*\??\s*$/;

/** Choices the question already names, so the common answer is one click rather than a sentence. */
function optionsFrom(text: string, nested: string[]) {
  const clean = (value: string) =>
    value
      .replace(/^(?:or|hoặc)\s+/i, "")
      .replace(/[.?]+$/, "")
      .trim();
  if (nested.length > 1)
    return nested
      .map(clean)
      .filter((value) => value && value.length <= 80)
      .slice(0, 6);
  const parenthetical = PARENTHETICAL.exec(text);
  if (parenthetical) {
    const inside = parenthetical[1];
    const parts = inside.includes("/")
      ? inside.split("/")
      : / or /i.test(inside)
        ? inside.split(/\s+or\s+/i)
        : [];
    const options = parts.map(clean).filter(Boolean);
    if (
      options.length > 1 &&
      options.length <= 6 &&
      options.every((value) => value.length <= 40)
    )
      return options;
  }
  const tail = / ([^,?]{1,40}?) or ([^,?]{1,40}?)\s*\?$/i.exec(text);
  // "Do we stream the file or buffer it?" offers "stream the file", not "we stream the file".
  if (tail)
    return [
      clean(tail[1]).replace(/^(?:we|i|you|they|it)\s+/i, ""),
      clean(tail[2]),
    ].filter(Boolean);
  return [];
}

export function parseTicketQuestions(
  markdown?: string | null,
): TicketQuestionGroup[] {
  const lines = String(markdown || "").split("\n");
  const groups: TicketQuestionGroup[] = [];
  let group: TicketQuestionGroup | null = null;
  let question: TicketQuestion | null = null;
  let nested: string[] = [];

  const closeQuestion = () => {
    if (question) question.options = optionsFrom(question.text, nested);
    question = null;
    nested = [];
  };

  for (const line of lines) {
    const heading = HEADING.exec(line);
    if (heading) {
      closeQuestion();
      const key = heading[1].toLowerCase();
      const known = CATEGORIES[key];
      group = {
        category: key,
        label: known?.label || heading[1],
        audience: known?.audience || "",
        questions: [],
      };
      groups.push(group);
      continue;
    }
    if (!group) continue;

    const answer = ANSWER.exec(line);
    if (answer && question) {
      question.answeredBy = (answer[1] || "").trim();
      question.answer = answer[2].trim();
      continue;
    }
    if (
      question?.answer !== undefined &&
      question?.answer !== "" &&
      QUOTED.test(line) &&
      !ITEM.test(line)
    ) {
      const quoted = QUOTED.exec(line);
      if (quoted) {
        question.answer = `${question.answer}\n${quoted[1]}`.trim();
        continue;
      }
    }

    const nestedItem = NESTED.exec(line);
    if (nestedItem && question) {
      nested.push(nestedItem[2]);
      continue;
    }

    const item = ITEM.exec(line);
    if (item) {
      closeQuestion();
      question = {
        position: group.questions.length + 1,
        text: item[2].replace(/^\[[ xX]\]\s+/, "").trim(),
        answer: "",
        answeredBy: "",
        options: [],
      };
      group.questions.push(question);
    }
  }
  closeQuestion();
  return groups.filter((entry) => entry.questions.length);
}

export function unansweredCount(groups: TicketQuestionGroup[]) {
  return groups.reduce(
    (total, group) =>
      total + group.questions.filter((question) => !question.answer).length,
    0,
  );
}
