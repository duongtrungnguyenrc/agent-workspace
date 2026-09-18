type ProviderConfig = {
  protocol: string;
  baseUrl: string;
  secret?: string;
  upstreamId: string;
  timeoutMs: number;
};

async function* sse(response: Response, signal: AbortSignal) {
  if (!response.body) throw new Error("upstream response has no body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const cancel = () => {
    void reader.cancel(signal.reason).catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        if (signal.aborted)
          throw (
            signal.reason ||
            new DOMException("The operation was aborted", "AbortError")
          );
        break;
      }
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      while (buffer.includes("\n\n")) {
        const [index, ...rest] = buffer.split("\n\n");
        buffer = rest.join("\n\n");
        for (const line of index.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data && data !== "[DONE]") yield JSON.parse(data);
        }
      }
    }
    if (buffer.trim()) {
      const data = buffer.replace(/^data:\s*/, "").trim();
      if (data && data !== "[DONE]") yield JSON.parse(data);
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    if (signal.aborted)
      await reader.cancel(signal.reason).catch(() => undefined);
    reader.releaseLock();
  }
}

function headers(config: ProviderConfig) {
  return {
    "content-type": "application/json",
    ...(config.secret ? { authorization: `Bearer ${config.secret}` } : {}),
  };
}
const endpoint = (baseUrl: string, path: string) =>
  new URL(path, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);

export async function* streamProvider(
  config: ProviderConfig,
  input: any,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
) {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), config.timeoutMs);
  const combined = AbortSignal.any([signal, timeout.signal]);
  try {
    if (config.protocol === "anthropic-compatible") {
      const response = await fetcher(endpoint(config.baseUrl, "messages"), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "anthropic-version": "2023-06-01",
          ...(config.secret ? { "x-api-key": config.secret } : {}),
        },
        body: JSON.stringify({
          model: config.upstreamId,
          max_tokens: input.max_tokens || 4096,
          stream: true,
          system: input.messages
            .filter((item: any) => item.role === "system")
            .map((item: any) => item.content)
            .join("\n"),
          messages: input.messages.filter(
            (item: any) => item.role !== "system",
          ),
          ...(input.tools
            ? {
                tools: input.tools.map((tool: any) => ({
                  name: tool.function?.name || tool.name,
                  description: tool.function?.description || tool.description,
                  input_schema: tool.function?.parameters ||
                    tool.inputSchema || { type: "object", properties: {} },
                })),
              }
            : {}),
        }),
        signal: combined,
        redirect: "error",
      });
      if (!response.ok)
        throw Object.assign(new Error(`upstream returned ${response.status}`), {
          status: response.status,
        });
      for await (const event of sse(response, combined)) {
        if (event.type === "content_block_delta" && event.delta?.text)
          yield {
            type: "output.delta",
            payload: { channel: "answer", delta: event.delta.text },
          };
        if (
          event.type === "content_block_start" &&
          event.content_block?.type === "tool_use"
        )
          yield {
            type: "tool.activity",
            payload: {
              id: event.content_block.id,
              name: event.content_block.name,
              status: "running",
              summary: "",
            },
          };
        if (event.type === "message_delta" && event.usage)
          yield {
            type: "usage.updated",
            payload: {
              outputTokens: event.usage.output_tokens || 0,
              final: false,
            },
          };
        if (event.type === "message_start" && event.message?.usage)
          yield {
            type: "usage.updated",
            payload: {
              inputTokens: event.message.usage.input_tokens || 0,
              cachedInputTokens:
                event.message.usage.cache_read_input_tokens || 0,
              final: false,
            },
          };
      }
      return;
    }
    const {
      conversation_id: _conversation,
      ticket_id: _ticket,
      routing_context: _routing,
      idempotency_key: _idempotency,
      ...request
    } = input;
    const response = await fetcher(
      endpoint(config.baseUrl, "chat/completions"),
      {
        method: "POST",
        headers: headers(config),
        body: JSON.stringify({
          ...request,
          model: config.upstreamId,
          stream: true,
          stream_options: { include_usage: true },
        }),
        signal: combined,
        redirect: "error",
      },
    );
    if (!response.ok)
      throw Object.assign(new Error(`upstream returned ${response.status}`), {
        status: response.status,
      });
    for await (const chunk of sse(response, combined)) {
      const delta = chunk.choices?.[0]?.delta;
      if (delta?.content)
        yield {
          type: "output.delta",
          payload: { channel: "answer", delta: delta.content },
        };
      for (const call of delta?.tool_calls || [])
        yield {
          type: "tool.activity",
          payload: {
            id: call.id || `tool-${call.index}`,
            name: call.function?.name || "tool",
            status: "running",
            summary: call.function?.arguments || "",
          },
        };
      if (chunk.usage)
        yield {
          type: "usage.updated",
          payload: {
            inputTokens: chunk.usage.prompt_tokens || 0,
            cachedInputTokens:
              chunk.usage.prompt_tokens_details?.cached_tokens || 0,
            outputTokens: chunk.usage.completion_tokens || 0,
            final: true,
          },
        };
    }
  } finally {
    clearTimeout(timer);
  }
}
