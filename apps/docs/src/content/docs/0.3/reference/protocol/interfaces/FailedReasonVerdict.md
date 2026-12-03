---
editUrl: false
next: false
prev: false
title: "FailedReasonVerdict"
---

Defined in: packages/protocol/src/lib/request.ts:315

A [PlannerReasonVerdict](/reference/protocol/type-aliases/plannerreasonverdict/) saying the Planner cannot plan for the reason.

## Properties

### id

> `readonly` **id**: `string`

Defined in: packages/protocol/src/lib/request.ts:317

The [UserIntentReason.id](/reference/protocol/interfaces/userintentreason/#id) this verdict is about. Never blank.

***

### status

> `readonly` **status**: `"failed"`

Defined in: packages/protocol/src/lib/request.ts:319

The Planner cannot plan for the reason.
