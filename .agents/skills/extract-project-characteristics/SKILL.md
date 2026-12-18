---
name: extract-project-characteristics
description: Extract the structure, internal components and engineering conventions of a source project from repository evidence so planning, implementation and review follow its actual rules.
---

# Extract Project Characteristics

## Overview

Produce a source-project profile that identifies where responsibilities belong and which conventions apply at the inspected revision.

## When to Use

Use for explicit project structure or convention extraction, and when task planning or implementation needs the rules of an affected source project. For ticket work, retain the applicable evidence in the ticket specification and verification trace.

## How to Use

Identify each affected repository and revision from the approved scope. Inspect its workspace and build manifests, applicable `AGENTS.md`, `PROJECTS.md`, nested instructions, and tool configuration. For repositories under `source/`, inspect each actual source repository independently. For workspace maintenance, inspect the workspace itself. If a source repository is missing, report that and do not infer its layout from another project.

Map the actual units (applications, services, packages, modules) and their relationships. For each unit record its path, responsibility, public entry points, internal components and their roles, dependencies, configuration, tests, fixtures and build/deployment definitions where present. Follow nested units with distinct responsibilities or rules. Trace a representative entry point through its consumers when paths alone are insufficient.

Extract naming, responsibility and dependency boundaries, file placement, public interfaces, data and configuration patterns, error handling, testing, formatting, contributor workflow and verification commands where relevant. For each convention record scope, source path or symbol and evidence:

- **Documented:** explicitly stated in applicable instructions.
- **Enforced:** implemented by a tool, build or CI check. Identify the check.
- **Observed:** recurring in independent source examples. Record material exceptions and avoid generalizing isolated examples.

Record the revision, relevant working-tree changes, contradictions and inspection limits. Preserve applicable documented and enforced requirements and use observed practices to guide compatible changes. Resolve conflicting evidence with the approved task and project instructions.

Use the [project profile structure](references/project-profile.md) for a standalone extraction. It specifies the unit map, per-unit component breakdown, evidence-backed rule table, and verification record.

For ticket planning, include the applicable rules and their sources in the specification before drafting the execution plan. Name the actual affected units, test locations and verification commands. For implementation, refresh the affected rules in the final checkout before editing and use them in file placement, design and test choices.

If asked to align skills or instructions, inspect the affected skill bodies, references, workflow stages and project instructions against the extracted rules. Replace unsupported hard-coded structures, commands and assumptions with verified project-specific guidance or a scoped lookup. Keep shared skills applicable to different source projects. Update the governing source once and reference it from consumers. Preserve approved workflow gates and public contracts.

## How to Verify

Check that each unit and convention has traceable evidence at its claimed scope. Verify actual entry points through their consumers. During review compare the changed paths, interfaces, tests and commands against the applicable profile and record deviations, their authorization and verification results. When updating instructions, verify their references and discovery using the consuming tool where available.

## Do and Don’t

Use the actual target project's rules. Treat observed patterns as evidence for a compatible choice and retain exceptions. Follow existing approval and review gates for changes. Keep extraction read-only unless the user requests an update to instructions or another deliverable.
