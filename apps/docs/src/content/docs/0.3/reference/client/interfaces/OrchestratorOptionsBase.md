---
editUrl: false
next: false
prev: false
title: "OrchestratorOptionsBase"
---

Defined in: packages/client/src/lib/orchestrator/orchestrator.types.ts:17

Options that apply under every layout mode.

[OrchestratorOptions](/reference/client/type-aliases/orchestratoroptions/) pairs these with the mode-specific
`layoutMode` / `initialLayout` fields.

## Extended by

- [`GridOrchestratorOptions`](/reference/client/interfaces/gridorchestratoroptions/)
- [`TilingOrchestratorOptions`](/reference/client/interfaces/tilingorchestratoroptions/)

## Properties

### agentRunStaleTimeoutMs?

> `optional` **agentRunStaleTimeoutMs?**: `number`

Defined in: packages/client/src/lib/orchestrator/orchestrator.types.ts:39

Silence window in ms after which an Agent Run that has seen no
`finished` event is treated as lost, emitting `conversation_lost` with
reason `'stale_run'` (default: 150000). Pass `Infinity` to disable the
safety net. Zero, negative, or `NaN` values throw at construction, as do
finite values above 2147483647 (the largest delay a timer accepts).
The default is the Engine's 120 s Agent Run budget plus its 30 s Layout
acknowledgement wait, so a live server normally sends `finished` first.

***

### connection?

> `optional` **connection?**: `Partial`\<[`ConnectionOptions`](/reference/client/interfaces/connectionoptions/)\>

Defined in: packages/client/src/lib/orchestrator/orchestrator.types.ts:41

Connection options for the ConnectionManager

***

### debounceDelayMs?

> `optional` **debounceDelayMs?**: `number`

Defined in: packages/client/src/lib/orchestrator/orchestrator.types.ts:25

Debounce delay for update batching in ms (default: 300)

***

### debug?

> `optional` **debug?**: `boolean`

Defined in: packages/client/src/lib/orchestrator/orchestrator.types.ts:23

Enable debug logging (default: false)

***

### intentQueue?

> `optional` **intentQueue?**: [`IntentQueueOptions`](/reference/client/interfaces/intentqueueoptions/)

Defined in: packages/client/src/lib/orchestrator/orchestrator.types.ts:19

Mount-time bounded FIFO policy; invalid positive bounds throw at construction.

***

### maxWaitMs?

> `optional` **maxWaitMs?**: `number`

Defined in: packages/client/src/lib/orchestrator/orchestrator.types.ts:27

Maximum wait time before forcing an update flush in ms (default: 1000)

***

### readyTimeoutMs?

> `optional` **readyTimeoutMs?**: `number`

Defined in: packages/client/src/lib/orchestrator/orchestrator.types.ts:29

Max wait time for instance readiness before skipping actions in ms (default: 500)

***

### sessionId?

> `optional` **sessionId?**: [`SessionId`](/reference/client/type-aliases/sessionid/)

Defined in: packages/client/src/lib/orchestrator/orchestrator.types.ts:21

Session ID for conversation continuity. Auto-generated if omitted.

***

### vessels?

> `optional` **vessels?**: readonly `VesselDefinition`[]

Defined in: packages/client/src/lib/orchestrator/orchestrator.types.ts:57

Vessel definitions to register before
[TilingOrchestratorOptions.initialLayout](/reference/client/interfaces/tilingorchestratoroptions/#initiallayout) is validated and applied.
Equivalent to calling `vesselManager.registerVessel()` for each
immediately after construction — including its report-don't-throw
behavior: a definition that fails schema validation is skipped and
logged rather than aborting construction, so one bad vessel cannot take
down every other vessel. Registering here (rather than after
construction) exists so an `initialLayout` seed can reference these
vessels — the registry starts out empty otherwise. The one place this
still throws is indirect: if `initialLayout` names an instance whose
vessel failed validation (or was never listed here), construction
throws naming that instance and vessel — a seed genuinely cannot be
honored without the vessel it names.
