---
editUrl: false
next: false
prev: false
title: "DiagnosticEntry"
---

Defined in: packages/devtools/src/voice-diagnostics.ts:45

Metadata-only voice or Engine observation.

## Properties

### at

> `readonly` **at**: `number`

Defined in: packages/devtools/src/voice-diagnostics.ts:51

Browser observation time.

***

### durationMs?

> `readonly` `optional` **durationMs?**: `number`

Defined in: packages/devtools/src/voice-diagnostics.ts:68

Producer-reported local duration.

***

### generation?

> `readonly` `optional` **generation?**: `number`

Defined in: packages/devtools/src/voice-diagnostics.ts:70

Connection generation when observed.

***

### id?

> `readonly` `optional` **id?**: `string`

Defined in: packages/devtools/src/voice-diagnostics.ts:62

Opaque tool or request correlation.

***

### kind

> `readonly` **kind**: `"tool_call"` \| `"tool_result"` \| `"engine_started"` \| `"engine_completed"` \| `"engine_error"` \| `"voice_error"` \| `"voice_state"`

Defined in: packages/devtools/src/voice-diagnostics.ts:53

Metadata event category.

***

### ok?

> `readonly` `optional` **ok?**: `boolean`

Defined in: packages/devtools/src/voice-diagnostics.ts:66

Observed tool outcome.

***

### provider?

> `readonly` `optional` **provider?**: `string`

Defined in: packages/devtools/src/voice-diagnostics.ts:49

Application provider label.

***

### providerInstanceId?

> `readonly` `optional` **providerInstanceId?**: `string`

Defined in: packages/devtools/src/voice-diagnostics.ts:47

Unique provider lifetime identity.

***

### state?

> `readonly` `optional` **state?**: `"connected"` \| `"connecting"` \| `"disconnected"` \| `"error"` \| `"disconnecting"` \| `"idle"` \| `"listening"` \| `"thinking"` \| `"speaking"`

Defined in: packages/devtools/src/voice-diagnostics.ts:72

Observed voice state.

***

### status?

> `readonly` `optional` **status?**: `number`

Defined in: packages/devtools/src/voice-diagnostics.ts:83

Reported HTTP status, when present.

***

### tool?

> `readonly` `optional` **tool?**: `"submit_intent"` \| `"get_ui_state"` \| `"get_capabilities"`

Defined in: packages/devtools/src/voice-diagnostics.ts:64

Recognized Maelstrom tool name.
