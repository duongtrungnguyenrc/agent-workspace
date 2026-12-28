import { currentGraph } from "./current-graph.ts";
import { hashJson } from "../../../sdd/application/content-hash.ts";
import { redactSensitiveValue } from "../../../server/security/redaction.ts";
import { fail } from "../../../cli/errors.mjs";
import { readTransaction } from "../../../sdd/persistence/transaction.ts";

export function currentKnowledge(db, id, options) {
  const load = () => project(currentGraph(db, id), id, options);
  return db.isTransaction ? load() : readTransaction(db, load);
}

function project(graph, id, { query = "", max_bytes = 4096, limit = 8, cursor, assignment_id }) {
  const budget = Number(max_bytes),
    count = Number(limit);
  if (
    !Number.isInteger(budget) ||
    budget < 1024 ||
    budget > 65536 ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 100
  )
    fail("Invalid current knowledge budget or limit");
  const normalize = (s) => s.normalize("NFKC").trim().toLowerCase();
  const needle = normalize(query);
  const terms = new Set(needle.split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 1));
  const direct = new Set(graph.links.filter((e) => e.a === id || e.b === id).flatMap((e) => [e.a, e.b]));
  // Repeated backlog titles should not displace the governing requirement.
  const corpus = graph.heads.map((row) => ({ row, title: normalize(row.title), body: normalize(row.body) }));
  const weights = new Map(
    [...terms].map((term) => [
      term,
      1 + Math.log((corpus.length + 1) / (1 + corpus.filter((r) => r.body.includes(term)).length)),
    ]),
  );
  const hits = [];
  for (const { row, title, body } of corpus) {
    if (graph.retired.has(row.revision_id)) continue;

    let score = title === needle ? 20 : body.includes(needle) ? 5 : title.includes(needle) ? 1 : 0;
    for (const term of terms)
      score += (title.includes(term) ? 1 : 0) + (body.includes(term) ? weights.get(term) * 3 : 0);
    if (score)
      hits.push({
        row,
        score: score + (row.type === "decision" ? 12 : 0) + (row.id === id ? 100 : direct.has(row.id) ? 50 : 0),
      });
  }
  hits.sort((a, b) => b.score - a.score || a.row.id - b.row.id);
  const digest = hashJson([graph.check.scope_digest, needle, assignment_id ?? null, count, budget]);
  let index = 0,
    offset = 0;
  if (cursor !== undefined) {
    const match = /^(\d+)\.(\d+)\.([a-f0-9]{64})$/.exec(cursor);
    if (!match || hashJson([digest, Number(match[1]), Number(match[2])]) !== match[3])
      fail("Invalid or stale knowledge cursor");
    index = Number(match[1]);
    offset = Number(match[2]);
  }
  const check = graph.check;
  const result = {
    id,
    ...(assignment_id && { assignment_id }),
    heads: [],
    check,
    ...conflictNext(id, check),
  };
  const bytes = () => Buffer.byteLength(JSON.stringify(result));
  while (index < hits.length && result.heads.length < count) {
    const { row } = hits[index];
    const body = redactSensitiveValue(row.body);
    const item = {
      id: row.id,
      ...(row.type === "task" && {
        approval_required: Boolean(row.approval_required),
        approved_revision_id: row.approved_revision_id,
      }),
      revision_id: row.revision_id,
      revision: row.revision,
      type: row.type,
      title: redactSensitiveValue(row.title).slice(0, 80).toWellFormed(),
      offset,
      excerpt: "",
    };
    result.heads.push(item);
    const remaining = budget - bytes() - 110;
    if (remaining < 12) {
      result.heads.pop();
      if (!result.heads.length) fail("Knowledge budget too small for metadata");
      break;
    }
    let chunk = body.slice(offset, offset + remaining);
    while (Buffer.byteLength(JSON.stringify(chunk)) > remaining) chunk = chunk.slice(0, Math.floor(chunk.length / 2));
    item.excerpt = chunk.replace(/[\uD800-\uDBFF]$/, "");
    offset += item.excerpt.length;
    if (offset < body.length) break;
    index++;
    offset = 0;
  }
  if (index < hits.length) result.cursor = [index, offset, hashJson([digest, index, offset])].join(".");
  if (bytes() > budget) fail("Current knowledge response exceeds budget");
  return result;
}

export function conflictNext(id, check) {
  return {
    ...(check.open && {
      next: {
        tool: "ticket_conflict_context",
        arguments: { id, conflict_id: check.conflict_ids[0], scope_digest: check.scope_digest },
      },
    }),
  };
}
