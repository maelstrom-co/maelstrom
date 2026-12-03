---
editUrl: false
next: false
prev: false
title: "RequestActionTarget"
---

Defined in: packages/client/dist/lib/orchestrator/request-outcome.types.d.ts:5

Identity of one Action planned by the Engine for a request.

## Properties

### action

> `readonly` **action**: `ActionName`

Defined in: packages/client/dist/lib/orchestrator/request-outcome.types.d.ts:9

Action name as planned by the Engine.

***

### instanceId

> `readonly` **instanceId**: `InstanceId`

Defined in: packages/client/dist/lib/orchestrator/request-outcome.types.d.ts:7

Instance the Action targets.

***

### params?

> `readonly` `optional` **params?**: `Record`\<`string`, `unknown`\>

Defined in: packages/client/dist/lib/orchestrator/request-outcome.types.d.ts:11

Planned Action parameters, omitted for a parameterless invocation.
