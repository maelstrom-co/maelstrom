---
editUrl: false
next: false
prev: false
title: "RequestActionTarget"
---

Defined in: packages/client/src/lib/orchestrator/request-outcome.types.ts:7

Identity of one Action planned by the Engine for a request.

## Properties

### action

> `readonly` **action**: `ActionName`

Defined in: packages/client/src/lib/orchestrator/request-outcome.types.ts:11

Action name as planned by the Engine.

***

### instanceId

> `readonly` **instanceId**: `InstanceId`

Defined in: packages/client/src/lib/orchestrator/request-outcome.types.ts:9

Instance the Action targets.

***

### params?

> `readonly` `optional` **params?**: `Record`\<`string`, `unknown`\>

Defined in: packages/client/src/lib/orchestrator/request-outcome.types.ts:13

Planned Action parameters, omitted for a parameterless invocation.
