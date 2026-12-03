---
editUrl: false
next: false
prev: false
title: "ToolResult"
---

> **ToolResult** = [`SubmitIntentToolResult`](/reference/realtime/interfaces/submitintenttoolresult/) \| `UIStructuralSnapshot` \| `CapabilitySnapshot`

Defined in: packages/realtime/src/lib/realtime-session/provider-adapter.types.ts:221

Everything an adapter can receive at [RealtimeProviderAdapter.sendToolResult](/reference/realtime/interfaces/realtimeprovideradapter/#sendtoolresult):
either the dual-field [SubmitIntentToolResult](/reference/realtime/interfaces/submitintenttoolresult/) from `submit_intent`, or a raw
snapshot from the read-only `get_ui_state` / `get_capabilities` pulls (which
a speech-native model reads as JSON, and a speaking adapter serializes rather
than voicing). The `ok` field is present only on [SubmitIntentToolResult](/reference/realtime/interfaces/submitintenttoolresult/),
so adapters discriminate on it.
