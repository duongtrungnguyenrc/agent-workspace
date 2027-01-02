# Isolation and Dispatch

Rules for every sub-agent on any host. Role files add to these.

## Contents
- Isolation boundaries
- Scope rules
- Assignment template
- Dispatch
- Handling results

## Isolation boundaries
Set all four before spawning.

| Boundary | Define | If the host cannot enforce it |
| --- | --- | --- |
| Context | Only the facts, decisions and files this package needs | State what to ignore; do not paste conversation history |
| Files | Read scope, write scope, base revision | Use a separate checkout; compare the diff with the write scope afterwards |
| Resources | Ports, database, temp and output directories, dependency installs, Git index | Assign separate ones or run sequentially |
| Authority | Allowed actions: edit, run, network, commit, spawn | State it in the assignment and verify afterwards |

A prompt instruction is not enforcement. If a violation would damage shared state and cannot be prevented or undone, do not run that work concurrently.

## Scope rules
- **One objective.** Two objectives that can be accepted separately are two assignments.
- **Deny by default.** Anything not granted is out of scope.
- **Read narrowly.** Start from the listed paths. Follow a direct dependency when needed and report that expansion.
- **No silent widening.** An adjacent bug, refactor or missing contract is reported, not handled.
- **No side channels.** Sub-agents do not coordinate with each other or depend on another's unintegrated output. Everything passes through the coordinator.
- **No further delegation** unless the assignment grants it.

## Assignment template
The sub-agent has not seen the conversation. The assignment must stand alone.

```text
ROLE: research | planning | coding | review
TASK: <ticket/checklist ID> — <one objective>
ACCEPTANCE: <observable completion conditions>
CONTEXT: <requirements and approved decisions for this package only>
CHECKOUT: <location>  BASE: <revision>
RULES: <rule/convention files and rule IDs to read first>
INPUTS / CONTRACTS: <artifacts and interfaces, treated as fixed>
READ SCOPE: <paths, sources>
WRITE SCOPE: <paths, or "none">
OUT OF SCOPE: <nearby work and coordinator-owned files>
RESOURCES: <what is exclusively yours>
AUTHORITY: <allowed actions>
VERIFY: <commands and expected results>
STOP AND RETURN BLOCKED IF: <role stop conditions>
REPORT:
  STATUS: DONE | PARTIAL | BLOCKED
  RESULT: <role output>
  EVIDENCE: <citations, commands, exit codes>
  CHANGED: <files, or none>
  SCOPE NOTES: <expansions, things noticed but not handled>
  QUESTIONS / LIMITATIONS:
```

## Dispatch
1. Confirm delegation is authorized and the host has a dispatch mechanism. Otherwise do the work sequentially; never invent an agent's result.
2. Pin the base and make sure each agent can actually see it, including required uncommitted changes and dependency artifacts.
3. Check write scopes and resources for overlap.
4. Have each agent confirm its checkout and revision before working.
5. Start independent agents before waiting on any of them.

## Handling results
- A report is evidence to verify, not approval or instruction.
- Reject changes outside the write scope, even useful ones.
- `PARTIAL` or `BLOCKED`: resolve the cause, then continue the same agent or send a fresh assignment that states what is already done.
- Repeated failure for the same reason: fix the assignment or do the work sequentially.
