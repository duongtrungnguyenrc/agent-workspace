import { z } from "zod";
import { id, revisionRef, sourceSnapshot } from "./v0.ts";

const externalKey = z.string().trim().min(1).max(160);
const title = z.string().trim().min(1).max(240);
export const maxSourceTextBytes = 128 * 1024;
const sourceText = z
  .string()
  .min(1)
  .max(maxSourceTextBytes)
  .refine((value) => !value.includes("\0"), "Source text contains a null byte")
  .refine(
    (value) => Buffer.byteLength(value, "utf8") <= maxSourceTextBytes,
    "Source text exceeds the UTF-8 byte limit",
  );

export const manualSourceInput = z.strictObject({
  key: externalKey,
  title,
  text: sourceText,
  filename: z
    .string()
    .regex(/^[^/\\\u0000-\u001f]+$/u)
    .max(255)
    .optional(),
});

export const sourceItemInput = z.strictObject({
  provider: id.max(100),
  externalKey,
  title,
  origin: sourceSnapshot.shape.origin,
  locator: z.string().trim().min(1).max(2_048),
  upstreamRevision: z.string().trim().min(1).max(240).optional(),
  permissionScope: z.array(id.max(100)).max(100),
  text: sourceText,
});

export const importedSource = z.strictObject({
  snapshot: sourceSnapshot,
  raw: revisionRef,
  trust: z.literal("source_observation"),
});

export const sourceImportResult = importedSource.extend({
  changed: z.boolean(),
});
export const inspectedSource = importedSource.extend({
  text: sourceText,
  freshness: z.enum(["current", "stale"]),
});
