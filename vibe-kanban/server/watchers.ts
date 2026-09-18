import { existsSync, watch, type FSWatcher } from "node:fs";

type WorkspaceEntry = { kind: string; name: string };

export function watchWorkspaceFiles({
  agentsDir,
  workspaceRoot,
  instructionFiles,
  suppressed,
  known,
  emitWorkspace,
  classifyDiskChange,
  recordWorkspaceRevision,
  db,
  toPosix,
}: Record<string, any>) {
  let watcher: FSWatcher | null = null;
  let instructionWatcher: FSWatcher | null = null;

  if (existsSync(agentsDir)) {
    try {
      const pending = new Map<string, WorkspaceEntry>();
      let timer: ReturnType<typeof setTimeout> | null = null;
      watcher = watch(agentsDir, { recursive: true }, (_event, filename) => {
        const path = toPosix(String(filename || ""));
        const workflow = path.match(/^workflows\/(.+)\.md$/);
        const skill = path.match(/^skills\/([^/]+)(?:\/|$)/);
        const entry = workflow
          ? { kind: "workflow", name: workflow[1].split("/").pop()! }
          : skill
            ? { kind: "skill", name: skill[1] }
            : null;
        if (!entry) return;
        pending.set(`${entry.kind}:${entry.name}`, entry);
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          const kinds = new Set<string>();
          for (const [id, changedEntry] of pending) {
            const until = suppressed.get(id);
            if (until && until > Date.now()) {
              suppressed.delete(id);
              continue;
            }
            suppressed.delete(id);
            try {
              const change = classifyDiskChange(changedEntry, known);
              if (change)
                recordWorkspaceRevision(
                  db,
                  changedEntry.kind,
                  changedEntry.name,
                  change,
                  "changed outside the UI",
                  "file",
                );
            } catch (error) {
              console.error(
                `[vibe-kanban] cannot record workspace change: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
            kinds.add(changedEntry.kind === "workflow" ? "workflow" : "skills");
          }
          pending.clear();
          for (const kind of kinds) emitWorkspace(kind, "fs");
        }, 300);
      });
      watcher.on("error", (error) =>
        console.error(`[vibe-kanban] workspace watch failed: ${error.message}`),
      );
    } catch (error) {
      console.error(
        `[vibe-kanban] cannot watch ${agentsDir}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  try {
    let instructionTimer: ReturnType<typeof setTimeout> | null = null;
    const pendingInstructions = new Map<string, true>();
    instructionWatcher = watch(
      workspaceRoot,
      { recursive: false },
      (_event, filename) => {
        const file = String(filename || "");
        const name = Object.entries(
          instructionFiles as Record<string, { file: string }>,
        ).find(([, config]) => config.file === file)?.[0];
        if (!name) return;
        pendingInstructions.set(name, true);
        if (instructionTimer) clearTimeout(instructionTimer);
        instructionTimer = setTimeout(() => {
          instructionTimer = null;
          let changed = false;
          for (const instructionName of pendingInstructions.keys()) {
            const id = `instruction:${instructionName}`;
            const until = suppressed.get(id);
            if (until && until > Date.now()) {
              suppressed.delete(id);
              continue;
            }
            suppressed.delete(id);
            changed = true;
          }
          pendingInstructions.clear();
          if (changed) emitWorkspace("instructions", "fs");
        }, 300);
      },
    );
    instructionWatcher.on("error", (error) =>
      console.error(`[vibe-kanban] instruction watch failed: ${error.message}`),
    );
  } catch (error) {
    console.error(
      `[vibe-kanban] cannot watch workspace instructions: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return () => {
    watcher?.close();
    instructionWatcher?.close();
  };
}
