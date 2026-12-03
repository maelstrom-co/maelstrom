---
editUrl: false
next: false
prev: false
title: "AgentHistoryStatus"
---

> **AgentHistoryStatus** = `"idle"` \| `"loading"` \| `"ready"` \| `"error"`

Defined in: packages/client/dist/lib/orchestrator/agent-history-tracker.d.ts:11

Where the conversation history stands: `idle` before anything subscribed
while connected, `loading` while the Engine's history is being read,
`ready` once it was read and `error` when the newest read failed.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::
