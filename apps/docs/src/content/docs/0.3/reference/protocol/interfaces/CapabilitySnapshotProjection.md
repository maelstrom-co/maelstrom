---
editUrl: false
next: false
prev: false
title: "CapabilitySnapshotProjection"
---

Defined in: packages/protocol/src/lib/read-capability-snapshot.ts:180

What [readCapabilitySnapshot](/reference/protocol/functions/readcapabilitysnapshot/) returns: the catalog itself plus the
developer-facing record of everything the projection had to leave out.

The two travel together because the projection is pure — it reports its
own lossiness rather than logging it, leaving the caller to decide how
loudly to surface it (for example, `Orchestrator.getCapabilitySnapshot()`
warns once, then debugs).

## Properties

### optionOmissions

> `readonly` **optionOmissions**: readonly [`CapabilityOptionOmission`](/reference/protocol/interfaces/capabilityoptionomission/)[]

Defined in: packages/protocol/src/lib/read-capability-snapshot.ts:182

***

### snapshot

> `readonly` **snapshot**: [`CapabilitySnapshot`](/reference/protocol/interfaces/capabilitysnapshot/)

Defined in: packages/protocol/src/lib/read-capability-snapshot.ts:181
