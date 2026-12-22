import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("tdd-check executes real native tests on the test-only, implementation and final Git snapshots", async (t) => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sdd-tdd-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", ...args],
      { cwd: directory, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" },
    ).trim();
  git("init", "-q");
  writeFileSync(join(directory, ".gitattributes"), "*.mjs text eol=lf\n");
  writeFileSync(join(directory, "value.mjs"), "export const value = 1;\n");
  writeFileSync(
    join(directory, "reporter.mjs"),
    `
export default async function* (events) {
  const cases = [];
  for await (const { type, data } of events) {
    if (data.nesting !== 0 || data.name !== "returns zero") continue;
    if (type === "test:pass") cases.push({ id: data.name, outcome: data.skip ? "skipped" : "passed" });
    if (type === "test:fail") {
      const cause = data.details.error.cause;
      const assertionFailed = cause?.code === "ERR_ASSERTION";
      cases.push({
        id: data.name, outcome: "failed", failure: assertionFailed ? "assertion" : "runner",
        ...(assertionFailed && { assertionId: cause.message.split("\\n")[0] })
      });
    }
  }
  yield JSON.stringify({ cases });
}`,
  );
  git("add", ".");
  git("commit", "-qm", "base");
  const baseCommit = git("rev-parse", "HEAD");
  const testFile = join(directory, "value.test.mjs");
  writeFileSync(
    testFile,
    `
import { test } from "node:test";
import assert from "node:assert/strict";
import { value } from "./value.mjs";
test("returns zero", () => assert.equal(value, 0, "expected-zero"));
`,
  );
  const parent = mkdtempSync(join(realpathSync(tmpdir()), "sdd-tdd-checkouts-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  git("add", ".");
  git("commit", "-qm", "red");
  const red = join(parent, "red");
  git("worktree", "add", "--detach", red, "HEAD");
  writeFileSync(join(directory, "value.mjs"), "export const value = 0;\n");
  git("commit", "-qam", "green");
  const green = join(parent, "green");
  git("worktree", "add", "--detach", green, "HEAD");
  writeFileSync(join(directory, "value.mjs"), "const zero = 0;\nexport const value = zero;\n");
  git("commit", "-qam", "refactor");

  const input = join(parent, "run.json");
  const run = (config: unknown) => {
    writeFileSync(input, JSON.stringify(config));
    return spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../../../cli/sdd.mjs", import.meta.url)),
        "tdd-check",
        "--input",
        input,
        "--root",
        directory,
        "--json",
      ],
      { encoding: "utf8" },
    );
  };
  const config = {
    criterionId: "AC-1",
    testId: "returns zero",
    expectedRedAssertion: "expected-zero",
    baseCommit,
    red,
    green,
    testFiles: ["value.test.mjs"],
    executable: process.execPath,
    args: ["--test", "--test-reporter=./reporter.mjs", "value.test.mjs"],
  };
  const result = run(config);
  assert.equal(result.status, 0, result.stdout || result.stderr);
  const output = JSON.parse(result.stdout);
  assert.deepEqual(
    output.runs.map(({ report }: { report: { cases: { outcome: string }[] } }) => report.cases[0].outcome),
    ["failed", "passed", "passed"],
  );
  await t.test("rejects Red when the named test failed at a different assertion", () => {
    const wrongAssertion = run({ ...config, expectedRedAssertion: "wrong-assertion" });
    assert.equal(wrongAssertion.status, 2);
    assert.match(wrongAssertion.stdout, /Expected Red assertion was not observed/);
  });
  assert.equal(run({ ...config, runs: output.runs }).status, 2);
  const fabricated = run({
    ...config,
    args: ["-e", "console.log(JSON.stringify({cases:[{id:'returns zero',outcome:'passed'}]}))"],
  });
  assert.equal(fabricated.status, 2);
  assert.match(fabricated.stdout, /Unexpected red test outcome/);
  assert.equal(run({ ...config, args: ["-e", "console.log(JSON.stringify({cases:[]}))"] }).status, 2);
  assert.equal(run({ ...config, testId: "nonexistent" }).status, 2);
  writeFileSync(testFile, 'import { test } from "node:test"; test("returns zero", () => {});\n');
  git("commit", "-qam", "weaken test");
  const changed = run(config);
  assert.equal(changed.status, 2);
  assert.match(changed.stdout, /Test inputs changed/);
});
