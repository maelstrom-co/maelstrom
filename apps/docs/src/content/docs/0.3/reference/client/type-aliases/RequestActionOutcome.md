---
editUrl: false
next: false
prev: false
title: "RequestActionOutcome"
---

> **RequestActionOutcome** = [`RequestActionTarget`](/reference/client/interfaces/requestactiontarget/) & \{ `status`: `"pending"`; \} \| \{ `status`: `"ran"`; `value?`: `unknown`; \} \| \{ `reason`: `string`; `status`: `"failed"`; \} \| \{ `reason`: `string`; `status`: `"skipped"`; \} \| \{ `status`: `"unknown"`; \}

Defined in: packages/client/src/lib/orchestrator/request-outcome.types.ts:21

Outcome of one planned Action within the requesting operation's own batch.
Only this request's Action execution contributes; Actions run by other
requests or invoked directly by the application never appear here.
