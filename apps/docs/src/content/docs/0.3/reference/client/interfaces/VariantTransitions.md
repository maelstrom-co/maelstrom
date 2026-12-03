---
editUrl: false
next: false
prev: false
title: "VariantTransitions"
---

Defined in: packages/client/src/lib/command-processor/action-manager.ts:113

Lets [ActionManager.executeActions](/reference/client/classes/actionmanager/#executeactions) resolve each Action against the
Instance's current Variant and apply the Action's `transitionsTo`.

[CommandProcessor](/reference/client/classes/commandprocessor/) builds one from its store and Vessel registry.

## Methods

### apply()

> **apply**(`instanceId`, `expected`, `next`): `boolean`

Defined in: packages/client/src/lib/command-processor/action-manager.ts:135

Compare-and-set: moves the Instance to `next` only while its Variant is
still `expected`.

#### Parameters

##### instanceId

`InstanceId`

The Instance to transition.

##### expected

`VariantName`

The Variant the Action started from.

##### next

`VariantName`

The Variant the Action transitions to.

#### Returns

`boolean`

Whether the transition applied. `false` means a newer write won.

***

### resolve()

> **resolve**(`instanceId`, `action`): [`ActionVariantResolution`](/reference/client/type-aliases/actionvariantresolution/)

Defined in: packages/client/src/lib/command-processor/action-manager.ts:125

Reads the Instance's current Variant and the named Action's declaration
on it. Called at the Action's turn, and again once its handler succeeds
when the Action declares a transition, since the Vessel can be redefined
while the handler runs.

#### Parameters

##### instanceId

`InstanceId`

The Instance the Action targets.

##### action

`ActionName`

The Action about to run.

#### Returns

[`ActionVariantResolution`](/reference/client/type-aliases/actionvariantresolution/)

The Variant and declared transition, or why the Action is
unavailable.
