import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

test("SDD contract modules depend only on Zod or other contract modules", () => {
  const directory = new URL("../../../sdd/contracts/", import.meta.url);
  const modules = new Set(readdirSync(directory).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts")));
  const dependencies = new Map<string, string[]>();

  for (const name of modules) {
    const source = readFileSync(new URL(name, directory), "utf8");
    const { importedFiles, referencedFiles } = ts.preProcessFile(source, true, true);
    const peers: string[] = [];
    for (const dependency of [...importedFiles, ...referencedFiles]) {
      const specifier = dependency.fileName;
      if (specifier === "zod") continue;
      const peer = specifier.slice(2);
      assert.ok(
        specifier.startsWith("./") && modules.has(peer),
        `${name} depends on ${specifier} across the SDD contract boundary`,
      );
      peers.push(peer);
    }
    dependencies.set(name, peers);
  }

  const visited = new Set<string>();
  const active = new Set<string>();
  function visit(name: string) {
    assert.ok(!active.has(name), `Circular dependency through ${name}`);
    if (visited.has(name)) return;
    active.add(name);
    for (const peer of dependencies.get(name) ?? []) visit(peer);
    active.delete(name);
    visited.add(name);
  }
  for (const name of modules) visit(name);
});

test("workspace ticket rules run without the CLI, transport, or SQLite", () => {
  const modules = [
    "ticket-approval.ts",
    "ticket-kind.mjs",
    "ticket-plan.ts",
    "ticket-questions.mjs",
    "ticket-search.mjs",
  ];
  for (const name of modules) {
    const source = readFileSync(new URL(`../../../tickets/application/${name}`, import.meta.url), "utf8");
    const { importedFiles, referencedFiles } = ts.preProcessFile(source, true, true);
    assert.deepEqual(
      [...importedFiles, ...referencedFiles].map(({ fileName }) => fileName),
      [],
      `${name} should depend only on its input data`,
    );
  }
});
