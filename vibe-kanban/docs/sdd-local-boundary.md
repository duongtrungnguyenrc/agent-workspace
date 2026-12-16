# Local execution boundary

Draft for [E0.2](https://app.notion.com/p/b9c5abba56b383078fab81f02286c3f5) and [Gate A](https://app.notion.com/p/42f5abba56b3810ba853cd87ae7bf794). Evidence comes from the existing local application and its regression tests.

```mermaid
flowchart LR
  Human[Developer or reviewer] --> CLI
  Human --> API[Express API and Kanban]
  CLI --> DB[(Local SQLite)]
  API --> DB
  API --> Gateway
  Gateway --> Vault[Credential vault]
  Gateway --> Runtime[Local agent runtime]
  Runtime --> Workspace[Worktree and Git]
  Runtime -. Runtime and host policy .-> Host[Host filesystem and network]
  Source[External source or repository content] --> Context[Proposed SDD context compiler]
  Context --> Gateway
```

| Boundary                                                  | Observed protection                                                                                                             | Evidence still required                                                                                                                                                                        |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser or LAN client to API, proxy, and Socket.IO        | Loopback is the default. LAN binding requires explicit enablement and configured authentication.                                | Review how actor identity and project permissions reach future SDD approval and execution operations.                                                                                          |
| Gateway to credential vault and provider                  | Vault tests verify encrypted storage and masked metadata. Logging and public error tests verify redaction for covered shapes.   | Verify secrets and Git credentials are absent from runtime environments, tool results, and evidence records unless explicitly needed.                                                          |
| Agent runtime to worktree, subprocesses, and network      | Adapter tests exercise policy translation, approval handling, cancellation, and rejection of unsupported restrictions.          | Demonstrate containment with isolated temporary workspaces and installed runtime versions. Verify the effect of process inheritance and filesystem links under the selected host policy.       |
| Local CLI and API to SQLite                               | The CLI and server share a local database. The backup and migration tests cover snapshots, rollback, and recovery on a fixture. | Establish file ownership and ACL requirements for SQLite, worktrees, backup files, and key material. Same-user processes remain within the local trust boundary.                               |
| Source content and agent claims to trusted project intent | The v0 inference input schema rejects caller-supplied trust and lifecycle labels.                                               | Wire ingestion to typed provenance, verify pinned revisions and scopes, and require an authorized decision before promotion to trusted intent or execution.                                    |
| SDD-managed execution and Git delivery                    | The current Gateway reports runtime events and supports approvals in existing runtime flows.                                    | Require a server-owned Context Session, a current approved ticket revision, and authorization for the project, run, and step. Record denied operations and test failures of each prerequisite. |

For the pilot proposal, use advisory mode until the selected runtime and OS establish a tested execution boundary. Managed execution should default to deny for actions outside the pinned project policy. Bind approval to the exact revision and hash, keep policy and the vault outside agent-writable paths, and scope execution to a registered action, an isolated worktree, a minimal environment, and explicit time and network limits. Source snapshots and agent reports enter as attributed evidence. The application assigns trust according to actor and provenance.

## Installed runtime measurements

The same synthetic SDD Context Bundle and Context Session reached both
installed adapters without alteration. The application schema accepted the
fixture's Agent Ticket and returned revision. Each adapter resumed its saved
session after restart and retained the context and new feedback. Run the
probes from the repository root to reproduce the measurements. The tests used
macOS 13.7.8 on x86_64, Codex CLI 0.154.0, Claude Agent SDK 0.3.274, and
local fixture providers.

| Capability                    | Codex App Server                                                                                                                                                                                                                    | Claude Agent SDK                                                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Context and draft             | The fixture provider received the exact serialized context. The probe accepted valid drafts and rejected a malformed draft.                                                                                                         | The fixture provider received the exact serialized context. The probe validated the initial and revised drafts.           |
| Resume                        | A new App Server process resumed the same thread and carried the original context and new feedback.                                                                                                                                 | A new SDK process resumed the recorded session and carried the original context and new feedback.                         |
| Command approval              | The real adapter received a host approval request. Declining it prevented the requested canary write and produced a failed command event.                                                                                           | Permission and cancellation are covered by the SDK contract suite. The live fixture measured draft generation and resume. |
| Command observation           | The approved workspace policy allowed the compound-command control write. The App Server emitted no command lifecycle for that call, although the provider received its tool result.                                                | Tool events are covered by the SDK contract suite.                                                                        |
| Filesystem and subprocess     | The workspace control write succeeded. Writes outside the workspace and through a symlink from a nested subprocess were absent. A read of the outside synthetic file succeeded.                                                     | Installed-runtime containment remains open.                                                                               |
| Credential and network policy | Codex's built-in shell credential-name exclusions kept the synthetic provider key out of the tested shell. The restricted command did not reach the fixture's loopback endpoint, and provider requests omitted the web-search tool. | Installed-runtime credential and network containment remain open.                                                         |

The Gateway now supplies the top-level Codex web-search setting and enables
Codex's default credential-name exclusions without replacing configured
shell filters. The credential probe covers conventional key names.
Arbitrarily named secrets, secrets on disk, and host and provider actions
outside the tested shell require separate evidence.
[Codex configuration reference](https://developers.openai.com/codex/config-reference)

Codex is the proposed first candidate for advisory use with SDD-managed
approval checks. The compound-command observation gap and the verified outside
read remain rollout constraints. Gate A still requires engineering and
security approval, an end-to-end project pilot through the SDD workflow, and
an explicit enforcement decision. Strict isolation remains open.
