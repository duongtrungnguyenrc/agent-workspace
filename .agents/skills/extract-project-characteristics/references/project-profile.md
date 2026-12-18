# Project Profile

Use this structure for a full project profile. For a ticket, carry only the relevant units and rules into its specification.

## 1. Scope and revision

Name the repository, checkout revision, affected source roots, and relevant working-tree changes. Give a short description of the project's purpose, runtime and build or test tooling. Identify undiscovered or uninspected areas.

## 2. Project structure

Show meaningful roots in a short annotated tree. Identify how they are built, deployed, or used. Include nested units that have distinct interfaces, ownership, or local rules.

| Unit and path                          | Responsibility     | Public entry point | Consumers or dependencies   |
| -------------------------------------- | ------------------ | ------------------ | --------------------------- |
| Billing service at `services/billing/` | Invoice processing | `http/router.ts`   | Dashboard API and SQL store |

Illustrative entry. Derive actual folder names and roles from the repository.

## 3. Components inside each unit

Create a subsection for each relevant unit. Use its own vocabulary for domains, handlers, adapters, state, views, tests and other responsibilities.

| Component and path        | Responsibility and boundary                          | Evidence                               |
| ------------------------- | ---------------------------------------------------- | -------------------------------------- |
| `http/router.ts`          | Registers invoice endpoints and delegates processing | Route registration and handler imports |
| `invoice/service.ts`      | Owns invoice calculations and orchestration          | Service exports, caller and tests      |
| `persistence/invoices.ts` | Implements invoice storage                           | Store interface and migration schema   |
| `tests/invoice.test.ts`   | Exercises the invoice boundary with native tests     | Test runner configuration and suite    |

If necessary, trace one real request, command, event or build target from entry to outcome. Indicate important cross-unit dependencies. Include paths for test fixtures, runtime configuration and build artifacts when they explain maintenance or integration.

## 4. Engineering conventions

Express each rule so a reader can apply it to a change. Cover relevant topics such as naming, module placement, imports and dependency direction, interface ownership, configuration, persistence, error handling, testing, formatting, release and review.

| Rule                                                        | Scope               | Basis                   | Source and exceptions                 |
| ----------------------------------------------------------- | ------------------- | ----------------------- | ------------------------------------- |
| Database changes require a paired migration and schema test | Billing persistence | Documented and enforced | Migration instructions and CI command |

Use the rule labels defined in the skill. For a recurring source pattern, cite multiple examples. For a documented rule, identify its governing instructions. For an enforced rule, identify what invokes the check.

## 5. Verification and open items

Record the actual install, test, type check, lint, build or smoke commands that apply, the checkout and working directory they expect, and whether they were verified or only discovered. Note conflicts, exceptions and gaps that might affect implementation or review. Citations should let a reviewer reproduce each significant claim.
