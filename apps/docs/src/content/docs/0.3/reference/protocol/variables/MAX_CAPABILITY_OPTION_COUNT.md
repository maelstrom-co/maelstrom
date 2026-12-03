---
editUrl: false
next: false
prev: false
title: "MAX_CAPABILITY_OPTION_COUNT"
---

> `const` **MAX\_CAPABILITY\_OPTION\_COUNT**: `100` = `100`

Defined in: packages/protocol/src/lib/read-capability-snapshot.ts:82

Maximum number of enum values a parameter may project into `options`.
Bounds how much of a model's context budget a single parameter's
option list can consume — a parameter whose enum exceeds this count has
its options omitted rather than truncated; see
[VesselCapabilityParameter.optionsOmitted](/reference/protocol/interfaces/vesselcapabilityparameter/#optionsomitted).
