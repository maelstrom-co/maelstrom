---
editUrl: false
next: false
prev: false
title: "isAgentConnectionEnvelope"
---

> **isAgentConnectionEnvelope**(`envelope`): `envelope is AgentConnectionEnvelope`

Defined in: packages/engine/src/lib/agent-connection-envelope.ts:38

Whether a decoded client Envelope is one that
[handleAgentConnectionEnvelope](/reference/engine/functions/handleagentconnectionenvelope/) answers from an open
[AgentConnection](/reference/engine/interfaces/agentconnection/). Hosts use it to route a frame to the connection
when one is open and to import('./envelope-handler.js').handleEnvelope
otherwise.

 The agent loop is experimental in 0.3 and may change in any minor release.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Parameters

### envelope

`ClientEnvelope`

## Returns

`envelope is AgentConnectionEnvelope`
