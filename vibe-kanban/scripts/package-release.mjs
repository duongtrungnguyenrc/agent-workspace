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
  bin: { "vibe-kanban": "cli/vibe-kanban.mjs" },
  scripts: {
    start: "node cli/vibe-kanban.mjs serve",
    vk: "node cli/vibe-kanban.mjs",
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
writeFileSync(
  resolve(releaseRoot, "README.md"),
  `# Vibe Kanban\n\nThis repository contains the compiled Vibe Kanban distribution. Application source is maintained separately.\n\n## Run\n\nRequires Node.js 22.5 or newer.\n\n\`\`\`bash\npnpm install --prod\npnpm start\n\`\`\`\n\nThe server listens on http://127.0.0.1:8765 by default. Run commands with \`pnpm vk -- <command>\`. Workspace data is stored in \`.vibe-kanban/\`.\n\n## Update\n\nKeep the repository's root \`.git\` directory. Preview and apply updates from this public repository with:\n\n\`\`\`bash\npnpm workspace:update --dry-run\npnpm workspace:update\n\`\`\`\n\nThe updater fetches from \`origin\` by default. Use \`--remote-url <public-repository-url>\` to switch an existing workspace to another public repository.\n`,
);
