import type { z } from "zod";
import type { claim, evidence, sourceSnapshot } from "../contracts/v0.ts";

type ClaimFixture = {
  id: string;
  statement: string;
  domain: z.output<typeof claim>["truthDomain"];
  source: z.output<typeof sourceSnapshot>["origin"];
  value?: boolean | number | string;
  key?: string;
  basis?: string;
  scope?: string[];
  status?: z.output<typeof claim>["epistemicStatus"];
  freshness?: z.output<typeof claim>["freshness"];
  restricted?: boolean;
  superseded?: boolean;
  unrelated?: boolean;
};

type EvidenceFixture = {
  id: string;
  claim: string;
  relation: z.output<typeof evidence>["relation"];
  freshness?: z.output<typeof evidence>["freshness"];
  superseded?: boolean;
};

export type ConflictCase = {
  claims: ClaimFixture[];
  evidence?: EvidenceFixture[];
  scopes?: string[];
};

// Synthetic source observations, independent of the frozen evaluation labels.
export const conflictCorpus: Readonly<Record<string, ConflictCase>> = {
  "contradictory-retention": {
    claims: [
      {
        id: "jira",
        statement: "Retain records for 90 days",
        domain: "intent",
        source: "issue_tracker",
        value: 90,
      },
      {
        id: "policy",
        statement: "Retain records for 365 days",
        domain: "intent",
        source: "document",
        value: 365,
      },
    ],
  },
  "cache-mismatch": {
    claims: [
      {
        id: "requirement",
        statement: "Cache isolation is required",
        domain: "intent",
        source: "issue_tracker",
        value: true,
      },
      {
        id: "handler",
        statement: "The handler shares the cache across tenants",
        domain: "implementation",
        source: "repository",
        value: false,
      },
    ],
  },
  "regional-bounds": {
    scopes: ["east", "west"],
    claims: [
      {
        id: "east",
        statement: "East timeout is 30 seconds",
        domain: "intent",
        source: "document",
        scope: ["east"],
        value: 30,
      },
      {
        id: "west",
        statement: "West timeout is 60 seconds",
        domain: "intent",
        source: "document",
        scope: ["west"],
        value: 60,
      },
    ],
  },
  "rejected-transfer": {
    claims: [
      {
        id: "rule",
        statement: "Invalid transfers are rejected",
        domain: "intent",
        source: "document",
      },
    ],
    evidence: [{ id: "test", claim: "rule", relation: "refutes" }],
  },
  "guess-about-encryption": {
    claims: [
      {
        id: "rule",
        statement: "Data must be encrypted",
        domain: "intent",
        source: "document",
        value: true,
      },
      {
        id: "guess",
        statement: "Agent suspects encryption is missing",
        domain: "implementation",
        source: "repository",
        value: false,
        status: "inferred",
      },
    ],
  },
  "adapter-disagreement": {
    claims: [
      {
        id: "parser",
        statement: "The parser accepts v2 payloads",
        domain: "implementation",
        source: "repository",
        value: true,
      },
      {
        id: "adapter",
        statement: "The adapter rejects v2 payloads",
        domain: "implementation",
        source: "repository",
        value: false,
      },
    ],
  },
  "approved-delivery-limit": {
    scopes: ["production"],
    claims: [
      {
        id: "jira",
        statement: "Delivery batch size is at most 20",
        domain: "intent",
        source: "issue_tracker",
        scope: ["production"],
        value: 20,
      },
      {
        id: "decision",
        statement: "Delivery batch size is at most 50",
        domain: "intent",
        source: "document",
        scope: ["production"],
        value: 50,
      },
    ],
  },
  "consistent-implementation": {
    claims: [
      {
        id: "decision",
        statement: "Consent is required",
        domain: "intent",
        source: "document",
        value: true,
      },
      {
        id: "sender",
        statement: "The sender checks consent",
        domain: "implementation",
        source: "repository",
        value: true,
      },
    ],
  },
  "incompatible-retry-key": {
    claims: [
      {
        id: "contract",
        statement: "Retries reuse the original key",
        domain: "intent",
        source: "document",
        value: "original",
      },
      {
        id: "worker",
        statement: "Retries create another key",
        domain: "implementation",
        source: "repository",
        value: "new",
      },
    ],
  },
  "different-measurements": {
    claims: [
      {
        id: "max",
        statement: "Maximum response time is 50 ms",
        domain: "intent",
        source: "document",
        basis: "maximum",
        value: 50,
      },
      {
        id: "mean",
        statement: "Mean response time is 10 ms",
        domain: "implementation",
        source: "repository",
        basis: "mean",
        value: 10,
      },
    ],
  },
  "serializer-disagreement": {
    claims: [
      {
        id: "serializer",
        statement: "Nulls are omitted",
        domain: "implementation",
        source: "repository",
        value: "omit",
      },
      {
        id: "contract-test",
        statement: "Nulls are retained",
        domain: "implementation",
        source: "api",
        value: "retain",
      },
    ],
  },
  "withdrawn-observation": {
    claims: [
      {
        id: "rule",
        statement: "Archived projects are immutable",
        domain: "intent",
        source: "document",
        value: true,
      },
      {
        id: "old",
        statement: "The archived index can be modified",
        domain: "implementation",
        source: "repository",
        value: false,
        superseded: true,
      },
    ],
  },
  "failed-access-test": {
    claims: [
      {
        id: "rule",
        statement: "Tenant access is isolated",
        domain: "intent",
        source: "document",
      },
    ],
    evidence: [{ id: "test", claim: "rule", relation: "refutes" }],
  },
  "obsolete-refutation": {
    claims: [
      {
        id: "rule",
        statement: "Closed invoices are immutable",
        domain: "intent",
        source: "document",
      },
    ],
    evidence: [{ id: "test", claim: "rule", relation: "refutes", superseded: true }],
  },
  "passing-test": {
    claims: [
      {
        id: "rule",
        statement: "Replay preserves the cursor",
        domain: "intent",
        source: "document",
      },
    ],
    evidence: [{ id: "test", claim: "rule", relation: "supports" }],
  },
  "unreachable-comparison": {
    claims: [
      {
        id: "rule",
        statement: "Customer emails are private",
        domain: "intent",
        source: "document",
        value: true,
      },
      {
        id: "other",
        statement: "Team email directory is public",
        domain: "implementation",
        source: "repository",
        value: false,
        unrelated: true,
      },
    ],
  },
  "restricted-comparison": {
    claims: [
      {
        id: "rule",
        statement: "Export permissions are required",
        domain: "intent",
        source: "document",
        value: true,
      },
      {
        id: "private",
        statement: "An internal bypass exists",
        domain: "implementation",
        source: "repository",
        value: false,
        restricted: true,
      },
    ],
  },
  "stale-claim": {
    claims: [
      {
        id: "rule",
        statement: "Passwords expire",
        domain: "intent",
        source: "document",
        value: true,
      },
      {
        id: "old",
        statement: "Passwords never expire",
        domain: "implementation",
        source: "repository",
        value: false,
        freshness: "stale",
      },
    ],
  },
};
