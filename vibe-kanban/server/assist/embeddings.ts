import { createHash } from "node:crypto";

const now = () => new Date().toISOString();
const digestOf = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 32);

/** What a ticket is about, in the words that would make another ticket a duplicate of it. */
export function ticketText(ticket: any) {
  return [
    ticket.title,
    ticket.kind,
    ticket.raw_requirement,
    ticket.specification,
  ]
    .map((value) => String(value || "").trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, 6_000);
}

export function cosine(a: number[], b: number[]) {
  if (!a?.length || a.length !== b?.length) return 0;
  let dot = 0;
  let left = 0;
  let right = 0;
  for (let index = 0; index < a.length; index += 1) {
    dot += a[index] * b[index];
    left += a[index] * a[index];
    right += b[index] * b[index];
  }
  if (!left || !right) return 0;
  return Number((dot / (Math.sqrt(left) * Math.sqrt(right))).toFixed(6));
}

/**
 * Tickets that mean the same thing rarely use the same words, which is what lexical search is bad at. Embeddings are
 * optional on purpose: without an embedding model configured, every caller falls back to the search that always worked.
 */
export function createEmbeddingIndex({
  db,
  registry,
  vault,
  fetcher = fetch,
}: {
  db: any;
  registry: any;
  vault: any;
  fetcher?: typeof fetch;
}) {
  /** The first enabled model whose id says it embeds. Nothing else in the registry can be used for this. */
  const embeddingModel = () => {
    const catalog = registry.list();
    const model = catalog.models.find(
      (item: any) =>
        item.enabled &&
        /embed/i.test(`${item.id} ${item.upstreamId} ${item.displayName}`),
    );
    if (!model) return null;
    const provider = catalog.providers.find(
      (item: any) => item.id === model.providerId && item.enabled,
    );
    return provider ? { model, provider } : null;
  };

  const embed = async (texts: string[]) => {
    const selected = embeddingModel();
    if (!selected)
      throw Object.assign(new Error("no embedding model is configured"), {
        code: "embeddings_unavailable",
      });
    const { model, provider } = selected;
    const call = async (secret: string | null) => {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json",
      };
      if (secret && provider.protocol === "anthropic-compatible") {
        headers["x-api-key"] = secret;
        headers["anthropic-version"] = "2023-06-01";
      } else if (secret) headers.authorization = `Bearer ${secret}`;
      const response = await fetcher(
        `${provider.baseUrl.replace(/\/$/, "")}/embeddings`,
        {
          method: "POST",
          headers,
          redirect: "error",
          body: JSON.stringify({ model: model.upstreamId, input: texts }),
          signal: AbortSignal.timeout(provider.timeoutMs || 30_000),
        },
      );
      if (!response.ok)
        throw new Error(
          `the embedding endpoint returned HTTP ${response.status}`,
        );
      const body = await response.json();
      const rows = Array.isArray(body?.data) ? body.data : [];
      return rows
        .map((row: any) =>
          Array.isArray(row?.embedding) ? row.embedding.map(Number) : [],
        )
        .filter((vector: number[]) => vector.length);
    };
    const credentialId = registry.provider(provider.id)?.credentialId;
    const vectors = credentialId
      ? await vault.withCredential(credentialId, call)
      : await call(null);
    if (vectors.length !== texts.length)
      throw new Error(
        "the embedding endpoint returned a different number of vectors than it was given",
      );
    return vectors as number[][];
  };

  const stored = () =>
    db
      .prepare(
        "SELECT ticket_id AS ticketId, digest, vector, model_id AS modelId FROM ticket_embeddings",
      )
      .all()
      .map((row: any) => ({
        ...row,
        vector: JSON.parse(row.vector) as number[],
      }));

  return {
    available: () => Boolean(embeddingModel()),
    /** Embeds only what changed, so a board of a thousand tickets costs nothing to keep current. */
    async index(tickets: any[]) {
      const selected = embeddingModel();
      if (!selected)
        return { indexed: 0, skipped: tickets.length, available: false };
      const existing = new Map<number, { digest: string }>(
        stored().map((row: any) => [row.ticketId, row]),
      );
      const pending = tickets
        .map((ticket) => ({ ticket, text: ticketText(ticket) }))
        .filter(
          (entry) =>
            entry.text &&
            existing.get(entry.ticket.id)?.digest !== digestOf(entry.text),
        );
      let indexed = 0;
      for (let start = 0; start < pending.length; start += 32) {
        const batch = pending.slice(start, start + 32);
        const vectors = await embed(batch.map((entry) => entry.text));
        for (const [index, entry] of batch.entries()) {
          db.prepare(
            `INSERT INTO ticket_embeddings(ticket_id,model_id,digest,vector,updated_at) VALUES (?,?,?,?,?)
            ON CONFLICT(ticket_id) DO UPDATE SET model_id=excluded.model_id,digest=excluded.digest,vector=excluded.vector,updated_at=excluded.updated_at`,
          ).run(
            entry.ticket.id,
            selected.model.id,
            digestOf(entry.text),
            JSON.stringify(vectors[index]),
            now(),
          );
          indexed += 1;
        }
      }
      return {
        indexed,
        skipped: tickets.length - pending.length,
        available: true,
      };
    },
    /** Ranked ticket ids for a phrase. Returns null when embeddings are not configured, so callers fall back. */
    async search(query: string, limit = 10) {
      if (!embeddingModel()) return null;
      const rows = stored();
      if (!rows.length) return [];
      const [vector] = await embed([query.slice(0, 2_000)]);
      return rows
        .map((row: any) => ({
          ticketId: row.ticketId,
          score: cosine(vector, row.vector),
        }))
        .filter((row: any) => row.score > 0)
        .sort((a: any, b: any) => b.score - a.score)
        .slice(0, limit);
    },
    /** Tickets close enough to a new one that a person should look before opening it. */
    async similarTo(ticket: any, { threshold = 0.82, limit = 3 } = {}) {
      const matches = await this.search(ticketText(ticket), limit + 1);
      if (!matches) return null;
      return matches
        .filter(
          (match: any) =>
            match.ticketId !== ticket.id && match.score >= threshold,
        )
        .slice(0, limit);
    },
  };
}
