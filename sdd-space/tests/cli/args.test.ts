import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "../../cli/args.mjs";

test("the CLI accepts a valid assignment token beginning with two hyphens", () => {
  const token = "--" + "A".repeat(41);
  assert.equal(parseArgs(["verify", "1", "--assignment-token", token, "--json"]).assignment_token, token);
  assert.throws(() => parseArgs(["verify", "1", "--assignment-token", "--json"]), /missing value/);
});
