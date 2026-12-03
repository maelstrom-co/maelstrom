---
editUrl: false
next: false
prev: false
title: "ActionProgress"
---

Defined in: packages/client/src/lib/command-processor/action-manager.ts:26

One readiness or execution stage observed without changing Action behavior.

## Properties

### action?

> `readonly` `optional` **action?**: `ActionName`

Defined in: packages/client/src/lib/command-processor/action-manager.ts:28

Action name when a specific handler starts.

***

### durationMs?

> `readonly` `optional` **durationMs?**: `number`

Defined in: packages/client/src/lib/command-processor/action-manager.ts:34

Local elapsed duration for readiness.

***

### instanceId

> `readonly` **instanceId**: `InstanceId`

Defined in: packages/client/src/lib/command-processor/action-manager.ts:27

Target Instance.

***

### phase

> `readonly` **phase**: `"started"` \| `"waiting"` \| `"ready"` \| `"unavailable"`

Defined in: packages/client/src/lib/command-processor/action-manager.ts:29

Readiness and execution are distinct stages.
