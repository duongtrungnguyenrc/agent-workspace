import { Router } from "express";
import {
  diffReview,
  planReview,
  questionAnswer,
  relatedFiles,
  runDigest,
  ticketDiff,
  ticketDraft,
  triage,
  workflowReview,
} from "./features.ts";
import { telemetrySummary, workflowTelemetry } from "./telemetry.ts";

/**
 * Suggestions are asked for explicitly and applied by a person. Every route here either produces a card or changes the
 * status of one; none of them writes to a ticket, a plan or a run.
 */
export function createAssistRouter(
  assist: any,
  deps: {
    db: any;
    embeddings: any;
    ticket: (id: number) => any;
    workspaceRoot: () => string;
    workflow: (name: string) => { name: string; document: string } | null;
  },
) {
  const router = Router();

  router.get("/assist", (req, res) => {
    const subjectType = String(req.query.subjectType || "");
    const subjectId = String(req.query.subjectId || "");
    if (!subjectType || !subjectId)
      return res
        .status(400)
        .json({ error: "subjectType and subjectId are required" });
    res.json({
      available: assist.available(),
      suggestions: assist.list(
        subjectType,
        subjectId,
        req.query.kind ? String(req.query.kind) : undefined,
      ),
    });
  });

  router.post("/assist/:id/:decision", (req, res, next) => {
    try {
      const decision =
        req.params.decision === "accept"
          ? "accepted"
          : req.params.decision === "dismiss"
            ? "dismissed"
            : null;
      if (!decision) return res.status(404).json({ error: "unknown decision" });
      res.json(assist.resolve(req.params.id, decision));
    } catch (error) {
      next(error);
    }
  });

  router.post("/assist/run-triage", async (req, res, next) => {
    try {
      const digest = runDigest(
        assist.persistence,
        String(req.body.runId || ""),
      );
      res.status(201).json(
        await assist.suggest({
          kind: triage.kind,
          subjectType: "run",
          subjectId: String(req.body.runId || ""),
          system: triage.system,
          prompt: triage.prompt(digest),
          expectJson: true,
          shape: triage.shape,
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  /**
   * A ticket drafted from a sentence, handed straight back rather than stored. Nothing is created here: the answer
   * fills in the composer and a person decides what to submit.
   */
  router.post("/assist/ticket-draft", async (req, res, next) => {
    try {
      const request = String(req.body.request || "").trim();
      if (!request)
        return res
          .status(400)
          .json({ error: "say what the ticket should be about" });
      const context = {
        types: (req.body.types as string[]) || ["group", "feature", "task"],
        kinds: (req.body.kinds as string[]) || [],
      };
      const answer = await assist.ask({
        kind: ticketDraft.kind,
        subjectType: "composer",
        subjectId: "new",
        system: ticketDraft.system,
        prompt: ticketDraft.prompt(request, context),
        expectJson: true,
      });
      const draft = ticketDraft.shape(answer.json, context);
      if (!draft)
        return res.status(502).json({
          error: "the model did not answer in the shape a ticket needs",
        });
      res.json({ ...draft, modelId: answer.modelId });
    } catch (error) {
      next(error);
    }
  });

  router.post("/assist/plan-review", async (req, res, next) => {
    try {
      const ticket = deps.ticket(Number(req.body.ticketId));
      if (!String(ticket.execution_plan || "").trim())
        return res
          .status(400)
          .json({ error: "the ticket has no execution plan to review" });
      res.status(201).json(
        await assist.suggest({
          kind: planReview.kind,
          subjectType: "ticket",
          subjectId: ticket.id,
          ticketId: ticket.id,
          system: planReview.system,
          prompt: planReview.prompt(ticket),
          expectJson: true,
          shape: planReview.shape,
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.post("/assist/diff-review", async (req, res, next) => {
    try {
      const ticket = deps.ticket(Number(req.body.ticketId));
      const diff = ticketDiff(deps.workspaceRoot(), ticket);
      if (!diff.text) return res.status(400).json({ error: diff.reason });
      res.status(201).json(
        await assist.suggest({
          kind: diffReview.kind,
          subjectType: "ticket",
          subjectId: ticket.id,
          ticketId: ticket.id,
          system: diffReview.system,
          prompt: diffReview.prompt(ticket, diff.text),
          expectJson: true,
          shape: diffReview.shape,
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.post("/assist/question-answer", async (req, res, next) => {
    try {
      const ticket = deps.ticket(Number(req.body.ticketId));
      const question = String(req.body.question || "").trim();
      if (!question)
        return res.status(400).json({ error: "question is required" });
      const category = String(req.body.category || "");
      const position = Number(req.body.position || 0);
      res.status(201).json(
        await assist.suggest({
          kind: questionAnswer.kind,
          subjectType: "question",
          subjectId: `${ticket.id}:${category}:${position}`,
          ticketId: ticket.id,
          system: questionAnswer.system,
          prompt: questionAnswer.prompt(
            ticket,
            question,
            relatedFiles(deps.workspaceRoot(), question, ticket),
          ),
          expectJson: true,
          shape: questionAnswer.shape,
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.get("/workflow-telemetry", (req, res, next) => {
    try {
      res.json({
        available: assist.available(),
        ...workflowTelemetry(deps.db, { since: Number(req.query.since) || 90 }),
      });
    } catch (error) {
      next(error);
    }
  });

  router.post("/assist/workflow-review", async (req, res, next) => {
    try {
      const name = String(req.body.name || "");
      const workflow = deps.workflow(name);
      if (!workflow)
        return res.status(404).json({ error: "workflow not found" });
      const telemetry = workflowTelemetry(deps.db, {
        since: Number(req.body.since) || 90,
      });
      if (!telemetry.tickets)
        return res.status(400).json({
          error:
            "no tickets in this window, so there is nothing to learn from yet",
        });
      res.status(201).json(
        await assist.suggest({
          kind: workflowReview.kind,
          subjectType: "workflow",
          subjectId: name,
          system: workflowReview.system,
          prompt: workflowReview.prompt(
            name,
            workflow.document,
            telemetrySummary(telemetry),
          ),
          expectJson: true,
          shape: workflowReview.shape,
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  /**
   * Meaning rather than words. The index is refreshed on demand because embedding a board is cheap only when it skips
   * what has not changed, and the caller falls back to the search that always worked when no embedding model exists.
   */
  router.post("/search/semantic", async (req, res, next) => {
    try {
      const query = String(req.body.query || "").trim();
      if (!query) return res.status(400).json({ error: "query is required" });
      if (!deps.embeddings.available())
        return res.json({ available: false, matches: [] });
      await deps.embeddings.index(
        deps.db
          .prepare(
            "SELECT id, title, kind, raw_requirement, specification FROM tickets",
          )
          .all(),
      );
      const matches = await deps.embeddings.search(
        query,
        Number(req.body.limit) || 10,
      );
      res.json({ available: true, matches: matches || [] });
    } catch (error) {
      next(error);
    }
  });

  router.post("/search/duplicates", async (req, res, next) => {
    try {
      const ticket = deps.ticket(Number(req.body.ticketId));
      if (!deps.embeddings.available())
        return res.json({ available: false, matches: [] });
      await deps.embeddings.index(
        deps.db
          .prepare(
            "SELECT id, title, kind, raw_requirement, specification FROM tickets",
          )
          .all(),
      );
      const matches = (await deps.embeddings.similarTo(ticket)) || [];
      const titles = new Map(
        deps.db
          .prepare("SELECT id, title, status FROM tickets")
          .all()
          .map((row: any) => [row.id, row]),
      );
      res.json({
        available: true,
        matches: matches.map((match: any) => ({
          ...match,
          ...(titles.get(match.ticketId) || {}),
        })),
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
