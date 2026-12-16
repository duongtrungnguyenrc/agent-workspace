// Synthetic observations authored separately from the scoring labels.
// Repository locators identify fixture evidence, not local filesystem paths.
export type Observation = {
  id: string;
  statement: string;
  source: string;
  upstream: string;
  kind: "module" | "invariant" | "decision" | "evidence";
  via?: readonly string[];
  refutation?: string;
  supersededBy?: string;
};

export const retrievalCorpus: Readonly<Record<string, readonly Observation[]>> =
  {
    "offline-checkout": [
      {
        id: "cart-module",
        statement:
          "Checkout persists cart contents in a browser cache during inventory outages.",
        source: "repo:cart/checkout.ts",
        upstream: "cart-r5",
        kind: "module",
      },
      {
        id: "offline-order-invariant",
        statement:
          "An order cannot be submitted until stock is confirmed by the inventory service.",
        source: "decision:order-integrity",
        upstream: "order-r2",
        kind: "invariant",
        via: ["cart-module", "order-module"],
      },
    ],
    "retained-audit-export": [
      {
        id: "retention-v1",
        statement:
          "The audit export job can include any account that has closed.",
        source: "decision:retention",
        upstream: "retention-r1",
        kind: "decision",
        via: ["audit-module"],
        supersededBy: "retention-r3",
      },
      {
        id: "geo-retention-conflict",
        statement:
          "The export policy permits all closed accounts after a request.",
        source: "decision:regional-retention",
        upstream: "regional-r3",
        kind: "decision",
        via: ["audit-module"],
        refutation:
          "Regional rules deny audit export for a closed account outside its original jurisdiction.",
      },
    ],
    "revised-webhook-replay": [
      {
        id: "worker-locking-invariant",
        statement:
          "A delivery key must remain locked until replay processing completes.",
        source: "decision:worker-idempotency",
        upstream: "worker-policy-r4",
        kind: "invariant",
        via: ["replay-worker", "delivery-store"],
      },
      {
        id: "replay-results",
        statement: "Webhook suite passed for the prior replay worker.",
        source: "test:webhook-replay",
        upstream: "worker-r9",
        kind: "evidence",
        via: ["replay-worker"],
        supersededBy: "worker-r10",
      },
    ],
    "invoice-rounding": [
      {
        id: "tax-rounding",
        statement:
          "Invoice tax rounds on the final subtotal using the billing currency precision.",
        source: "decision:tax",
        upstream: "tax-r4",
        kind: "invariant",
        via: ["invoice-renderer"],
      },
    ],
    "anonymous-export": [
      {
        id: "tenant-disclosure",
        statement:
          "Guest analytics can expose aggregate metrics to a public visitor.",
        source: "decision:analytics-privacy",
        upstream: "privacy-r2",
        kind: "decision",
        via: ["metrics-export"],
        refutation:
          "Tenant segmentation fixtures show that small aggregate cohorts identify a single tenant.",
      },
    ],
    "legacy-csv": [
      {
        id: "contract-consumers",
        statement:
          "CSV v1 consumers reject unknown columns and require a fixed header order.",
        source: "contract:csv-v1",
        upstream: "csv-r3",
        kind: "invariant",
        via: ["csv-export"],
      },
    ],
    "regional-currency": [
      {
        id: "display-conversion",
        statement:
          "The shopper's billing currency is derived by the account balance formatter.",
        source: "repo:money/format.ts",
        upstream: "money-r7",
        kind: "module",
        via: ["money-ui"],
      },
    ],
    "replay-websocket": [
      {
        id: "replay-offset",
        statement:
          "A reconnect resumes replay from the client's last checkpoint.",
        source: "decision:resume",
        upstream: "resume-r2",
        kind: "invariant",
        via: ["socket-client"],
      },
    ],
    "draft-deletion": [
      {
        id: "legal-hold-retention",
        statement:
          "The abandoned draft cleanup job may remove records after seven days.",
        source: "decision:retention-exceptions",
        upstream: "hold-r8",
        kind: "decision",
        via: ["draft-cleanup"],
        refutation:
          "The legal hold fixture represents an abandoned draft that must be retained indefinitely.",
      },
    ],
    "stale-load-test": [
      {
        id: "load-results",
        statement:
          "The prior batch size load test passed with the old queue configuration.",
        source: "test:batch-load",
        upstream: "batch-r4",
        kind: "evidence",
        via: ["batcher"],
        supersededBy: "batch-r5",
      },
    ],
    "account-merge": [
      {
        id: "ownership-proof",
        statement:
          "Merging accounts requires independent proof of ownership for both accounts.",
        source: "decision:account-ownership",
        upstream: "ownership-r5",
        kind: "invariant",
        via: ["account-linking"],
      },
    ],
    "localized-strings": [
      {
        id: "template-fallback",
        statement:
          "The billing reminder uses fallback locale strings for the localized subject and body.",
        source: "repo:mailer/locales.ts",
        upstream: "mailer-r2",
        kind: "module",
        via: ["mailer"],
      },
    ],
    "offline-sync": [
      {
        id: "replay-idempotency",
        statement:
          "Synchronization retries reuse the same sequence ID after the device reconnects.",
        source: "contract:sync-sequence",
        upstream: "sync-r9",
        kind: "invariant",
        via: ["sync-client"],
      },
    ],
    "attachment-cleanup": [
      {
        id: "migration-retention",
        statement:
          "The attachment manager considers all orphaned files removable on startup.",
        source: "decision:legacy-import",
        upstream: "import-r2",
        kind: "decision",
        via: ["attachment-manager"],
        refutation:
          "The migration fixture has an orphaned attachment that must be retained until import finalization.",
      },
    ],
    "rollup-timezone": [
      {
        id: "calendar-zone",
        statement:
          "Reporting dates follow the business timezone, including daylight saving transitions.",
        source: "decision:billing-timezone",
        upstream: "timezone-r1",
        kind: "invariant",
        via: ["usage-rollup"],
      },
    ],
    "rest-pagination": [
      {
        id: "cursor-order",
        statement:
          "Project searches have cursor ordering that stays stable when the maximum page size changes.",
        source: "repo:search/pager.ts",
        upstream: "pager-r7",
        kind: "module",
        via: ["project-search"],
      },
    ],
    "digest-opt-out": [
      {
        id: "recipient-consent",
        statement:
          "Notifications can only be delivered to currently opted-in recipients.",
        source: "decision:notification-consent",
        upstream: "consent-r3",
        kind: "invariant",
        via: ["project-digest"],
      },
    ],
    "withdrawn-evidence": [
      {
        id: "compatibility-results",
        statement:
          "An archived compatibility report described the old workflow parser.",
        source: "test:legacy-workflows",
        upstream: "parser-r2",
        kind: "evidence",
        via: ["yaml-parser"],
        supersededBy: "parser-r3",
      },
    ],
    "webhook-routing": [
      {
        id: "delivery-scope",
        statement:
          "An event may be sent only to endpoints registered for the originating tenant.",
        source: "contract:webhook-tenant",
        upstream: "webhook-r4",
        kind: "invariant",
        via: ["webhook-dispatch"],
      },
    ],
    "archived-project": [
      {
        id: "archive-freeze",
        statement: "Refreshing search indexes is allowed for every project.",
        source: "decision:archive-immutability",
        upstream: "archive-r2",
        kind: "decision",
        via: ["index-refresh"],
        refutation:
          "An archived-project fixture requires the stored index to remain immutable.",
      },
    ],
  };
