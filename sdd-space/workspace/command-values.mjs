import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export function now() {
  return new Date().toISOString();
}

export class LiteralCommandValue {
  constructor(text) {
    this.text = text;
  }
}

export function readValue(value) {
  if (!value) return "";
  if (value instanceof LiteralCommandValue) return value.text;
  if (value.startsWith("@")) {
    return readFileSync(resolve(process.cwd(), value.slice(1)), "utf8");
  }
  return value;
}
