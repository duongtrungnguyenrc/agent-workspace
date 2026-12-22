// Open questions are classified so they can be routed to the right people. Each category has an audience and content rules
// that the `questions` command enforces: product-facing categories must not carry code evidence, technical ones should.
const QUESTION_CATEGORIES = {
  requirement: {
    label: "Requirement",
    audience: "BA / Product Owner",
    code: "forbidden",
    about: "business behavior, scope, acceptance criteria, priority, business rules",
  },
  design: {
    label: "Design",
    audience: "Designer / UX",
    code: "forbidden",
    about: "flows, layout, states, copy, interaction, visual direction",
  },
  technical: {
    label: "Technical",
    audience: "Tech Lead / Developers",
    code: "required",
    about: "architecture, data contracts, integrations, migrations, code-level tradeoffs",
  },
  operations: {
    label: "Operations",
    audience: "DevOps / Admin / PM",
    code: "allowed",
    about: "environments, access, credentials ownership, releases, deadlines",
  },
};
const CODE_EVIDENCE_PATTERNS = [
  [/`[^`]+`/, "inline code"],
  [/\b[\w@./-]+\.(?:tsx?|jsx?|mjs|cjs|py|java|kt|go|rs|rb|php|cs|sql|css|scss|json|ya?ml|toml|env|sh)\b/i, "file path"],
  [
    /\b(?:src|lib|app|apps|packages|components|services|modules|controllers|migrations|node_modules)\/[\w./-]+/,
    "source path",
  ],
  [/\b\w+\.\w+\([^)]*\)/, "method call"],
  [/\b\w+_\w+\(/, "function call"],
  [/\bat\s+\S+\s+\([^)]*:\d+:\d+\)/, "stack trace"],
  [/\b(?:TypeError|ReferenceError|NullPointerException|Exception|Traceback)\b/, "exception"],
  [/\b(?:SELECT|INSERT INTO|UPDATE\s+\w+\s+SET|DELETE FROM|ALTER TABLE|CREATE TABLE)\b/, "SQL"],
  [/\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/\S+/, "HTTP endpoint"],
  [/#L\d+/, "line reference"],
  [/\b[0-9a-f]{7,40}\b(?=.*\b(?:commit|sha|hash)\b)/i, "commit hash"],
  [
    /\b(?:useState|useEffect|props|middleware|repository|controller|resolver|DTO|ORM|API key|env var|environment variable)\b/,
    "implementation term",
  ],
];
const SECRET_PATTERNS = [
  [/\b(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/i, "credential value"],
  [/\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}/, "GitHub token"],
  [/\bAKIA[0-9A-Z]{16}\b/, "AWS access key"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
  [/\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/, "JWT"],
];

function questionLines(text) {
  return (
    String(text || "")
      .split("\n")
      // An indented bullet under a question is one of its answer options, not another question to lint.
      .map((line, index) => ({
        line: line.trim(),
        indented: /^\s+\S/.test(line),
        index: index + 1,
      }))
      .filter((item) => item.line)
  );
}

// Returns { errors, warnings } describing whether the text fits the category's content rules.
function lintQuestions(category, text) {
  const spec = QUESTION_CATEGORIES[category];
  const errors = [];
  const warnings = [];
  const lines = questionLines(text);
  if (!lines.length) errors.push("no question text");
  for (const { line, index } of lines) {
    for (const [pattern, label] of SECRET_PATTERNS) {
      if (pattern.test(line)) errors.push(`line ${index}: contains a ${label}; never put secrets in a question`);
    }
  }
  const evidence = [];
  for (const { line, index } of lines) {
    for (const [pattern, label] of CODE_EVIDENCE_PATTERNS) {
      const match = line.match(pattern);
      if (match && !evidence.some((item) => item.index === index && item.snippet === match[0].slice(0, 60))) {
        evidence.push({ index, label, snippet: match[0].slice(0, 60) });
      }
    }
  }
  if (spec.code === "forbidden" && evidence.length) {
    for (const item of evidence) {
      errors.push(
        `line ${item.index}: ${item.label} "${item.snippet}" does not belong in a ${category} question for ${spec.audience}; rewrite it in product language or move it to a technical question`,
      );
    }
  }
  if (spec.code === "required" && !evidence.length) {
    warnings.push(
      `technical questions should cite evidence (file path, symbol, log, endpoint, or data shape) so ${spec.audience} can answer without re-investigating`,
    );
  }
  const bullets = lines.filter((item) => !item.indented && /^[-*]\s+|^\d+[.)]\s+/.test(item.line));
  for (const { line, index } of bullets) {
    if (!/\?\s*$/.test(line))
      warnings.push(`line ${index}: does not end with a question mark; state the decision you need as a question`);
  }
  if (!bullets.length && lines.length)
    warnings.push("write each question as its own list item so answers can be matched to questions");
  return { errors, warnings };
}

function parseQuestionSections(markdown) {
  const sections = {};
  let current = null;
  const unclassified = [];
  for (const line of String(markdown || "").split("\n")) {
    const heading = line.match(/^## (\w+)/);
    const key = heading ? heading[1].toLowerCase() : null;
    if (key && QUESTION_CATEGORIES[key]) {
      current = key;
      sections[current] = [];
      continue;
    }
    if (current) sections[current].push(line);
    else if (line.trim()) unclassified.push(line);
  }
  for (const key of Object.keys(sections)) sections[key] = sections[key].join("\n").trim();
  return { sections, unclassified: unclassified.join("\n").trim() };
}

function renderQuestionSections(sections, unclassified = "") {
  const parts = [];
  for (const key of Object.keys(QUESTION_CATEGORIES)) {
    if (!sections[key]) continue;
    const spec = QUESTION_CATEGORIES[key];
    parts.push(`## ${spec.label} — for ${spec.audience}\n\n${sections[key]}`);
  }
  if (unclassified) parts.push(`## Unclassified — reclassify with --category\n\n${unclassified}`);
  return parts.join("\n\n");
}

