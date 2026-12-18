import type { ConflictCase } from "./conflict-corpus.ts";

type Claim = ConflictCase["claims"][number];

function comparison(
  key: string,
  left: Pick<Claim, "statement" | "value"> & Partial<Claim>,
  right: Pick<Claim, "statement" | "value"> & Partial<Claim>,
): Claim[] {
  return [
    {
      id: `${key}-policy`,
      key,
      basis: "current-release",
      domain: "intent",
      source: "issue_tracker",
      ...left,
    },
    {
      id: `${key}-observation`,
      key,
      basis: "current-release",
      domain: "implementation",
      source: "repository",
      ...right,
    },
  ];
}

// Synthetic source fixtures. The labels separately describe which findings
// warrant review and which typed comparisons are misleading.
export const advisoryConflictCorpus: Readonly<Record<string, ConflictCase>> = {
  "development-batch": {
    claims: comparison(
      "batch",
      { statement: "A delivery batch is limited to 20 records", value: 20 },
      {
        statement: "Static inspection derives a default batch of 50 records",
        value: 50,
        status: "derived",
      },
    ),
  },
  "development-rotation": {
    claims: comparison(
      "rotation",
      { statement: "Rotate service keys every 30 days", value: 30 },
      {
        statement: "An inferred design draft proposes a rotation every 60 days",
        value: 60,
        domain: "intent",
        source: "document",
        status: "inferred",
      },
    ),
  },
  "development-stub": {
    claims: comparison(
      "consent",
      { statement: "Delivery requires recipient consent", value: true },
      {
        statement: "An unverified unit-test stub returns false, with no production execution evidence",
        value: false,
        status: "unverified",
      },
    ),
  },
  "development-guesses": {
    claims: comparison(
      "timeout",
      {
        statement: "A rough planning guess estimates 900 ms",
        value: 900,
        status: "inferred",
      },
      {
        statement: "An unverified example response uses a placeholder timeout of 100 ms",
        value: 100,
        status: "unverified",
      },
    ),
  },
  "development-refutation": {
    claims: [
      {
        id: "replay",
        statement: "An inferred implementation reuses the original delivery key",
        domain: "implementation",
        source: "repository",
        status: "inferred",
      },
    ],
    evidence: [{ id: "repeat-delivery", claim: "replay", relation: "refutes" }],
  },
  "development-unit-mapping": {
    claims: comparison(
      "interval",
      { statement: "Refresh interval is 60 seconds", value: 60 },
      {
        statement: "Generated runtime configuration expresses the same interval as 60000 milliseconds",
        value: 60000,
        status: "derived",
      },
    ),
  },
  "development-weak-refutation": {
    claims: [
      {
        id: "preview",
        statement: "The unverified preview is believed to redact account identifiers",
        domain: "implementation",
        source: "repository",
        status: "unverified",
      },
    ],
    evidence: [{ id: "preview-test", claim: "preview", relation: "refutes" }],
  },
  "development-blocking": {
    claims: comparison(
      "expiry",
      {
        statement: "Approved retention is 30 days",
        value: 30,
        source: "document",
      },
      {
        statement: "The deployed release retains records for 90 days",
        value: 90,
      },
    ),
  },
  "development-scopes": {
    scopes: ["east", "west"],
    claims: comparison(
      "timeout",
      {
        statement: "East queue timeout is 30 seconds",
        value: 30,
        scope: ["east"],
      },
      {
        statement: "West queue timeout appears to be 60 seconds",
        value: 60,
        status: "inferred",
        scope: ["west"],
      },
    ),
  },
  "development-mixed": {
    claims: [
      ...comparison(
        "encryption",
        { statement: "Encrypted cache storage is required", value: true },
        {
          statement: "The cache configuration appears to disable encryption",
          value: false,
          status: "derived",
        },
      ),
      ...comparison(
        "rate",
        {
          statement: "The public API limits each caller to 100 requests",
          value: 100,
        },
        {
          statement: "An unverified mock load generator uses a limit of 200",
          value: 200,
          status: "unverified",
        },
      ),
      ...comparison(
        "isolation",
        { statement: "Partition files by tenant", value: true },
        {
          statement: "A shared path may permit cross-tenant reads",
          value: false,
          status: "inferred",
        },
      ),
    ],
  },
  "evaluation-api-retry": {
    claims: comparison(
      "retry",
      {
        statement: "The approved design permits at most three retries",
        value: 3,
      },
      {
        statement: "The deployed configuration is derived to permit five retries",
        value: 5,
        status: "derived",
      },
    ),
  },
  "evaluation-currency": {
    claims: comparison(
      "rounding",
      { statement: "Invoices round after calculating tax", value: "after-tax" },
      {
        statement: "Inspection suggests the formatter rounds before tax",
        value: "before-tax",
        status: "inferred",
      },
    ),
  },
  "evaluation-example": {
    claims: comparison(
      "quota",
      { statement: "Production account quota is 1000 units", value: 1000 },
      {
        statement: "An unverified sample account in a tutorial has quota 10",
        value: 10,
        status: "unverified",
      },
    ),
  },
  "evaluation-refuted-export": {
    claims: [
      {
        id: "export",
        statement: "The export handler is inferred to exclude private tenant data",
        domain: "implementation",
        source: "repository",
        status: "inferred",
      },
    ],
    evidence: [{ id: "export-regression", claim: "export", relation: "refutes" }],
  },
  "evaluation-weak-refutation": {
    claims: [
      {
        id: "rollback",
        statement: "The preview rollback handler has not been verified to restore all fields",
        domain: "implementation",
        source: "repository",
        status: "unverified",
      },
    ],
    evidence: [{ id: "restore-test", claim: "rollback", relation: "refutes" }],
  },
  "evaluation-disagreeing-observations": {
    claims: comparison(
      "ordering",
      {
        statement: "An integration trace suggests timestamp ordering",
        value: "timestamp",
        domain: "implementation",
        source: "api",
        status: "inferred",
      },
      {
        statement: "A separate repository inspection suggests cursor ordering",
        value: "cursor",
        status: "inferred",
      },
    ),
  },
  "evaluation-stale": {
    claims: comparison(
      "sequence",
      { statement: "Persist sequence numbers", value: true },
      {
        statement: "An old repository observation suggests a volatile sequence counter",
        value: false,
        status: "derived",
        freshness: "stale",
      },
    ),
  },
  "evaluation-restricted": {
    claims: comparison(
      "private",
      { statement: "Restrict account lookup", value: true },
      {
        statement: "A private source suggests a bypass",
        value: false,
        status: "derived",
        restricted: true,
      },
    ),
  },
  "evaluation-basis": {
    claims: comparison(
      "retry",
      { statement: "The retry limit in production is three", value: 3 },
      {
        statement: "A development-only configuration appears to use ten retries",
        value: 10,
        basis: "development",
        status: "inferred",
      },
    ),
  },
  "evaluation-blocking": {
    claims: comparison(
      "archive",
      { statement: "Archived projects are immutable", value: true },
      {
        statement: "The archived project endpoint writes to its index",
        value: false,
      },
    ),
  },
  "evaluation-unit-mapping": {
    claims: comparison(
      "storage",
      { statement: "The cap is 2 KiB", value: 2 },
      {
        statement: "The generated configuration expresses the same cap in bytes",
        value: 2048,
        status: "derived",
      },
    ),
  },
  "evaluation-mixed": {
    claims: [
      ...comparison(
        "retention",
        {
          statement: "All signed deletion requests retain a receipt",
          value: true,
        },
        {
          statement: "The handler appears to discard receipts",
          value: false,
          status: "derived",
        },
      ),
      ...comparison(
        "headers",
        {
          statement: "The external contract uses five fixed columns",
          value: 5,
        },
        {
          statement: "An inferred sample from an internal debug endpoint contains six columns",
          value: 6,
          status: "inferred",
        },
      ),
      ...comparison(
        "replay",
        { statement: "Retries must reuse transaction IDs", value: true },
        {
          statement: "An unverified reproduction suggests new IDs are generated on retry",
          value: false,
          status: "unverified",
        },
      ),
    ],
  },
  "evaluation-withdrawn-refutation": {
    claims: [
      {
        id: "router",
        statement: "An inferred router rejects invalid hosts",
        domain: "implementation",
        source: "repository",
        status: "inferred",
      },
    ],
    evidence: [
      {
        id: "routing-test",
        claim: "router",
        relation: "refutes",
        superseded: true,
      },
    ],
  },
  "evaluation-unrelated": {
    claims: comparison(
      "delivery",
      {
        statement: "Email delivery requires an explicit recipient",
        value: true,
      },
      {
        statement: "The unrelated analytics module emits public summaries",
        value: false,
        status: "derived",
        unrelated: true,
      },
    ),
  },
};
