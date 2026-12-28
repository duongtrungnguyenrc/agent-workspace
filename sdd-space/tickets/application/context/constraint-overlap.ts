import { z } from "zod";

const label = z.string().trim().min(1).max(128);
const rule = z
  .strictObject({
    subject: label,
    attribute: label,
    unit: label,
    condition: label.optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    value: z.union([label, z.number(), z.boolean()]),
  })
  .refine((r) => (r.min ?? -Infinity) <= (r.max ?? Infinity));

// A line explicitly marked by the author is machine-checkable. Ordinary prose is not.
export function constraintIssues(heads: { revision_id: number; body: string }[]) {
  const buckets = new Map<string, Array<{ rule: z.infer<typeof rule>; id: number }>>();
  const issues: number[][] = [];
  for (const head of heads) {
    if (!head.body.includes("SDD constraint")) continue;
    for (const line of head.body.split("\n")) {
      const match = /^\s*(?:-\s*)?SDD constraint\b(.*)$/.exec(line);
      if (!match) continue;
      try {
        const entry = rule.parse(JSON.parse(match[1]));
        const key = JSON.stringify([entry.subject, entry.attribute, entry.unit, entry.condition ?? ""]);
        const bucket = buckets.get(key) ?? [];
        for (const prev of bucket) {
          if (
            prev.rule.value !== entry.value &&
            (prev.rule.min ?? -Infinity) <= (entry.max ?? Infinity) &&
            (entry.min ?? -Infinity) <= (prev.rule.max ?? Infinity)
          )
            issues.push([prev.id, head.revision_id]);
          if (issues.length >= 5) return issues;
        }
        bucket.push({ rule: entry, id: head.revision_id });
        buckets.set(key, bucket);
      } catch {
        issues.push([head.revision_id]);
        if (issues.length >= 5) return issues;
      }
    }
  }
  return issues;
}
