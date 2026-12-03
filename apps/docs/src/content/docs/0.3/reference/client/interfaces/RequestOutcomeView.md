---
editUrl: false
next: false
prev: false
title: "RequestOutcomeView"
---

Defined in: packages/client/src/lib/orchestrator/request-outcome.types.ts:110

Read-only-by-contract observation surface for per-request outcomes.

## Properties

### store

> `readonly` **store**: `Store`\<[`RequestOutcomesState`](/reference/client/interfaces/requestoutcomesstate/)\>

Defined in: packages/client/src/lib/orchestrator/request-outcome.types.ts:116

Subscribe before reading state; consumers must not mutate this store. A
subscriber that throws is reported to the Orchestrator logger and does not
keep other subscribers from the same change.
