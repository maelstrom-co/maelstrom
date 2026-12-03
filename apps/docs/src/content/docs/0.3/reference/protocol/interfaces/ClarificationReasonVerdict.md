---
editUrl: false
next: false
prev: false
title: "ClarificationReasonVerdict"
---

Defined in: packages/protocol/src/lib/request.ts:326

A [PlannerReasonVerdict](/reference/protocol/type-aliases/plannerreasonverdict/) saying the Planner needs the user to answer
a question about the reason first.

## Properties

### id

> `readonly` **id**: `string`

Defined in: packages/protocol/src/lib/request.ts:328

The [UserIntentReason.id](/reference/protocol/interfaces/userintentreason/#id) this verdict is about. Never blank.

***

### options?

> `readonly` `optional` **options?**: readonly `string`[]

Defined in: packages/protocol/src/lib/request.ts:334

Suggested answers to [question](/reference/protocol/interfaces/clarificationreasonverdict/#question). Each one is non-blank.

***

### question

> `readonly` **question**: `string`

Defined in: packages/protocol/src/lib/request.ts:332

The question to ask the user about this reason. Never blank.

***

### status

> `readonly` **status**: `"needs_clarification"`

Defined in: packages/protocol/src/lib/request.ts:330

The Planner needs an answer before it can plan for the reason.
