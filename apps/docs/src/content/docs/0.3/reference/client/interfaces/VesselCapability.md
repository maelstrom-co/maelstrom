---
editUrl: false
next: false
prev: false
title: "VesselCapability"
---

Defined in: packages/protocol/dist/lib/read-capability-snapshot.d.ts:116

Conversational catalog entry for one registered vessel: its purpose, the
variants it can be shown in, and the actions that can transform it.
Deliberately excludes size constraints and props — this answers "what can
be shown and which values an action accepts", not "how to plan a layout".

## Properties

### actions

> `readonly` **actions**: readonly [`VesselCapabilityAction`](/reference/client/interfaces/vesselcapabilityaction/)[]

Defined in: packages/protocol/dist/lib/read-capability-snapshot.d.ts:120

***

### description

> `readonly` **description**: `string`

Defined in: packages/protocol/dist/lib/read-capability-snapshot.d.ts:118

***

### variants

> `readonly` **variants**: readonly [`VesselCapabilityVariant`](/reference/client/interfaces/vesselcapabilityvariant/)[]

Defined in: packages/protocol/dist/lib/read-capability-snapshot.d.ts:119

***

### vesselId

> `readonly` **vesselId**: `VesselId`

Defined in: packages/protocol/dist/lib/read-capability-snapshot.d.ts:117
