export interface RuntimeLog {
  id: number;
  created_at: string;
  ticket_id: number | null;
  source: string;
  event: string;
  action: string | null;
  reason: string | null;
  outcome: "injected" | "allowed" | "denied" | "blocked" | "error" | "ok";
  duration_ms: number;
}

export const rowHeight = 48;
export const bufferSize = 2000;
const overscan = 5;

export function logWindow(count: number, scroll: number, height: number) {
  const top = Math.max(0, Math.min(scroll, count * rowHeight - height));
  return [
    Math.max(0, Math.floor(top / rowHeight) - overscan),
    Math.min(count, Math.ceil((top + height) / rowHeight) + overscan),
  ] as const;
}

// The endpoint returns descending unique IDs. Only one request can be in flight.
export function mergeLogs<T extends { id: number }>(rows: T[], incoming: T[]) {
  const head = rows[0]?.id ?? 0;
  const delta = incoming.filter((row) => row.id > head);
  return delta.length ? delta.concat(rows).slice(0, bufferSize) : rows;
}
