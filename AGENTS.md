1. Implement SDD Space in the root repository following the project plan. Use the repository's skills to develop this workspace.
2. Create or update a tracking ticket before each refactoring slice. For the workspace restructure, use `vibe-kanban/docs/workspace-restructure.md` to track work locally. For other SDD work, update the relevant Notion ticket during execution unless the user directs otherwise.
3. Set a goal for the restructure and work through it autonomously. Split work into focused, separately verified commits and reference the corresponding tracker item in each commit.
4. Name features, files, interfaces, and commands by responsibility. Avoid “legacy” and “new” as naming labels. Preserve existing public interfaces and stored data while restructuring shared behavior.
5. Record scope, status, verification evidence, and remaining acceptance criteria in the tracker. Close each item after its acceptance criteria pass.
6. Use SDD Space as the product name, `pnpm sdd` as the CLI and `SDD-<id>` as the displayed ticket identifier. Use `sdd ticket` for ticket lifecycle commands and `sdd:<script>` for workspace scripts.
