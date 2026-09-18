import assert from "node:assert/strict";
import test from "node:test";
import { logger } from "../logging.ts";

test("structured logging redacts secret keys and token-shaped values", () => {
  const original = console.error;
  let output = "";
  console.error = (value?: unknown) => {
    output += String(value);
  };
  try {
    logger.error("provider failed", {
      authorization: "Bearer hidden-token",
      message: "rejected sk-1234567890abcdef",
    });
  } finally {
    console.error = original;
  }
  assert.doesNotMatch(output, /hidden-token|sk-1234567890abcdef/);
  assert.match(output, /\[REDACTED\]/);
});
