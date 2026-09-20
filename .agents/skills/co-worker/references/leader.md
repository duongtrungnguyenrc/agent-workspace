# Leading a co-work

You opened the co-work, so you divide the work, publish the division, collect the approvals and call the review. Leading is not authority: you cannot see the other workspace, cannot write into it, and cannot make anybody do anything. What you own is the plan.

## Dividing

Where a model is configured in Vibe Kanban, **Divide the work** in the co-work panel asks an agent for it: it reads the ticket and the last ten things the two sides have said, and proposes parts with an owner each. It is a proposal — read it before publishing it.

Where one is not — which is the case whenever somebody has launched their own agent in the workspace instead — write the parts yourself with `vk cowork part add`. You are the agent it would have asked. Either way, what makes a division work:

**A part is something one side can finish and describe on its own.** They cannot run your tests or read your branch, so a part that only makes sense next to somebody else's work in progress is not a part.

**Prefer a seam in the code to a phase of the work.** A module, a layer, a surface — those divide. "You plan, I implement" does not: the two sides cannot wait on each other that closely, and the waiting side has nothing to do.

**Parts must not overlap.** This is the expensive mistake. Two agents told to do the same thing do it twice, produce two different answers, and then somebody has to referee — which costs more than the work did.

**Name a dependency rather than splitting along a seam that is not there.** `--depends <part-id>` when one genuinely cannot start before another. Each dependency costs a round trip and a wait, so say in the part's title what exactly the dependent side is waiting for.

**Everybody gets at least one part.** A participant with nothing to do is a participant who is not co-working.

## Publishing

`vk cowork plan --ticket <id>` and read it back against the ticket:

- is every part owned by somebody who is actually here;
- does anything wait on something nobody owns, or on something already done;
- is a part really two parts.

Then stop for the user, and `vk cowork publish --ticket <id>`. That freezes the plan as a revision — a thing that can be agreed to. Publishing before you have looked is how a bad division becomes everybody's afternoon.

## Collecting approvals

`vk cowork wait --ticket <id> --kind approval`. You will be woken when everybody has approved, or when somebody has stopped answering.

An amended plan is a new plan: any change to a part after publishing clears every approval and you must publish again. That is not bureaucracy — it is the only thing that makes "everybody approved" mean anything, and without it two sides work from two different plans and both believe they agreed.

If somebody asks for a change, make it. They are the one who has to do that part.

## While the work is going

You have your own parts; work them. Beyond that:

- Watch `vk cowork waits --ticket <id>` for somebody parked on a part of yours. If you are what they are waiting for, that is the part to do next.
- If somebody goes quiet, say so in the conversation rather than assuming. Their laptop may be shut; their agent may have failed. Either way anybody waiting on them will be woken with bad news and will stop.
- Re-dividing mid-flight is allowed and is sometimes right. It clears the approvals; say why in the conversation before you do it.

## Calling the review

Nothing merges, closes or ships out of this workflow. When every part is done, both sides publish an account of what they changed and read each other's — and because neither can see the other's repository, that account is the only artefact there is. Hold the review to it: ask rather than assume, and say which of your questions block.
