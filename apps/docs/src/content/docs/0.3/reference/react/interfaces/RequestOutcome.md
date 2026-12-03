---
editUrl: false
next: false
prev: false
title: "RequestOutcome"
---

Defined in: packages/client/dist/lib/orchestrator/request-outcome.types.d.ts:54

Outcome of one submitted intent, describing only that request's own settled
response batch. Global idleness and transport completion never settle it.

## Properties

### actions

> `readonly` **actions**: readonly [`RequestActionOutcome`](/reference/react/type-aliases/requestactionoutcome/)[]

Defined in: packages/client/dist/lib/orchestrator/request-outcome.types.d.ts:72

One entry per Action in the response's Execution Plan, in plan order, which
preserves each Instance's Action order. Empty until a response is about to
be applied, and stays empty when no response was applied.

***

### error?

> `readonly` `optional` **error?**: `Error`

Defined in: packages/client/dist/lib/orchestrator/request-outcome.types.d.ts:76

Original error, present only when `status` is `failed` or `unknown`.

***

### id

> `readonly` **id**: `string`

Defined in: packages/client/dist/lib/orchestrator/request-outcome.types.d.ts:56

Ticket id of the submission, equal to `IntentSubmission.id`.

***

### intent

> `readonly` **intent**: `string`

Defined in: packages/client/dist/lib/orchestrator/request-outcome.types.d.ts:58

Natural-language intent as submitted.

***

### reason?

> `readonly` `optional` **reason?**: `IntentNotSubmittedReason`

Defined in: packages/client/dist/lib/orchestrator/request-outcome.types.d.ts:74

Admission or lifetime refusal, present only when `status` is `not_submitted`.

***

### status

> `readonly` **status**: [`RequestOutcomeStatus`](/reference/react/type-aliases/requestoutcomestatus/)

Defined in: packages/client/dist/lib/orchestrator/request-outcome.types.d.ts:66

`applied` means the response and every planned Action completed.
`failed` means a known refusal before any side effect.
`unknown` covers partial application, Action failures and transport
uncertainty; it is never a claim that nothing happened.
`not_submitted` means the intent never reached the Engine.
