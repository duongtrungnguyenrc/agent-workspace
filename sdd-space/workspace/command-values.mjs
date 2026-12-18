import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export function now() {
  return new Date().toISOString();
}

export function readValue(value) {
  if (!value) return "";
  if (value.startsWith("@")) {
    return readFileSync(resolve(process.cwd(), value.slice(1)), "utf8");
  }
  return value;
}
