function normalize(value) {
  return String(value || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/đ/g, "d");
}

const textTokens = (value) =>
  normalize(value).split(/[^\p{L}\p{N}]+/u).filter((t) => t.length >= 2);

function uniqueTokens(value) {
  return [...new Set(textTokens(value))];
}

const SEARCH_FIELDS = [
  ["title", 8],
  ["source_id", 7],
  ["source_url", 4],
  ["source_type", 3],
  ["specification", 3],
  ["raw_requirement", 3],
  ["source_snapshot", 3],
  ["source_evidence", 3],
  ["open_questions", 3],
  ["revision_reasons", 4],
  ["user_comments", 2],
  ["execution_plan", 2],
  ["commits", 2],
  ["action_items", 1],
  ["branch", 1],
];

function fieldScore(value, tokens, exactQuery, weight, tokenWeights) {
  const text = String(value || "").toLowerCase();
  if (!text) return { score: 0, matched: false };
  let score = exactQuery && text.includes(exactQuery) ? weight * 4 : 0;
  let matched = score > 0;
  for (const token of tokens) {
    if (text.includes(token)) {
      score += weight * (tokenWeights[token] || 1);
      matched = true;
    }
  }
  return { score, matched };
}

function searchableText(ticket) {
  return SEARCH_FIELDS.map(([name]) => String(ticket[name] || ""))
    .join("\n")
    .toLowerCase();
}

// Rare query tokens count more than words shared by most tickets (e.g. "email", "review").
function tokenWeights(rows, tokens) {
  const texts = rows.map(searchableText);
  const total = texts.length || 1;
  return Object.fromEntries(
    tokens.map((token) => {
      const df = texts.filter((text) => text.includes(token)).length;
      return [token, Math.log((total + 1) / (df + 1)) + 1];
    }),
  );
}

export function suggestTicketParent(results, parentFor) {
  if (!parentFor || !results.length) return null;
  const [top, second] = results;
  const ratio = second ? top.score / second.score : Infinity;
  const strongMatch = ["title", "source_id", "id", "children"].some((field) => top.matched_fields.includes(field));
  const confidence = ratio >= 1.6 && strongMatch ? "high" : ratio > 1 ? "medium" : "low";
  const reasons = [`matched ${top.matched_fields.join(", ")}`];
  if (top.related_children.length) {
    reasons.push(
      `existing child tickets match: ${top.related_children.map((child) => `#${child.ticket_id}`).join(", ")}`,
    );
  }
  if (second) reasons.push(`score ${top.score} vs next ${second.score}`);
  if (top.ticket.type === "feature") reasons.push("feature parents are preferred for tasks");
  return {
    ticket_id: top.ticket.id,
    type: top.ticket.type,
    title: top.ticket.title,
    confidence,
    reason: reasons.join("; "),
    candidates: results.slice(0, 3).map((result) => ({
      ticket_id: result.ticket.id,
      type: result.ticket.type,
      title: result.ticket.title,
      score: result.score,
    })),
    next_step:
      confidence === "high"
        ? "State the suggested parent to the user and link it unless the user objects."
        : "Ask the user to confirm the parent from the candidates before linking.",
  };
}

export function rankTickets(rows, { query, limit, parentFor, isEligible }) {
  const exactQuery = query.toLowerCase();
  const tokens = uniqueTokens(query);
  const weights = tokenWeights(rows, tokens);
  const scoreTicket = (ticket) => {
    let score = 0;
    const matched_fields = [];
    for (const [name, weight] of SEARCH_FIELDS) {
      const result = fieldScore(ticket[name], tokens, exactQuery, weight, weights);
      score += result.score;
      if (result.matched) matched_fields.push(name);
    }
    if (String(ticket.id) === query || [`sdd-${ticket.id}`, `vk-${ticket.id}`].includes(exactQuery)) {
      score += 100;
      matched_fields.push("id");
    }
    const titleText = String(ticket.title || "").toLowerCase();
    const titleCoverage = tokens.length
      ? tokens.filter((token) => titleText.includes(token)).length / tokens.length
      : 0;
    if (titleCoverage === 1 && tokens.length > 1) score += 8;
    return { score, matched_fields };
  };
  const allScores = new Map(rows.map((ticket) => [ticket.id, scoreTicket(ticket)]));

  const entries = rows.filter(isEligible).map((ticket) => ({
    ticket,
    ...allScores.get(ticket.id),
    related_children: [],
  }));

  if (parentFor) {
    // A strongly matching existing child (e.g. a task with the same source id) is evidence for its parent.
    const byId = new Map(entries.map((entry) => [entry.ticket.id, entry]));
    for (const ticket of rows) {
      if (byId.has(ticket.id) || !ticket.parent_id) continue;
      const own = allScores.get(ticket.id);
      const parentEntry = byId.get(ticket.parent_id);
      if (!parentEntry || !own || own.score <= 0) continue;
      parentEntry.score += own.score * 0.6;
      parentEntry.related_children.push({
        ticket_id: ticket.id,
        type: ticket.type,
        title: ticket.title,
        score: Math.round(own.score),
      });
      if (!parentEntry.matched_fields.includes("children")) parentEntry.matched_fields.push("children");
    }
  }

  return entries
    .map((entry) => {
      let { score } = entry;
      if (parentFor === "task" && entry.ticket.type === "feature") score *= 1.15;
      if (entry.ticket.status === "cancelled") score *= 0.5;
      return { ...entry, score: Math.round(score) };
    })
    .filter((result) => result.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score || new Date(b.ticket.updated_at) - new Date(a.ticket.updated_at) || b.ticket.id - a.ticket.id,
    )
    .slice(0, limit);
}
