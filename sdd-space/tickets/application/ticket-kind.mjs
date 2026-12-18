export const KINDS = ["feature", "bugfix", "refactor", "chore", "docs", "test"];

const KIND_SIGNALS = {
  bugfix: [
    ["fix", 2],
    ["fixes", 2],
    ["fixed", 2],
    ["bug", 2],
    ["hotfix", 2],
    ["broken", 2],
    ["crash", 2],
    ["crashes", 2],
    ["regression", 2],
    ["defect", 2],
    ["not working", 2],
    ["does not work", 2],
    ["doesn't work", 2],
    ["error", 1],
    ["fail", 1],
    ["fails", 1],
    ["failing", 1],
    ["incorrect", 1],
    ["wrong", 1],
    ["lỗi", 2],
    ["sửa", 2],
    ["sai", 1],
  ],
  feature: [
    ["feature", 2],
    ["implement", 2],
    ["introduce", 2],
    ["add", 1],
    ["new", 1],
    ["create", 1],
    ["support", 1],
    ["enable", 1],
    ["allow", 1],
    ["build", 1],
    ["tính năng", 2],
    ["thêm", 1],
    ["mới", 1],
  ],
  refactor: [
    ["refactor", 2],
    ["refactoring", 2],
    ["cleanup", 2],
    ["clean up", 2],
    ["restructure", 2],
    ["simplify", 2],
    ["extract", 2],
    ["rename", 2],
    ["tech debt", 2],
    ["reorganize", 2],
    ["tái cấu trúc", 2],
  ],
  chore: [
    ["chore", 2],
    ["upgrade", 2],
    ["bump", 2],
    ["dependency", 2],
    ["dependencies", 2],
    ["tooling", 2],
    ["maintenance", 2],
    ["config", 1],
    ["configuration", 1],
    ["ci", 1],
    ["pipeline", 1],
    ["migrate", 1],
    ["setup", 1],
    ["cấu hình", 2],
  ],
  docs: [
    ["docs", 2],
    ["documentation", 2],
    ["readme", 2],
    ["document", 1],
    ["guide", 1],
    ["tài liệu", 2],
  ],
  test: [
    ["test", 2],
    ["tests", 2],
    ["testing", 2],
    ["spec", 1],
    ["coverage", 2],
    ["e2e", 2],
    ["unit test", 2],
    ["integration test", 2],
    ["kiểm thử", 2],
  ],
};

function signalHits(text, signal) {
  if (!text) return 0;
  if (/[^a-z0-9 ]/u.test(signal) || signal.includes(" ")) {
    return text.split(signal).length - 1;
  }
  return (text.match(new RegExp(`\\b${signal}\\b`, "g")) || []).length;
}

export function detectKind({ title = "", body = "" } = {}) {
  const titleText = String(title).toLowerCase();
  const bodyText = String(body).toLowerCase();
  const scores = [];
  for (const kind of KINDS) {
    let score = 0;
    const evidence = [];
    for (const [signal, weight] of KIND_SIGNALS[kind]) {
      const inTitle = signalHits(titleText, signal);
      const inBody = signalHits(bodyText, signal);
      if (inTitle) {
        score += weight * 2 * inTitle;
        evidence.push(`title:${signal}`);
      }
      if (inBody) {
        score += weight * Math.min(inBody, 3);
        evidence.push(`body:${signal}`);
      }
    }
    scores.push({ kind, score, evidence });
  }
  scores.sort((a, b) => b.score - a.score || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
  const [top, second] = scores;
  if (!top || top.score === 0) {
    return { kind: null, confidence: "none", evidence: [], scores: {} };
  }
  const ratio = second && second.score > 0 ? top.score / second.score : Infinity;
  const confidence = ratio >= 2 && top.score >= 4 ? "high" : ratio > 1 ? "medium" : "low";
  return {
    kind: top.kind,
    confidence,
    evidence: top.evidence,
    scores: Object.fromEntries(scores.filter((entry) => entry.score > 0).map((entry) => [entry.kind, entry.score])),
  };
}
