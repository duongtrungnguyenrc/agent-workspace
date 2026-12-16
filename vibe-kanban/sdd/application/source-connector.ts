import type { z } from "zod";
import type { sourceItemInput } from "../contracts/sources.ts";

export type SourcePage<T> = Readonly<{
  items: readonly T[];
  nextCursor?: string;
}>;

export type SourceConnection = Readonly<{
  id: string;
  provider: string;
  credentialRef: string;
  permissionScope: readonly string[];
}>;

export type SourceChange = Readonly<{
  key: string;
  operation: "updated" | "removed";
  upstreamRevision?: string;
}>;

export class SourceConnectorError extends Error {
  readonly code:
    | "unauthorized"
    | "not_found"
    | "restricted"
    | "superseded"
    | "rate_limited"
    | "unavailable"
    | "invalid_response";
  readonly retryAfterMs?: number;

  constructor(code: SourceConnectorError["code"], retryAfterMs?: number) {
    super(`Source connector failed (${code})`);
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface SourceConnector<Item> {
  fetch(key: string, signal: AbortSignal): Promise<Item>;
  search(
    query: string,
    cursor: string | undefined,
    signal: AbortSignal,
  ): Promise<SourcePage<Item>>;
  listChanges(
    cursor: string | undefined,
    signal: AbortSignal,
  ): Promise<SourcePage<SourceChange>>;
  normalize(item: Item): z.input<typeof sourceItemInput>;
}