/**
 * Questions given as data rather than as markdown. An agent that already knows the choices should say so, because a
 * question with named options can be answered with one click instead of a sentence, and guessing them from prose later
 * is a heuristic nobody should depend on.
 */
function renderQuestionItems(items) {
  if (!Array.isArray(items) || !items.length) return "";
  const lines = [];
  for (const entry of items) {
    const text = String((typeof entry === "string" ? entry : entry?.question) || "")
      .replace(/[\r\n]+/g, " ")
      .trim();
    if (!text) continue;
    lines.push(`- ${text}`);
    const options = Array.isArray(entry?.options) ? entry.options : [];
    for (const option of options.slice(0, 6)) {
      const label = String(typeof option === "string" ? option : option?.label || option?.value || "")
        .replace(/[\r\n]+/g, " ")
        .trim();
      if (label) lines.push(`  - ${label}`);
    }
  }
  return lines.join("\n");
}

function questionItems(section) {
  const lines = String(section || "").split("\n");
  const items = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^([-*]|\d+[.)])\s+(.+?)\s*$/);
    if (!match) continue;
    const text = match[2].replace(/^\[[ xX]\]\s+/, "").trim();
    const next = lines.slice(index + 1).findIndex((line) => /^([-*]|\d+[.)])\s+/.test(line));
    const end = next === -1 ? lines.length : index + 1 + next;
    const answered = lines.slice(index + 1, end).some((line) => /^\s+>\s+\*\*Answer(?: \([^)]*\))?:\*\*/i.test(line));
    items.push({ index, end, text, answered });
  }
  return { lines, items };
}

export {
  QUESTION_CATEGORIES,
  SECRET_PATTERNS,
  questionLines,
  lintQuestions,
  parseQuestionSections,
  renderQuestionSections,
  renderQuestionItems,
  questionItems,
};
