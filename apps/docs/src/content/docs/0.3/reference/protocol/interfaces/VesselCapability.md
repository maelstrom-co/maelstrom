---
editUrl: false
next: false
prev: false
title: "VesselCapability"
---

Defined in: packages/protocol/src/lib/read-capability-snapshot.ts:124

Conversational catalog entry for one registered vessel: its purpose, the
variants it can be shown in, and the actions that can transform it.
Deliberately excludes size constraints and props — this answers "what can
be shown and which values an action accepts", not "how to plan a layout".

## Properties

### actions

> `readonly` **actions**: readonly [`VesselCapabilityAction`](/reference/protocol/interfaces/vesselcapabilityaction/)[]

Defined in: packages/protocol/src/lib/read-capability-snapshot.ts:128

***

### description

> `readonly` **description**: `string`

Defined in: packages/protocol/src/lib/read-capability-snapshot.ts:126

***

### variants

> `readonly` **variants**: readonly [`VesselCapabilityVariant`](/reference/protocol/interfaces/vesselcapabilityvariant/)[]

Defined in: packages/protocol/src/lib/read-capability-snapshot.ts:127

***

### vesselId

> `readonly` **vesselId**: [`VesselId`](/reference/protocol/type-aliases/vesselid/)

Defined in: packages/protocol/src/lib/read-capability-snapshot.ts:125
