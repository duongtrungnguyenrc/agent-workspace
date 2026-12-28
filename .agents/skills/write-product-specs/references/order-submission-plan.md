# Worked example — Submit an order

This fictional shop uses Node.js, SQLite and a browser checkout. The paths, fixtures and commands illustrate a completed planning decision. Replace them with evidence from the target project. The checks below describe expected results.

## Task specification

A customer who loses the confirmation response must be able to recover the original order without reserving stock twice. Checkout currently sends a fresh request on every click. Keep the existing authenticated cart ownership check. Payment and shipping are outside this task.

Customer C7 owns editable cart K9 with two units of SKU A. Each test resets the database with three available units, no orders and no reservations unless the scenario specifies otherwise. The next order ID is O42.

## Execution plan

### Planning revision

| Repository | **Inspected branch** | **Full commit hash** | Local changes |
| --- | --- | --- | --- |
| source/backend | **`main`** | **`a56de893f42b7d821fc01944756abcde917201fe`** | Clean |
| source/frontend | **`main`** | **`bd4ace21f701b8e9d2441e30940a710d3216ac52`** | Clean |

These illustrative hashes belong to the fictional shop. Compare each ticket checkout against its row before editing and on resume. Two possible findings illustrate the decision.

- **Continue P3.** Frontend branch `feat/checkout-retry` at `141a0cb3297fc54216d3b778fc32c18429f0dc37` differs only in README spelling. The checkout request and browser fixtures still match CT-001. Log the comparison and proceed.
- **Propose a revision.** Backend branch `feat/order-replay` at `0328e8bfb7c1f4923cb2ad940cf62abf39c85322` already stores request keys in `db/014_requests.sql`. Its global uniqueness rule conflicts with CT-001's customer scope. Pause P2 and dependent verification. Propose reusing the table, migrating uniqueness to customer plus key, and testing two customers using k7 alongside SCN-002 and SCN-005. Check existing consumers and migration risks before requesting approval.

### CT-001 — Checkout submits a cart

The browser sends the authenticated customer’s existing session, a required nonempty string header `Idempotency-Key: k7` and JSON `{"cartId":"K9"}` to `POST /orders`. The cart ID is a required nonempty string. Derive the customer from the session. The existing route validates both fields and ownership. Document the operation in `api/orders.yaml` with the following response examples. [OpenAPI operation and responses](https://spec.openapis.org/oas/v3.1.0.html#responses-object)

| Condition | HTTP response | Browser action |
| --- | --- | --- |
| First successful submission | 201 application/json `{"orderId":"O42"}` | Open /orders/O42. |
| Same customer, key and cart after success | 200 application/json `{"orderId":"O42"}` | Open the same confirmation. |
| Response lost after commit | No response reaches the browser | Keep k7 and offer Retry for K9. |

### CT-002 — Checkout handles a rejection

Return HTTP 409 with `application/problem+json`. Match the problem type in the browser. The two types below are shop-specific. [RFC 9457 §3](https://www.rfc-editor.org/rfc/rfc9457.html#section-3)

| Problem body | Recovery |
| --- | --- |
| `{"type":"https://shop.example/problems/stock","title":"Insufficient stock","status":409,"sku":"A","available":1}` | Show “Only 1 left”, keep K9 editable and let the customer adjust the quantity before resubmitting. |
| `{"type":"https://shop.example/problems/key-reuse","title":"Key already used for another cart","status":409}` | Stop automatic retries. Require a fresh submission for the other cart with its own key. |

### Scenario coverage

Each row gives an independent starting state, one trigger and an observable result. The last column links each acceptance criterion to its implementation steps and native test names. [Cucumber examples and scenarios](https://cucumber.io/docs/gherkin/reference/#example)

| Scenario and criterion | Given | When | Then | Steps and cases |
| --- | --- | --- | --- | --- |
| SCN-001 · AC-001 · CT-001 | K9 requests two of three units | C7 submits k7 | 201 O42, one order, one reservation for two units, one unit left | P1 createOrder |
| SCN-002 · AC-002 · CT-001 | O42 committed but the response was lost | C7 selects Retry for K9 | Browser sends k7 again, receives 200 O42 and opens its confirmation. Counts and stock stay at 1, 1 and 1. | P2 replayOrder, P3 retryCheckout |
| SCN-003 · AC-003 · CT-002 | Only one unit remains | C7 submits K9 | 409 stock problem, one unit left, zero orders and reservations. The editable cart shows “Only 1 left”. | P1 rejectStock, P3 editQuantity |
| SCN-004 · AC-004 · CT-002 | k7 already identifies O42 for K9. C7 also owns K10. | C7 submits K10 using k7 | 409 key-reuse problem, K10 stays editable and O42 keeps the only reservation. | P2 rejectKeyReuse, P3 stopRetry |
| SCN-005 · AC-005 · CT-001 | Two requests share the initial fixture | Both submit K9 with k7 concurrently | One 201 and one 200 in either order, both O42. Only two units are reserved. | P2 concurrentSubmit |

### Backend

- [ ] P1. Make order creation and stock reservation atomic.
  - From `source/backend`, add createOrder and rejectStock to `test/orders.test.mjs`. Run `node --test test/orders.test.mjs`. Expect rejectStock to fail at AC-003-stock because the current handler creates an order with insufficient stock.
  - In `src/orders/submit.mjs`, reserve only if available stock covers the requested quantity. Commit the order and reservation together. Roll back on failure and map insufficient stock to CT-002 in `src/http/orders.mjs`. Update `api/orders.yaml`.
  - Rerun the focused command. Check both response bodies and persisted rows using a separate database connection.
- [ ] P2. Resolve retries against the committed order after P1.
  - Add replayOrder, rejectKeyReuse and concurrentSubmit to the same suite. Run `node --test test/orders.test.mjs`. Expect AC-002-replay to fail because the repeated request reaches the stock check.
  - In `db/014_order_requests.sql`, add an initially empty table keyed by customer and request key with cart and order IDs. Existing orders need no backfill. Apply the migration before deploying the handler.
  - In `src/orders/submit.mjs`, acquire the SQLite write transaction before lookup. Replay matching requests before checking stock, reject a different cart, and commit the mapping with the order. On rollback release the transaction without recording a successful key.
  - Rerun the suite with two independent connections for concurrentSubmit. Verify the response pair and final row counts. Preserve mappings through rollback of a deployment so previously accepted requests can still be resolved.

### Frontend

- [ ] P3. Recover lost confirmations and present both rejection paths after P2.
  - From `source/frontend`, add retryCheckout, editQuantity and stopRetry to `test/checkout.spec.ts`. Run `pnpm exec playwright test test/checkout.spec.ts`. For retryCheckout, let the server complete the first request and drop its response at the browser. Expect AC-002-key to fail on the changed retry header.
  - In `src/checkout/submit.ts`, retain the key for the pending customer and cart, reuse it on Retry and handle both success statuses. Map CT-002 types to the specified recovery actions. Rerun the browser tests against the migrated backend.

### Integrated verification

- [ ] P4. Verify all five scenarios on the same candidate after P3.
  - Run `node --test` from `source/backend` and `pnpm exec playwright test` from `source/frontend`. Replay the migration on a database with existing orders and verify their IDs and totals.
  - Attach both commit IDs, migration version, command results, browser trace for SCN-002 and final database counts for SCN-005. Record any failed cases against their AC IDs before review.
