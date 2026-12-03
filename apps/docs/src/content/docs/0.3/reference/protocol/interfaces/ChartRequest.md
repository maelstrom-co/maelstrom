---
editUrl: false
next: false
prev: false
title: "ChartRequest"
---

Defined in: packages/protocol/src/lib/request.ts:150

Request from client to engine.

Message identity (`id`), session binding (`sessionId`), and timestamp live
on the surrounding [ChartRequestMessage](/reference/protocol/interfaces/chartrequestmessage/) envelope — this payload only
carries the chart state and the reasons for the update.

## Properties

### context

> `readonly` **context**: `object`

Defined in: packages/protocol/src/lib/request.ts:152

#### chartDimensions

> `readonly` **chartDimensions**: [`ChartDimensions`](/reference/protocol/interfaces/chartdimensions/)

#### layoutMode

> `readonly` **layoutMode**: [`LayoutMode`](/reference/protocol/type-aliases/layoutmode/)

#### updateReasons

> `readonly` **updateReasons**: readonly [`UpdateReason`](/reference/protocol/type-aliases/updatereason/)[]

Reasons that triggered this update (can be batched)

***

### instances

> `readonly` **instances**: readonly [`VesselInstanceSnapshot`](/reference/protocol/interfaces/vesselinstancesnapshot/)[]

Defined in: packages/protocol/src/lib/request.ts:159

All Vessel instances with their current variant state

***

### layout

> `readonly` **layout**: [`GridLayout`](/reference/protocol/interfaces/gridlayout/) \| [`TilingLayout`](/reference/protocol/interfaces/tilinglayout/)

Defined in: packages/protocol/src/lib/request.ts:163

Current layout (mode-specific)

***

### skipReply?

> `readonly` `optional` **skipReply?**: `boolean`

Defined in: packages/protocol/src/lib/request.ts:174

When `true`, the caller writes the user-facing reply itself, so the
Planner may omit `userMessage` or return a [NeedsClarification](/reference/protocol/interfaces/needsclarification/)
that asks the user a question, optionally with the layout and Actions it
could already settle. Absent means `false`: the response carries a
`userMessage`. Clients rendering the reply leave it unset. `Engine.handle`
ships a replyless response with `userMessage` absent. It still refuses a
[NeedsClarification](/reference/protocol/interfaces/needsclarification/) result with a `ValidationError` on field
`skipReply`, because a `chart_response` has no shape for a question.

***

### type

> `readonly` **type**: `"chart_request"`

Defined in: packages/protocol/src/lib/request.ts:151

***

### vessels

> `readonly` **vessels**: readonly `object`[]

Defined in: packages/protocol/src/lib/request.ts:161

All registered Vessel definitions
