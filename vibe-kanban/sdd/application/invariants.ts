import type { z } from "zod";
import type { contextBundle } from "../contracts/v0.ts";
import type { ProjectManifest } from "../contracts/project-config.ts";
import type { evidenceRecord } from "../contracts/artifacts.ts";
import type { invariantWaiver } from "../contracts/invariant-waivers.ts";
import { hashJson } from "./content-hash.ts";

type Matrix = NonNullable<z.output<typeof contextBundle>["invariantMatrix"]>;
type Evidence = z.output<typeof evidenceRecord>;
type Waiver = z.output<typeof invariantWaiver>;

export function invariantMatrix(
  manifest: ProjectManifest,
  targets: { workItem: string; repositories: string[]; modules: string[] },
): Matrix {
  const required = new Set(
    manifest.rules
      .filter(({ severity }) => severity === "required")
      .map(({ id }) => id),
  );
  const profiles = manifest.repositories
    .filter(({ id }) => targets.repositories.includes(id))
    .map(({ technologyProfile }) => technologyProfile);

  return manifest.invariants.map((item) => {
    const comparisons = [
      [item.scope?.workItems, [targets.workItem], "Work Item"],
      [item.scope?.repositories, targets.repositories, "repository"],
      [item.scope?.modules, targets.modules, "module"],
      [item.scope?.technologyProfiles, profiles, "technology profile"],
    ] as const;
    const mismatch = comparisons.find(
      ([expected, actual]) =>
        expected &&
        actual.length &&
        !expected.some((id) => actual.includes(id)),
    );
    const missing = comparisons.find(
      ([expected, actual]) => expected && !actual.length,
    );
    const applicability = mismatch
      ? "not_applicable"
      : missing
        ? "undetermined"
        : "applicable";
    const reason = mismatch
      ? `The ${mismatch[2]} scope does not match`
      : missing
        ? `The ${missing[2]} scope could not be determined from the project graph`
        : item.scope
          ? "The current Work Item and its visible graph match the configured scope"
          : "Applies across this project";
    return {
      invariant: {
        id: item.id,
        revision: manifest.revision,
        contentHash: hashJson(item),
      },
      statement: item.statement,
      severity: item.rules.some((rule) => required.has(rule))
        ? "required"
        : "advisory",
      ...(item.owner && { owner: item.owner }),
      ...(item.rationale && { rationale: item.rationale }),
      ...(item.verificationMethod && {
        verificationMethod: item.verificationMethod,
      }),
      ...(item.waiverMaxHours && { waiverMaxHours: item.waiverMaxHours }),
      ...(item.knowledge && { knowledge: item.knowledge }),
      applicability,
      reason,
      state: mismatch ? "not_applicable" : "unknown",
    };
  });
}

export function requiredInvariantsPass(
  matrix: Matrix | undefined,
  evidence: Evidence,
  waivers: readonly Waiver[] = [],
) {
  const results = evidence.invariantChecks ?? [];
  const reported = new Map(results.map((check) => [check.invariant.id, check]));
  if (
    reported.size !== results.length ||
    results.some(
      (result) =>
        !(matrix ?? []).some(
          (entry) =>
            entry.applicability === "applicable" &&
            hashJson(entry.invariant) === hashJson(result.invariant),
        ),
    )
  )
    return false;
  return invariantComplianceResults(matrix, evidence, waivers).every(
    ({ severity, state }) =>
      severity !== "required" ||
      ["passed", "not_applicable", "waived"].includes(state),
  );
}

export function invariantComplianceResults(
  matrix: Matrix | undefined,
  evidence: Evidence,
  waivers: readonly Waiver[] = [],
) {
  const reported = new Map<
    string,
    NonNullable<Evidence["invariantChecks"]>[number] | undefined
  >();
  for (const check of evidence.invariantChecks ?? []) {
    const id = check.invariant.id;
    reported.set(id, reported.has(id) ? undefined : check);
  }
  return (matrix ?? []).map((entry) => {
    const result = reported.get(entry.invariant.id);
    const matched =
      entry.applicability === "applicable" &&
      evidence.trust === "trusted_executor" &&
      !!result &&
      !!entry.verificationMethod &&
      result.method === entry.verificationMethod &&
      result.invariant.revision === entry.invariant.revision &&
      result.invariant.contentHash === entry.invariant.contentHash;
    const verifiedState =
      matched && result.result !== "inconclusive" ? result.result : entry.state;
    const waiver =
      evidence.trust === "trusted_executor" &&
      entry.applicability === "applicable" &&
      verifiedState !== "passed" &&
      waivers.find(
        (waiver) => hashJson(waiver.invariant) === hashJson(entry.invariant),
      );
    return {
      invariant: entry.invariant,
      severity: entry.severity,
      state: waiver ? ("waived" as const) : verifiedState,
      ...(matched && { evidenceId: evidence.id }),
      ...(waiver && {
        waiver: {
          id: waiver.id,
          approver: waiver.approver,
          rationale: waiver.rationale,
          expiresAt: waiver.expiresAt,
        },
      }),
    };
  });
}
