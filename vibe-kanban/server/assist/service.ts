import { createAssistRepository, type SuggestionRow } from "./repository.ts";

type AskInput = {
  kind: string;
  subjectType: string;
  subjectId: string | number;
  system: string;
  prompt: string;
  ticketId?: number | null;
  /** Shapes the answer: the model is asked for JSON and the result is parsed, with the raw text kept either way. */
  expectJson?: boolean;
  timeoutMs?: number;
};

const FENCE = /```(?:json)?\s*([\s\S]*?)```/i;

/** Models wrap JSON in prose and fences often enough that reading it back has to be forgiving. */
export function readJson(text: string) {
  const candidates = [text, FENCE.exec(text)?.[1] || ""];
  for (const candidate of candidates) {
    const trimmed = String(candidate || "").trim();
    if (!trimmed) continue;
    try {
      return JSON.parse(trimmed);
    } catch {
      /* fall through to the bracket scan */
    }
    const start = trimmed.search(/[[{]/);
    const end = Math.max(trimmed.lastIndexOf("}"), trimmed.lastIndexOf("]"));
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        /* not JSON after all */
      }
    }
  }
  return null;
}

/**
 * One way for the workspace to ask a model something about itself. Every call runs through the gateway proxy, so it
 * picks up the configured provider, the routing policy, the budget and the usage accounting that everything else uses,
 * and nothing here changes state on its own: the answer becomes a suggestion a person accepts or dismisses.
 */
export function createAssistService({
  db,
  proxy,
  registry,
  routing,
  persistence,
}: {
  db: any;
  proxy: any;
  registry: any;
  routing: any;
  persistence: any;
}) {
  const repository = createAssistRepository(db);

  /** The target a suggestion runs against: a policy first, then an alias, then any enabled model. */
  const target = () => {
    const policy = routing.list().find((item: any) => item.enabled);
    if (policy) return policy.id;
    const value = registry.list();
    return (
      value.routes.find((item: any) => item.enabled)?.id ||
      value.models.find((item: any) => item.enabled)?.id ||
      ""
    );
  };

  const available = () => Boolean(target());

  const ask = async (input: AskInput) => {
    const model = target();
    if (!model)
      throw Object.assign(
        new Error(
          "no model is configured, so the workspace cannot ask one anything",
        ),
        { code: "assist_unavailable" },
      );
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error("assist timed out")),
      input.timeoutMs || 90_000,
    );
    let text = "";
    let runId: string | null = null;
    try {
      const stream = proxy.execute(
        {
          model,
          messages: [
            { role: "system", content: input.system },
            { role: "user", content: input.prompt },
          ],
          ticket_id: input.ticketId ?? undefined,
          // Marks the conversation as the workspace talking to itself, so triage never chases its own tail.
          metadata: { source: "assist", kind: input.kind },
        },
        controller.signal,
      );
      for await (const event of stream) {
        runId = event.runId || runId;
        if (
          event.type === "output.delta" &&
          event.payload?.channel !== "reasoning"
        )
          text += String(event.payload?.delta || "");
      }
    } finally {
      clearTimeout(timer);
    }
    return {
      text: text.trim(),
      runId,
      modelId: model,
      json: input.expectJson ? readJson(text) : null,
    };
  };

  return {
    repository,
    available,
    /** Asks, then stores what came back as the one open suggestion of its kind for that subject. */
    async suggest(
      input: AskInput & {
        title?: string;
        shape?: (
          value: any,
          text: string,
        ) => {
          title: string;
          body: string;
          payload: Record<string, unknown>;
        } | null;
      },
    ) {
      const answer = await ask(input);
      const shaped = input.shape ? input.shape(answer.json, answer.text) : null;
      if (input.expectJson && !answer.json && !shaped) {
        throw Object.assign(
          new Error(
            "the model did not answer in the shape this suggestion needs",
          ),
          { code: "assist_unreadable" },
        );
      }
      repository.supersede(
        input.kind,
        input.subjectType,
        String(input.subjectId),
      );
      return repository.save({
        kind: input.kind,
        subjectType: input.subjectType,
        subjectId: String(input.subjectId),
        title: shaped?.title || input.title || "",
        body: shaped?.body ?? answer.text,
        payload: shaped?.payload || (answer.json ? { value: answer.json } : {}),
        modelId: answer.modelId,
        runId: answer.runId,
        status: "open",
      });
    },
    list(subjectType: string, subjectId: string | number, kind?: string) {
      return repository.forSubject(subjectType, String(subjectId), kind);
    },
    resolve(id: string, status: "accepted" | "dismissed") {
      const current = repository.get(id);
      if (!current) throw new Error("suggestion not found");
      return repository.setStatus(id, status) as SuggestionRow;
    },
    /** Exposed for the features that want the raw answer rather than a stored card. */
    ask,
    persistence,
  };
}
