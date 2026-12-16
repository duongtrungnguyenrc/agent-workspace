import { request } from "node:http";
import { z } from "zod";
import { errorEnvelope, id } from "../contracts/v0.ts";
import { localProjectApi } from "../contracts/local-api.ts";

export class LocalClientError extends Error {
  readonly detail: z.infer<typeof errorEnvelope>;

  constructor(detail: z.infer<typeof errorEnvelope>) {
    super(detail.message);
    this.detail = detail;
  }
}

export function createLocalHttpClient(
  server: string,
  session: { projectId: string; token: string },
) {
  const url = new URL(server);
  if (
    url.protocol !== "http:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
  ) {
    throw new Error(
      "Use an HTTP loopback server URL without credentials, path or query",
    );
  }
  const hostname =
    url.hostname === "localhost"
      ? "127.0.0.1"
      : url.hostname.replace(/^\[|\]$/g, "");
  const prefix = `${localProjectApi}/${encodeURIComponent(id.parse(session.projectId))}`;

  return function call(
    method: "GET" | "POST",
    resource = "",
    input?: unknown,
  ): Promise<unknown> {
    const body = input === undefined ? undefined : JSON.stringify(input);
    return new Promise((resolve, reject) => {
      const outgoing = request(
        {
          hostname,
          port: url.port || 80,
          method,
          path: prefix + resource,
          headers: {
            Authorization: `Bearer ${session.token}`,
            ...(body !== undefined && {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(body),
            }),
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          let length = 0;
          response.on("data", (chunk: Buffer) => {
            length += chunk.byteLength;
            if (length > 10 * 1024 * 1024) {
              response.destroy(new Error("Local API response is too large"));
              return;
            }
            chunks.push(chunk);
          });
          response.once("error", reject);
          response.once("end", () => {
            try {
              const text = Buffer.concat(chunks).toString("utf8");
              if (text.includes(session.token))
                throw new Error("Unexpected local API response");
              const data = JSON.parse(text);
              const status = response.statusCode ?? 500;
              if (status >= 200 && status < 300) return resolve(data);
              const failure = errorEnvelope.safeParse(data?.error);
              if (!failure.success)
                throw new Error("Unexpected local API response");
              reject(new LocalClientError(failure.data));
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      outgoing.setTimeout(15_000, () =>
        outgoing.destroy(new Error("Local API request timed out")),
      );
      outgoing.once("error", reject);
      outgoing.end(body);
    });
  };
}
