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

const cliOutput = resolve(releaseRoot, "cli", "vibe-kanban.mjs");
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
      `--outfile=${outfile}`,
    ],
    { cwd: projectRoot, stdio: "inherit" },
  );
  chmodSync(outfile, 0o755);
}

bundle(resolve(projectRoot, "cli", "index.mjs"), cliOutput, [
  "--packages=external",
]);
bundle(
  resolve(projectRoot, "sdd", "cli.mjs"),
  resolve(releaseRoot, "cli", "sdd.mjs"),
  ["--packages=external"],
);
bundle(
  resolve(projectRoot, "sdd", "mcp.mjs"),
  resolve(releaseRoot, "cli", "sdd-mcp.mjs"),
  ["--packages=external"],
);
bundle(
  resolve(projectRoot, "..", "scripts", "update-workspace.mjs"),
  updaterOutput,
);

cpSync(
  resolve(projectRoot, "assets", "dist"),
  resolve(releaseRoot, "assets", "dist"),
  {
    recursive: true,
  },
);

const workspaceRoot = resolve(projectRoot, "..");
for (const directory of ["skills", "workflows", "templates"])
  cpSync(
    resolve(workspaceRoot, ".agents", directory),
    resolve(releaseRoot, ".agents", directory),
    {
      recursive: true,
      filter: (source) => basename(source) !== ".DS_Store",
    },
  );
for (const file of ["AGENTS.md"])
  cpSync(resolve(workspaceRoot, file), resolve(releaseRoot, file));

const releasePackage = {
  name: "vibe-kanban",
  version: sourcePackage.version || "0.0.0",
  private: true,
  type: "module",
  engines: { node: ">=22.5" },
  bin: {
    "vibe-kanban": "cli/vibe-kanban.mjs",
    sdd: "cli/sdd.mjs",
    "sdd-mcp": "cli/sdd-mcp.mjs",
  },
  scripts: {
    start: "node --no-warnings=ExperimentalWarning cli/vibe-kanban.mjs serve",
    vk: "node --no-warnings=ExperimentalWarning cli/vibe-kanban.mjs",
    "workspace:update": "node scripts/update-workspace.mjs",
  },
  dependencies: sourcePackage.dependencies,
};

writeFileSync(
  resolve(releaseRoot, "package.json"),
  `${JSON.stringify(releasePackage, null, 2)}\n`,
);
writeFileSync(
  resolve(releaseRoot, ".gitignore"),
  "node_modules/\n.vibe-kanban/\n.env\n.env.*\n",
);
// The README a person meets on the public repository. It is a real Markdown file rather than a string in here,
// because it is the setup guide and wants to be edited, reviewed, and previewed like any other document.
cpSync(
  resolve(projectRoot, "..", "PUBLIC_README.md"),
  resolve(releaseRoot, "README.md"),
);
