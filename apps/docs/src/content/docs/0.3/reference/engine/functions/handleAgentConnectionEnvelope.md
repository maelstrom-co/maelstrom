---
editUrl: false
next: false
prev: false
title: "handleAgentConnectionEnvelope"
---

> **handleAgentConnectionEnvelope**(`connection`, `envelope`): `Promise`\<`ServerEnvelope` \| `null`\>

Defined in: packages/engine/src/lib/agent-connection-envelope.ts:100

Answers a history or assistant injection Envelope from an open
[AgentConnection](/reference/engine/interfaces/agentconnection/), the counterpart of
import('./envelope-handler.js').handleEnvelope for connections with
an Agent Session. The mapping, by frame type:

- **`client.history.get`** → [AgentConnection.getHistory](/reference/engine/interfaces/agentconnection/#gethistory), answered
  with a correlated `engine.history.response`.
- **`client.assistant_message.acknowledged`** →
  [AgentConnection.addAssistantMessage](/reference/engine/interfaces/agentconnection/#addassistantmessage). An accepted message answers a
  correlated `engine.assistant_message.result` with outcome `inserted` or
  `deduped`. A refusal answers a correlated `engine.error` carrying the
  refusal `code` and its user-safe text.
- **`assistant_message`** → [AgentConnection.addAssistantMessage](/reference/engine/interfaces/agentconnection/#addassistantmessage),
  then always `null`. This legacy arm stays fire-and-forget.

Never rejects. On the history and acknowledged arms, a thrown failure
answers a correlated `engine.error` with a fixed message, never the thrown
error's own text. The legacy arm answers `null` even when recording is
refused or throws.

The caller must first confirm that `envelope.sessionId` is the
connection's session. A history read answers for the connection's own
session whatever the envelope says.

:::caution[Experimental]
This API should not be used in production and may be trimmed from a public release.
:::

## Parameters

### connection

[`AgentConnection`](/reference/engine/interfaces/agentconnection/)

### envelope

[`AgentConnectionEnvelope`](/reference/engine/type-aliases/agentconnectionenvelope/)

## Returns

`Promise`\<`ServerEnvelope` \| `null`\>

## Example

```ts
// Per browser connection bound to `sessionId`: an open Agent Session
// answers history and injections from its transcript, otherwise the
// Engine's history store does.
const decoded = decodeClientEnvelope(raw);
const frame = isErr(decoded) ? null : decoded.value;
let reply: ServerEnvelope | null = null;
if (agentConnection && frame && isAgentConnectionEnvelope(frame)) {
  if (frame.sessionId === sessionId)
    reply = await handleAgentConnectionEnvelope(agentConnection, frame);
  // A legacy assistant_message stays fire-and-forget, even on a mismatch.
  else if (frame.type !== 'assistant_message')
    reply = EngineErrorMessage({
      requestId: frame.id,
      sessionId: frame.sessionId,
      code: 'session_mismatch',
      error: 'The frame belongs to a different session.',
    });
} else {
  reply = await handleEnvelope(engine, raw);
}
if (reply) ws.send(encodeEnvelope(reply));
```

 The agent loop is experimental in 0.3 and may change in any minor release.
