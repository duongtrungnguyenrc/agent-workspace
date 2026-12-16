import { createHash } from "node:crypto";
import type { z } from "zod";

type Json = z.infer<ReturnType<typeof z.json>>;

// Object key order has no meaning. Arrays retain their order.
function canonical(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function hashJson(value: Json): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}
