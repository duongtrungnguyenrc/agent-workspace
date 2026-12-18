# Local execution boundary

SDD Space provides authenticated project MCP and run-scoped MCP to external coding agents. The agent host controls model access, process isolation and network policy.

```mermaid
flowchart LR
  Host["External agent host"] --> MCP["SDD MCP tools"]
  MCP --> Engine["SDD Engine"]
  Human["Reviewer"] --> API["Local API / Kanban"]
  API --> Engine
  Engine --> SQLite[("SQLite")]
  Engine --> Evidence["Managed verification and Git delivery"]
```

- Workspace API and Socket.IO bind to loopback by default. LAN access is authenticated. Connector credentials are encrypted in a separate vault.
- Project MCP is scoped by the developer session; run MCP is constrained by the machine credential, lease, current checkpoint and tool policy.
- The engine verifies managed Git and evidence operations against exact revision, worktree and policy bindings.
- Arbitrary shell, filesystem and network actions outside the managed operations depend on the external host's sandbox and permissions. Strict enforcement requires testing that boundary for the deployed host.

See [SDD security verification](sdd-security-verification.md).
