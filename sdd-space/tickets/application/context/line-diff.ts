export function normalizeDiffLines(content: string | null | undefined): string[] {
  return String(content ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function diffSnapshotLines(
  previous: string | null | undefined,
  current: string | null | undefined,
  limit = 6,
): { added: string[]; removed: string[] } {
  const nextLines = normalizeDiffLines(current);
  const prevLines = normalizeDiffLines(previous);
  if (!prevLines.length) {
    return { added: nextLines.slice(0, limit), removed: [] };
  }
  const prevCounts = new Map<string, number>();
  for (const line of prevLines) prevCounts.set(line, (prevCounts.get(line) ?? 0) + 1);
  const nextCounts = new Map<string, number>();
  for (const line of nextLines) nextCounts.set(line, (nextCounts.get(line) ?? 0) + 1);

  const added: string[] = [];
  for (const line of nextLines) {
    const remaining = prevCounts.get(line) ?? 0;
    if (remaining > 0) prevCounts.set(line, remaining - 1);
    else if (added.length < limit) added.push(line);
  }
  const removed: string[] = [];
  for (const line of prevLines) {
    const remaining = nextCounts.get(line) ?? 0;
    if (remaining > 0) nextCounts.set(line, remaining - 1);
    else if (removed.length < limit) removed.push(line);
  }
  return { added, removed };
}
