import { Router } from "express";
import { createMentionCatalog } from "./mentions-catalog.ts";
import { MENTION_TRIGGERS, searchMentions } from "./mentions.ts";

/**
 * What the composer offers after a trigger character. Files are scoped to the workspace the session runs in when
 * there is one; skills, workflows and tickets belong to the repository, so they answer before any workspace exists
 * and a person can tag a skill without the act of typing creating anything.
 */
export function createMentionsRouter(
  deps: Record<string, any>,
  context: { db: any; persistence: any },
) {
  const router = Router();
  router.get("/mentions", (req, res, next) => {
    try {
      const trigger = String(req.query.trigger || "@");
      if (!MENTION_TRIGGERS.includes(trigger as any)) {
        res.status(400).json({ error: "unknown mention trigger" });
        return;
      }
      const workspaceId = String(req.query.workspace || "");
      let workspaceRoot = deps.workspaceRoot;
      if (workspaceId) {
        try {
          workspaceRoot = context.persistence.workspace(workspaceId).root;
        } catch {
          /* a workspace that has gone away still leaves the repository taggable */
        }
      }
      res.json(
        searchMentions(
          createMentionCatalog(deps, { db: context.db, workspaceRoot }),
          {
            trigger,
            query: String(req.query.q || ""),
            limit: Number(req.query.limit) || 20,
          },
        ),
      );
    } catch (error) {
      next(error);
    }
  });
  return router;
}
