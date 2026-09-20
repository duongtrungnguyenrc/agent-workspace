---
name: co-worker
description: Work one Vibe Kanban ticket together with another workspace on another machine — divide it, agree the division, work your own part while waiting on theirs, and review each other's account of what changed.
workflow: co-work
---

# Co-worker

Use this when a ticket is being co-worked: another person running their own Vibe Kanban has been asked onto it, or has asked you onto theirs.

```bash
pnpm vk workflow co-work
pnpm vk cowork list --ticket <id>
```

**The one fact everything else follows from: you cannot see their workspace, and they cannot see yours.** Two machines, two checkouts, two agents, two sets of providers. No route exists from here to their board, their files, their run or their branch — not a restricted one, none. So anything they need to know has to be said, and anything you need from them has to be waited for.

Read the workflow document and follow it stage by stage: start at `role`, follow each stage's `next`, and at a branch pick the condition that matches. Gates decide where you stop. The document is edited by the team on the Vibe Kanban Workflows page, so it, not this file, is the authority on what happens.

At the `role` stage read **one** reference and not the other:

- [references/leader.md](references/leader.md) — you opened the co-work. You divide the work, publish the division, collect the approvals, and call the review.
- [references/participant.md](references/participant.md) — you were asked onto it. You read the plan critically, agree or ask for a change, work your parts, and publish what you changed.

## Everything runs from the command line

This matters more than it looks: it means the whole orchestration works when no provider is configured in Vibe Kanban at all. Somebody can launch Claude Code or Codex in their own workspace and drive every step from here.

```bash
vk cowork list --ticket 4                       # who is on it, roles, revision, approvals
vk cowork plan --ticket 4                       # parts: owner, status, what each waits on
vk cowork part add --ticket 4 --title "the retry path" --owner DDSXLYYH [--depends <id>]
vk cowork part set --ticket 4 --part <id> --status doing|blocked|review|done [--progress 60]
vk cowork part rm  --ticket 4 --part <id> [--force]
vk cowork publish  --ticket 4                   # leader: freeze this revision and send it
vk cowork approve  --ticket 4                   # participant: agree to what was sent
vk cowork wait     --ticket 4 --part <id>       # park until what it waits on lands
vk cowork wait     --ticket 4 --kind approval   # park until everybody has agreed
vk cowork waits    --ticket 4                   # who is parked on what, and since when
vk cowork say      --ticket 4 "…"               # into the shared conversation
```

## Three rules that are easy to break

**Never work a part that is not yours.** Your parts are the ones whose owner is this workspace's code — `vk cowork list` prints it. Two agents told to do the same thing will do it twice and then disagree about which is right.

**Never wait by looping.** `vk cowork wait` parks you: the run stops costing anything and is woken the moment the thing lands. It always returns — when what you were waiting for is not coming it tells you that instead, and then you say so and stop rather than doing their part yourself. A `sleep`-and-check loop burns tokens and still misses the moment.

**Say it as you find it.** Mark a part `done` the moment it is true, because that is what wakes whoever is waiting on you. Say anything that changes what the other side is doing when you discover it, not at the end — they have no other way of knowing.
