---
name: co-work
description: Work one ticket with another Vibe Kanban workspace — divide it, agree the division, work your own part while waiting on theirs, and review each other's account of what changed.
default: false
settings:
  wait_minutes: "20"
start: role
---

# Co-work

> Start at `role` and follow each stage's `next`. A branch chooses the next stage from its conditions; `end` finishes the task.

Two people, each running their own Vibe Kanban on their own machine, working one piece of work together. **Neither workspace can see into the other.** There is no route from here to their board, their settings, their agent or their checkout — what crosses is only what the two sides deliberately say about this one ticket. Everything below is written for that: never assume you can read their code, run their tests, or check their branch.

Holds for every stage:

- `vk cowork …` is how you do all of this, and it works whether or not a provider is configured here. Read `vk --help` if a flag is unfamiliar rather than guessing.
- **Never work a part that is not yours.** Two agents told to do the same thing do it twice and then disagree about it. Your parts are the ones whose owner is this workspace's code.
- **Never wait by looping.** `vk cowork wait` parks you and returns when the thing lands — or when it is not coming. A polling loop burns tokens and still misses the moment.
- Anything the other side needs to know has to be **said**: `vk cowork say`. They cannot see your files, your run, or your ticket.
- Read `references/leader.md` or `references/participant.md` for your role, once, at the `role` stage. Do not read the other one.

## Which side am I on

> key: `role` · type: `branch`
>
> - **Leader: this workspace opened the co-work** → `divide`
> - **Participant: another workspace asked this one onto the ticket** → `await-plan`

`vk cowork list --ticket <id>` says `yourRole` for each link. Read the matching reference now — `references/leader.md` or `references/participant.md` — and not the other one.

## Divide the work

> key: `divide` · gate: `none` · next: `publish`

Leader only. Propose which part of the ticket belongs to which workspace, and what each part cannot start before.

Where a model is configured in Vibe Kanban, **Divide the work** in the co-work panel proposes it. Where one is not, write the parts yourself with `vk cowork part add` — the reference says what makes a good boundary and what makes a bad one.

Prefer parts that do not wait on each other. Where one genuinely cannot start before another, say so with `--depends` rather than splitting along a seam that is not there.

## Put it in front of everybody

> key: `publish` · gate: `approval` · next: `await-approval`

Leader only. Read the plan back (`vk cowork plan --ticket <id>`) and check it against the ticket: every part owned, no part overlapping another, nothing waiting on something that will never be done. Stop for the user's approval, then `vk cowork publish --ticket <id>`, which freezes it as a revision the other side can agree to.

## Wait for everybody to agree

> key: `await-approval` · gate: `none` · next: `execute`

Leader only. `vk cowork wait --ticket <id> --kind approval`. You will be told when everybody has approved, or when somebody is not answering.

If a participant asks for a change, make it and publish again — an amended plan is a new revision and the old approvals stop counting, which is the point.

## Read the plan they sent

> key: `await-plan` · gate: `none` · next: `review-plan`

Participant only. `vk cowork wait --ticket <id> --kind approval` returns when there is a published plan to look at. Then `vk cowork plan --ticket <id>`.

## Agree, or ask for a change

> key: `review-plan` · gate: `approval` · next: `execute`

Participant only. Read your parts as work you are about to do: is the boundary clear, is anything of yours waiting on something nobody owns, is a part actually two parts? Say what is wrong with `vk cowork say` rather than approving and working around it — this is the cheapest moment to fix a division.

Stop for the user's approval, then `vk cowork approve --ticket <id>`.

## Work your own parts

> key: `execute` · gate: `none` · next: `publish-changes`

Both sides, at the same time, each on its own machine.

For each of your parts, in an order that respects what they wait on:

1. `vk cowork part set --ticket <id> --part <part> --status doing`
2. If it waits on something: `vk cowork wait --ticket <id> --part <part>`. You will be woken when it lands. If you are told it is not coming, say so and stop — do not do their part yourself.
3. Do the work, following this workspace's own implementation workflow for how code is written, reviewed and committed here.
4. `vk cowork part set --ticket <id> --part <part> --status done --progress 100`. This is what wakes whoever is waiting on you, so do it as soon as it is true and not at the end of the day.

Say anything you find that changes what the other side is doing, as you find it — not at the end.

## Say what you changed

> key: `publish-changes` · gate: `none` · next: `cross-review`

Both sides. They cannot see your diff, so the account **is** the artefact. Post one message with:

- what you changed, in a sentence per part;
- the files or modules you touched;
- anything you decided that affects their part;
- a link to the branch or PR if there is a remote you both reach, and the diff itself if there is not.

`vk cowork say --ticket <id> --kind review "…"`.

## Review each other

> key: `cross-review` · gate: `local_review` · next: `end`

Both sides. Read their account and say plainly whether it answers the part they took on. You are reviewing **what they published**, not their repository — so ask rather than assume, and say which of your questions are blocking.

Mark your own side `review` while you are being reviewed, and `done` only once the other side has said it is satisfied. Stop here: nothing merges, closes or ships out of this workflow.
