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

export function logWindow(count: number, scroll: number, height: number, expanded = -1, extra = 0) {
  const top = Math.max(0, Math.min(scroll, count * rowHeight + extra - height));
  // Map the detail panel back onto the last pixel of its owning row.
  const boundary = (expanded + 1) * rowHeight;
  const offset = (y: number) => (y < boundary ? y : Math.max(boundary - 1, y - extra));
  return [
    Math.max(0, Math.floor(offset(top) / rowHeight) - overscan),
    Math.min(count, Math.ceil(offset(top + height) / rowHeight) + overscan),
  ] as const;
}

// The endpoint returns descending unique IDs. Only one request can be in flight.
export function mergeLogs<T extends { id: number }>(rows: T[], incoming: T[]) {
  const head = rows[0]?.id ?? 0;
  const delta = incoming.filter((row) => row.id > head);
  return delta.length ? delta.concat(rows).slice(0, bufferSize) : rows;
}
