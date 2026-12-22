import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import { conflictFeedbackReport, conflictFeedbackReportInput } from "../contracts/conflict-feedback-report.ts";
import { createLocalProjectAuthority } from "./local-project-authority.ts";
import { readTransaction } from "./transaction.ts";

export function createConflictFeedbackReports(db: DatabaseSync) {
  const authority = createLocalProjectAuthority(db);
  const groups = db.prepare(`
    WITH eligible AS (
      SELECT e.sequence, e.run_id, e.actor_id, date(e.occurred_at) AS day,
        json_extract(e.payload, '$.conflictFeedback.configuration') AS configuration,
        json_extract(e.payload, '$.conflictFeedback.ruleVersion') AS rule_version,
        json_extract(e.payload, '$.conflictFeedback.classification') AS classification,
        json_extract(e.payload, '$.conflictFeedback.severity') AS severity,
        json_extract(e.payload, '$.conflictFeedback.ranking.rankScore') AS rank_score,
        json_extract(e.payload, '$.conflictFeedback.ranking.sensitivity') AS sensitivity,
        json_extract(e.payload, '$.conflictFeedback.conflict.contentHash') AS conflict_hash,
        json_extract(e.payload, '$.conflictFeedback.disposition') AS disposition
      FROM sdd_workflow_runs r
      JOIN sdd_workflow_events e ON e.run_id = r.id
      WHERE r.project_id = $project
        AND e.type IN ('conflict.feedback', 'conflict.resolved')
        AND e.actor_id IS NOT NULL
        AND json_type(e.payload, '$.conflictFeedback') = 'object'
        AND julianday(e.occurred_at) >= julianday($from)
        AND julianday(e.occurred_at) < julianday($to)
    ), latest AS (
      SELECT *, row_number() OVER (
        PARTITION BY day, run_id, actor_id, conflict_hash,
          CASE WHEN disposition = 'resolve' THEN sequence ELSE 0 END
        ORDER BY sequence DESC
      ) AS position
      FROM eligible
    )
    SELECT day, configuration, rule_version, classification, severity,
      rank_score, sensitivity, count(*) AS actions,
      sum(CASE WHEN position = 1 AND disposition = 'confirm' THEN 1 ELSE 0 END) AS confirmed,
      sum(CASE WHEN position = 1 AND disposition = 'dismiss' THEN 1 ELSE 0 END) AS dismissed,
      sum(CASE WHEN disposition = 'resolve' THEN 1 ELSE 0 END) AS resolved
    FROM latest
    GROUP BY day, configuration, rule_version, classification, severity, rank_score, sensitivity
    ORDER BY day DESC, configuration, rule_version, classification, severity, rank_score, sensitivity
    LIMIT 101 OFFSET $offset
  `);
  const legacy = db.prepare(`
    SELECT count(*) AS count
    FROM sdd_workflow_runs r
    JOIN sdd_workflow_events e ON e.run_id = r.id
    WHERE r.project_id = $project AND e.type = 'conflict.resolved'
      AND json_type(e.payload, '$.conflictFeedback') IS NULL
      AND julianday(e.occurred_at) >= julianday($from)
      AND julianday(e.occurred_at) < julianday($to)
  `);
  return (actorId: string, projectId: string, input: z.input<typeof conflictFeedbackReportInput>) =>
    readTransaction(db, () => {
      if (!authority.authorize(actorId, projectId, "policy.configure"))
        throw new Error("Actor is not authorized for this workflow operation");
      const period = conflictFeedbackReportInput.parse(input);
      const query = { $project: projectId, $from: period.from, $to: period.to };
      const rows = groups.all({ ...query, $offset: period.offset });
      return conflictFeedbackReport.parse({
        projectId,
        ...period,
        hasMore: rows.length > 100,
        legacyUnversionedResolutions: Number(legacy.get(query)?.count ?? 0),
        groups: rows.slice(0, 100).map((row) => {
          const confirmed = Number(row.confirmed);
          const dismissed = Number(row.dismissed);
          return {
            day: row.day,
            configuration: JSON.parse(String(row.configuration)),
            ruleVersion: row.rule_version,
            classification: row.classification,
            severity: row.severity,
            ...(row.rank_score !== null && { rankScore: Number(row.rank_score) }),
            ...(row.sensitivity !== null && { sensitivity: JSON.parse(String(row.sensitivity)) }),
            actions: Number(row.actions),
            confirmed,
            dismissed,
            resolved: Number(row.resolved),
            dismissalRate: confirmed + dismissed ? dismissed / (confirmed + dismissed) : null,
          };
        }),
      });
    });
}
