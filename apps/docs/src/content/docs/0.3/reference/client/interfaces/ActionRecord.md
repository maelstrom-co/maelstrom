---
editUrl: false
next: false
prev: false
title: "ActionRecord"
---

Defined in: packages/client/src/lib/command-processor/action-runner.types.ts:206

Action execution summary.

## Properties

### action

> **action**: `ActionName`

Defined in: packages/client/src/lib/command-processor/action-runner.types.ts:208

***

### duration

> **duration**: `number`

Defined in: packages/client/src/lib/command-processor/action-runner.types.ts:210

***

### errorCategory?

> `optional` **errorCategory?**: `"transport"` \| `"timeout"` \| `"validation"` \| `"readiness"` \| `"application"` \| `"provider"` \| `"unknown"`

Defined in: packages/client/src/lib/command-processor/action-runner.types.ts:213

Producer-known cause of skipped or failed work; omitted when unavailable.

***

### instanceId

> **instanceId**: `InstanceId`

Defined in: packages/client/src/lib/command-processor/action-runner.types.ts:207

***

### reason?

> `optional` **reason?**: `string`

Defined in: packages/client/src/lib/command-processor/action-runner.types.ts:222

Human-readable diagnostic for why a skipped Action did not run, naming the
Action, the Instance and, when known, its Variant. Set on skips recorded
while Actions resolve against their Instance's Variant: `application`
skips, and `readiness` skips for a runner that went away mid-sequence.
The readiness skip before any Action runs, and execution without Variant
resolution, leave it unset. Branch on `errorCategory`, not on this text.

***

### result

> **result**: [`ActionResult`](/reference/client/type-aliases/actionresult/)

Defined in: packages/client/src/lib/command-processor/action-runner.types.ts:209

***

### skipped?

> `optional` **skipped?**: `boolean`

Defined in: packages/client/src/lib/command-processor/action-runner.types.ts:211
