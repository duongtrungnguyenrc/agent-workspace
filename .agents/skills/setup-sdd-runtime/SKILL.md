---
name: setup-sdd-runtime
description: Install or troubleshoot local SDD hooks and MCP for Antigravity, Claude Code, Codex or Copilot. Skip for ordinary ticket work.
---

# Set Up SDD Runtime

Install only the requested harness for the selected workspace. This is a setup workflow, not an execution policy: once installed, native hooks and the SDD runtime manage context and ticket gates without loading this skill.

## Inspect

1. Resolve the absolute SDD workspace root and the release root separately. In the development repo, the release is built by `pnpm --filter sdd-space run build:release` into `sdd-space/release/`; in a release checkout, its root contains `cli/` and `integrations/`. Check both CLI entry points and any plugin required by the selected harness. Build only if the local dev release is missing or stale; do not download or upgrade a harness without authorization.
2. Check the harness version, active configuration scope, existing hook and MCP registrations, and the executables available to the harness process. Reuse the existing workspace and its configured database; leave `SDD_DB` unset for the default. Do not seed data. If the harness or an existing conflicting registration is ambiguous, ask before changing it.
3. Read only the requested harness section of the release setup instructions in `public/README.md` in the dev checkout or the release README. Prefer workspace-local registration. Preserve other entries, recognize an already-correct registration as a no-op, and report a conflicting `sdd_workspace` entry rather than silently replacing it. Do not add machine paths to tracked files or change global configuration without approval.

## Register

| Harness            | Native setup                                                                                                                                                                                                                                 | Workspace MCP                                                                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Google Antigravity | Run `sdd agent-hooks install --harness antigravity` in the workspace. Check the sdd-space entry in `.agents/hooks.json` with `/hooks` in agy. Remove it with `sdd agent-hooks uninstall --harness antigravity`.                              | Merge `mcpServers.sdd_workspace` into `.agents/mcp_config.json` with command `sdd-mcp` and args `["--workspace"]`.                             |
| Claude Code        | Add the release `integrations/claude-code` marketplace and install `sdd-space-runtime@sdd-space-local`, both with `--scope local`.                                                                                                           | `claude mcp add --scope local sdd_workspace -- sdd-mcp --workspace`                                                                            |
| Codex CLI          | Prefer the plugin from `integrations/codex` only if the current `CODEX_HOME` scope is acceptable. For workspace-only setup, use `sdd agent-hooks install --harness codex`. Never run both registrations.                                     | Merge `[mcp_servers.sdd_workspace]` into workspace `.codex/config.toml` and forward the documented SDD environment variables.                  |
| GitHub Copilot CLI | Launch with `copilot --plugin-dir <release>/integrations/copilot/runtime`. Use `userPromptTransformed` support; CLI 1.0.120 is a verified reference, not a version pin.                                                                      | Configure `sdd_workspace` in `/mcp`, or pass a launch-scoped `--additional-mcp-config` containing the same stdio server.                       |
| VS Code Copilot    | Select **Copilot**, then use **Agent Customizations > Plugins > Workspace** to install from the local Copilot plugin folder, or register it under workspace `chat.pluginLocations` if supported. Do not use the deprecated **Local** target. | Use a workspace `.vscode/mcp.json` entry named `sdd_workspace` (`type: stdio`) or reuse an equivalent server supplied by the plugin, not both. |

The stdio server runs `sdd-mcp --workspace`. If the harness cannot resolve `sdd` or `sdd-mcp`, provide a workspace-local PATH at launch or use an absolute Node executable and the corresponding bundled `cli/sdd.mjs` or `cli/sdd-mcp.mjs` path in local configuration. If adapting hooks for local paths, use a workspace-local copy of the manifest and preserve its events and matchers. Do not edit the release payload or install global shims as a shortcut.

Set `SDD_WORKSPACE` consistently for hooks and MCP. Use `SDD_AGENT_WORKFLOW=work` to opt into graph intake or `read-only` for a session without hook-driven ticket work. Pass `SDD_AGENT_TICKET_ID` and `SDD_ASSIGNMENT_TOKEN` only through the process environment for an existing assignment; never persist tokens in config, prompts, or reports. Keep trust and permissions with the user: do not auto-trust a workspace, auto-allow tools, or bypass organization policy. Copilot Cloud is outside this local setup.

Check `sdd config --json` and MCP `workspace_config_get` against the same workspace. Startup creates `sdd.workspace.json` when missing. Verify source roots and the three approval flags. Check optional `parallel.command` and `delivery.command` only for the requested capabilities. Use an isolated fixture to check `workflow_run_get` and resume after a fresh process.

Verify both pre/post matchers for shell, edit and MCP tools. Native hooks classify direct managed lifecycle commands, including implementation start, progress updates, verification, review request and `sdd tdd-check`. Managed TDD must use `--ticket <id>` with the assigned execution input. A standalone `--root` replay remains useful for independent verification but cannot unlock a managed ticket. Keep the MCP/service gate enabled because it is the enforcement boundary when a harness hook is skipped.

## Verify and report

1. Validate config and paths. In the selected harness, confirm one registration for the plugin or standalone hook and confirm `sdd_workspace` exposes its tools. Call a read-only tool such as `ticket_list`; an empty result is valid for a fresh workspace. A stdio probe confirms the server, not harness discovery.
2. Start a fresh work-mode session and check that the native prompt hook supplies context for an existing `SDD-<id>` or returns graph intake without a match. Inspect native hook diagnostics or use isolated synthetic data and a loopback model to verify model input. Do not use a real ticket for a write or denial test without authorization.
3. Report scope, changed local config, exact verification results, and a launch or reload instruction. Distinguish installed, MCP reachable, and hook executed. If the editor, trust prompt, or harness cannot be checked, report it as pending. For rollback, remove only entries added for this workspace or stop passing the launch flags; keep the database and unrelated registrations.
