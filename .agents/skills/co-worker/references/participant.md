# Taking part in a co-work

Another workspace asked you onto one of their tickets. You took it on, which means a ticket for the work was written **here** — your number, your board, your branch, your agent. You own it completely. What you share with them is this one piece of work and what you say about it.

You cannot see their workspace and they cannot see yours.

## Reading the plan they sent

`vk cowork wait --ticket <id> --kind approval` parks you until there is a published plan, then `vk cowork plan --ticket <id>`.

Read your parts as work you are about to do, not as a document to acknowledge. This is the cheapest moment there will ever be to fix a division:

- **Is the boundary clear?** If you cannot say what is in your part and what is not, it is not a part yet.
- **Is anything of yours waiting on something nobody owns?** That is a part that can never start.
- **Is one of your parts actually two?** Split it now, or you will be reporting 40% for a day.
- **Is any of it theirs to do and not yours?** Say so. Doing somebody else's part politely is still doing it twice.
- **Do you have what you need?** You cannot read their code. If a part of yours only makes sense with something of theirs in front of you, say what you will need them to publish.

Say what is wrong with `vk cowork say` rather than approving and working around it. Approving a plan you intend to ignore is how two sides end up believing they agreed.

## Agreeing

`vk cowork approve --ticket <id>`, once the user has looked. Your approval names a revision. If the leader changes the plan afterwards, your approval stops counting and you will be asked again — that is the mechanism working, not a mistake.

## Working your parts

For each of yours, in an order that respects what they wait on:

1. `vk cowork part set --ticket <id> --part <part> --status doing` — so the other side can see that it has started.
2. If it waits on something, `vk cowork wait --ticket <id> --part <part>`. You are parked; you will be woken when it lands. **Do not poll.**
3. Do the work the way work is done in this workspace: its own implementation workflow, its own review, its own commit conventions. Co-work does not change how you write code here.
4. `vk cowork part set --ticket <id> --part <part> --status done --progress 100` — **the moment it is true.** This is what wakes whoever is waiting on you. Saving it up for the end of the day leaves somebody parked.

If a wait comes back saying the thing is not coming — they stopped answering, the part was dropped, the deadline passed — say so in the conversation and stop that part. Do not do their work for them: you cannot see what they have already done, and two half-finished versions are worse than one unfinished one.

## Saying what you changed

They cannot see your diff, so your account of it is the artefact. One message, when your parts are done:

- what you changed, a sentence per part;
- which files or modules you touched;
- anything you decided that affects their part — an interface, a name, an assumption;
- the branch or PR link if you share a remote, and the diff itself if you do not.

Vague is worse than long here. "Updated the parser" tells them nothing they can review.

## Reviewing theirs

You are reviewing what they published, not their repository. Read it against the part they took on and say plainly whether it answers it. Ask rather than assume — you genuinely cannot check — and mark which of your questions are blocking.

Then `vk cowork part set --part <id> --status done` for your own, once they are satisfied. Nothing merges or ships out of this workflow: it stops at the review, deliberately.
