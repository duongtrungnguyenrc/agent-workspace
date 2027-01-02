import { cpSync, chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sourcePackage from "../package.json" with { type: "json" };

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const releaseRoot = resolve(projectRoot, "release");
const require = createRequire(import.meta.url);
const viteRequire = createRequire(require.resolve("vite/package.json"));
const esbuildBin = viteRequire.resolve("esbuild/bin/esbuild");

rmSync(releaseRoot, { recursive: true, force: true });
mkdirSync(resolve(releaseRoot, "cli"), { recursive: true });
mkdirSync(resolve(releaseRoot, "scripts"), { recursive: true });

const cliOutput = resolve(releaseRoot, "cli", "sdd.mjs");
const updaterOutput = resolve(releaseRoot, "scripts", "update-workspace.mjs");

function bundle(entry, outfile, extraArgs = []) {
  execFileSync(
    esbuildBin,
    [
      entry,
      "--bundle",
      "--platform=node",
      "--format=esm",
      "--target=node22",
      "--minify",
      "--legal-comments=none",
      ...extraArgs,
      ...(outfile === cliOutput
        ? [
            "--banner:js=import {createRequire as makeRequire} from 'node:module'; const require=makeRequire(import.meta.url);",
            "--splitting",
            "--out-extension:.js=.mjs",
            "--outdir=" + dirname(outfile),
          ]
        : [`--outfile=${outfile}`]),
    ],
    { cwd: projectRoot, stdio: "inherit" },
  );
  chmodSync(outfile, 0o755);
}

bundle(
  resolve(projectRoot, "cli", "sdd.mjs"),
  cliOutput,
  Object.keys(sourcePackage.dependencies)
    .filter((name) => !["zod", "yaml"].includes(name))
    .map((name) => "--external:" + name),
);
bundle(resolve(projectRoot, "sdd", "mcp.mjs"), resolve(releaseRoot, "cli", "sdd-mcp.mjs"), ["--packages=external"]);
bundle(resolve(projectRoot, "..", "scripts", "update-workspace.mjs"), updaterOutput);
bundle(
  resolve(projectRoot, "sdd", "interfaces", "delivery", "github.mjs"),
  resolve(releaseRoot, "cli", "github-delivery.mjs"),
);

cpSync(resolve(projectRoot, "assets", "dist"), resolve(releaseRoot, "assets", "dist"), {
  recursive: true,
});
cpSync(resolve(projectRoot, "integrations"), resolve(releaseRoot, "integrations"), { recursive: true });

const workspaceRoot = resolve(projectRoot, "..");
for (const directory of ["skills", "workflows", "templates"])
  cpSync(resolve(workspaceRoot, ".agents", directory), resolve(releaseRoot, ".agents", directory), {
    recursive: true,
    filter: (source) => basename(source) !== ".DS_Store",
  });
for (const harness of ["claude-code", "copilot"]) {
  for (const skill of ["task-understanding", "spec-driven-development", "test-driven-development"]) {
    cpSync(
      resolve(releaseRoot, ".agents", "skills", skill),
      resolve(releaseRoot, "integrations", harness, "runtime", "skills", skill),
      { recursive: true },
    );
  }
}
for (const file of ["AGENTS.md"]) cpSync(resolve(workspaceRoot, file), resolve(releaseRoot, file));

const releasePackage = {
  name: "sdd-space",
  version: sourcePackage.version || "0.0.0",
  private: true,
  type: "module",
  engines: { node: ">=22.5" },
  bin: {
    sdd: "cli/sdd.mjs",
    "sdd-mcp": "cli/sdd-mcp.mjs",
  },
  scripts: {
    start: "node --no-warnings=ExperimentalWarning cli/sdd.mjs serve",
    sdd: "node --no-warnings=ExperimentalWarning cli/sdd.mjs",
    "workspace:update": "node scripts/update-workspace.mjs",
  },
  dependencies: sourcePackage.dependencies,
};

writeFileSync(resolve(releaseRoot, "package.json"), `${JSON.stringify(releasePackage, null, 2)}\n`);
writeFileSync(
  resolve(releaseRoot, ".gitignore"),
  "node_modules/\nsdd.workspace.json\n.sdd-space/\n.vibe-kanban/\n.env\n.env.*\n",
);
