---
editUrl: false
next: false
prev: false
title: "RequestOutcomesState"
---

Defined in: packages/client/src/lib/orchestrator/request-outcome.types.ts:102

Recent request outcomes keyed by ticket id. Only the most recently admitted
[REQUEST\_OUTCOME\_RETENTION](/reference/client/variables/request_outcome_retention/) requests are retained; older entries are
dropped in admission order.

## Properties

### latestId

> `readonly` **latestId**: `string` \| `null`

Defined in: packages/client/src/lib/orchestrator/request-outcome.types.ts:106

Ticket id of the most recently admitted accepted request, or null before one.

***

### outcomes

> `readonly` **outcomes**: `Readonly`\<`Record`\<`string`, [`RequestOutcome`](/reference/client/interfaces/requestoutcome/)\>\>

Defined in: packages/client/src/lib/orchestrator/request-outcome.types.ts:104

Retained outcomes keyed by ticket id.
