// SQL fragments accept only internal aliases and parameter names.
export function sourceIsVisible(source: string, scopes: string) {
  return `
    NOT EXISTS (
      SELECT 1 FROM json_each(${source}.document, '$.permissionScope') required
      WHERE required.value NOT IN (SELECT value FROM json_each(${scopes}))
    )
    AND NOT EXISTS (
      SELECT 1 FROM sdd_source_snapshots newer
      WHERE newer.project_id = ${source}.project_id
        AND newer.source_id = ${source}.source_id AND newer.revision > ${source}.revision
    )
    AND NOT EXISTS (
      SELECT 1 FROM sdd_source_refreshes refresh
      WHERE refresh.project_id = ${source}.project_id
        AND refresh.source_id = ${source}.source_id AND refresh.restricted = 1
    )`;
}

export function entitySourcesAreVisible(entity: string, scopes: string) {
  return `
    NOT EXISTS (
      SELECT 1 FROM json_each(${entity}.document, '$.sources') ref
      WHERE NOT EXISTS (
        SELECT 1 FROM sdd_source_snapshots source
        WHERE source.project_id = ${entity}.project_id
          AND source.source_id = json_extract(ref.value, '$.id')
          AND source.revision = json_extract(ref.value, '$.revision')
          AND source.content_hash = json_extract(ref.value, '$.contentHash')
          AND ${sourceIsVisible("source", scopes)}
      )
    )`;
}

export function sourceIsPublicHistory(source: string) {
  return `
    json_array_length(${source}.document, '$.permissionScope') = 0
    AND EXISTS (
      SELECT 1 FROM sdd_source_snapshots current
      WHERE current.project_id = ${source}.project_id AND current.source_id = ${source}.source_id
        AND ${sourceIsVisible("current", "'[]'")}
    )`;
}

export const visibleClaim = `
  a.lifecycle = 'active'
  AND json_extract(a.document, '$.freshness') = 'current'
  AND json_extract(a.document, '$.epistemicStatus') <> 'rejected'
  AND ($truthDomain IS NULL OR json_extract(a.document, '$.truthDomain') = $truthDomain)
  AND coalesce(julianday(json_extract(a.document, '$.validFrom')), -1) <= julianday($now)
  AND coalesce(julianday(json_extract(a.document, '$.validUntil')), 1e10) > julianday($now)
  AND NOT EXISTS (
    SELECT 1 FROM json_each(a.document, '$.scope') required
    WHERE required.value NOT IN (SELECT value FROM json_each($scopes))
  )
  AND EXISTS (
    SELECT 1 FROM sdd_knowledge_entity_revisions entity
    WHERE entity.project_id = a.project_id AND entity.entity_id = a.subject_id
      AND entity.revision = a.subject_revision
      AND entity.revision = (
        SELECT max(newer.revision) FROM sdd_knowledge_entity_revisions newer
        WHERE newer.project_id = entity.project_id AND newer.entity_id = entity.entity_id
      )
      AND ${entitySourcesAreVisible("entity", "$scopes")}
  )
  AND NOT EXISTS (
    SELECT 1 FROM sdd_knowledge_citations citation
    JOIN sdd_source_snapshots source ON source.project_id = citation.project_id
      AND source.source_id = citation.source_id AND source.revision = citation.source_revision
      AND source.content_hash = citation.source_hash
    WHERE citation.project_id = a.project_id AND citation.assertion_id = a.assertion_id
      AND citation.assertion_revision = a.revision AND NOT (${sourceIsVisible("source", "$scopes")})
  )`;

export const visibleEvidence = `
  EXISTS (
    SELECT 1 FROM sdd_source_snapshots source
    WHERE source.project_id = evidence.project_id AND source.source_id = evidence.source_id
      AND source.revision = evidence.source_revision AND source.content_hash = evidence.source_hash
      AND ${sourceIsVisible("source", "$scopes")}
  )
  AND json_extract(evidence.document, '$.freshness') = 'current'
  AND evidence.revision = (
    SELECT max(newer.revision) FROM sdd_knowledge_evidence_refs newer
    WHERE newer.project_id = evidence.project_id AND newer.evidence_id = evidence.evidence_id
  )`;
