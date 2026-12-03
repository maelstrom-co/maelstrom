---
editUrl: false
next: false
prev: false
title: "IntentSubmission"
---

Defined in: packages/client/dist/lib/orchestrator/intent-scheduler.types.d.ts:46

Synchronous admission decision with a never-rejecting terminal promise.

## Properties

### accepted

> `readonly` **accepted**: `boolean`

Defined in: packages/client/dist/lib/orchestrator/intent-scheduler.types.d.ts:50

False only for an immediate refusal; accepted work may later expire.

***

### id

> `readonly` **id**: `string`

Defined in: packages/client/dist/lib/orchestrator/intent-scheduler.types.d.ts:48

Unique within the owning Orchestrator.

***

### result

> `readonly` **result**: `Promise`\<`IntentResult`\>

Defined in: packages/client/dist/lib/orchestrator/intent-scheduler.types.d.ts:54

Resolves exactly once, even on timeout, replacement or disposal.

***

### store

> `readonly` **store**: `Store`\<`IntentSnapshot`\>

Defined in: packages/client/dist/lib/orchestrator/intent-scheduler.types.d.ts:52

Observe state; consumers must not mutate this store.
