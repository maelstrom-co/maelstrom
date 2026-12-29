# @maelstrom-co/client

[![license](https://img.shields.io/badge/license-MIT-blue.svg?style=flat-square)](https://github.com/maelstrom-co/maelstrom/blob/main/LICENSE)

Framework-agnostic client core for Maelstrom.

📚 **Full documentation:** <https://docs.maelstrom-ai.co/reference/client/readme/>

## Install

```bash
bun add @maelstrom-co/client @maelstrom-co/protocol
```

Or: `npm install` / `pnpm add` / `yarn add @maelstrom-co/client @maelstrom-co/protocol`

## What it does

- **Orchestrator** — applies layout then executes actions, in two modes — see [Core Concepts](https://docs.maelstrom-ai.co/getting-started/core-concepts/) for the full pipeline
  - Request and reply: `processIntent` sends one intent and resolves with the engine response. It throws `RequestInFlightError` while another request is in flight.
  - Agent conversation: `sendMessage` sends what the user typed or said to the engine agent and returns an input id with a `result` promise. It never reports busy and never throws. The Orchestrator applies the UI changes the agent plans and tracks each input's Agent Run in `orchestrator.agent.runs`.
- **Vessel registry** — registers vessel definitions so the engine knows what components are available
- **Chart Manager** — tracks grid dimensions and applies engine layout directives as CSS positioning
- **Connectors** — transport-agnostic contract:
  - `WebSocketConnector` — for the Maelstrom WebSocket engine
  - `HttpConnector` — for request/response flows

## Quick example

```ts
import { Orchestrator, WebSocketConnector } from '@maelstrom-co/client';
import { defineVessel } from '@maelstrom-co/protocol';

const greetingDefinition = defineVessel({
  id: 'greeting',
  name: 'Greeting',
  description: 'Displays a greeting message to the user.',
  defaultVariant: 'compact',
  variants: {
    compact: {
      description: 'Short one-line greeting',
      props: { message: 'Hello!' },
      minSize: { width: 2, height: 1 },
      actions: [],
    },
  },
});

const connector = new WebSocketConnector({ url: 'ws://localhost:3001/ws' });
const orchestrator = new Orchestrator(connector);

orchestrator.vesselManager.registerVessel(greetingDefinition);
orchestrator.chartManager.setDimensions({ columns: 12, rows: 8 });

await orchestrator.connect();
await orchestrator.processIntent('show me a greeting');
```

Both calls reject on transport or LLM errors — wrap in try/catch in real apps.

## Agent conversation

The agent loop is experimental in 0.3 and may change in any minor release, without deprecation aliases.

```ts
const { inputId, result } = orchestrator.sendMessage('show me a greeting');
const run = await result;
if (run.status === 'finished') console.log(run.reply);
```

`sendMessage` returns at once. The agent answers over time, and the Orchestrator applies each UI change it plans, Layout first, then Actions. `result` settles exactly once and never rejects, with the input's Agent Run state at that moment. Its `status` is `finished`, `ignored` (the agent treated the input as noise), `failed`, `lost` (the outcome is unknown, so do not resend automatically) or `not_submitted` (the message never left the client, for example because the Orchestrator is not connected).

`orchestrator.agent.runs` is a TanStack Store with the state of the latest 20 inputs, oldest first, and the latest one as `run`. Open runs are `pending` (sent, not accepted yet), `working` and `streaming`. Fields belong to their status: `outcome` only on `finished`, `error` only on `failed` and `not_submitted`, `lostReason` only on `lost`, and `runId`, `disposition` and `ack` once the agent accepted the input. `isSettled(run)` tells settled runs from open ones.

```ts
const subscription = orchestrator.agent.runs.subscribe(() => {
  const { run } = orchestrator.agent.runs.state;
  if (run?.status === 'streaming') console.log(run.reply);
});
```

`orchestrator.agent.history` is a TanStack Store with the session's conversation in the shape `getHistory` returns, plus a load `status` (`idle`, `loading`, `ready` or `error`). It reads the history once the Orchestrator is connected and the store has a subscriber, reads it again on every reconnect and clears it when the connector is replaced. Between reads the engine pushes each turn as its transcript grows, so a turn shows the user's input when the Agent Run starts and the reply as it streams.

```ts
const subscription = orchestrator.agent.history.subscribe(() => {
  const { entries } = orchestrator.agent.history.state;
  renderConversation(entries);
});
```

To follow the raw event stream instead, subscribe on `orchestrator.agent.events`:

```ts
const offPlaceholder = orchestrator.agent.events.on('placeholder', (event) => {
  // Show a pending state
});
const offMessage = orchestrator.agent.events.on('message', (event) => {
  // Append the streamed text delta
});
const offFinished = orchestrator.agent.events.on('finished', (event) => {
  // The run is done
});
const offUnconfirmed = orchestrator.agent.events.on(
  'terminal_unconfirmed',
  (event) => {
    // Clear the pending indicator for event.runId only.
    console.warn('Run outcome is unknown:', event.runId);
  },
);
const offLost = orchestrator.agent.events.on('conversation_lost', (event) => {
  // event.reason is 'disconnected', 'connector_replaced' or 'stale_run'
});
```

Each `on` call returns an unsubscribe function. On each `ui_change` the Orchestrator applies the layout, runs the actions, then reports the result to the engine. Two more events report what already happened. `accepted` links the `inputId` that `sendMessage` returned to the Agent Run that handles it, with the agent's disposition and its short `ack`. `ui_change` fires once the Orchestrator finished applying a change, with its `runId`, `changeId` and one outcome per Action. It fires even when the report could not be sent, and a change still applying when the conversation is lost reports no `ui_change`. Listeners can alter neither the apply nor the report. The agent session ends with the socket, so `conversation_lost` fires on every disconnect after agent activity, and also when the Orchestrator is disposed. An `error` event reports a failure outside any Agent Run, such as an admission rejection, and carries the `inputId` when the failure relates to an input.

`terminal_unconfirmed` means the agent sent a terminal event for a UI-only run, but the event did not confirm the run's outcome. The Orchestrator stops that run's silence watch before it emits `terminal_unconfirmed`. Clear the pending indicator on this event without waiting for `conversation_lost` or `finished`. The tracker marks only the run named by `event.runId` as `lost` with `lostReason: 'stale_run'`. Other open runs keep waiting.

`agentRunStaleTimeoutMs` sets the silence window (150000 ms by default; `Infinity` disables it). A matching `placeholder` refreshes the window for a pending input. Acceptance can start a run's window. Stream traffic can keep a queued run alive until its own activity begins. After that, the run's own progress refreshes its window. Applying a UI change locally pauses the applying run's window and those of pending inputs and queued runs waiting behind the change. The paused windows restart when the corresponding application work settles.

The first window to expire clears all watches and emits `conversation_lost` with reason `stale_run`. This settles every open input's `result` as `lost`. Late events can still update the store, but they cannot change a settled `result`. Both kinds of loss leave the outcome unknown. They do not prove server failure, so do not replay the input automatically.

`HttpConnector` cannot carry the agent conversation. `sendMessage` settles `not_submitted` there, with the `AgentWireUnsupportedError` message, so use `WebSocketConnector`.

If you call `WebSocketConnector.process` directly in agent mode, use a fresh
input ID and a fresh Chart snapshot for each later request. On the same socket,
the connector rejects completed and safely refused IDs before sending. A safe
refusal allows a new request; it does not retry the previous one.

## Operational telemetry

`attachClientTelemetry(orchestrator, telemetry)` observes local request, atomic
application, and Action outcomes through `@maelstrom-co/telemetry`. Attach before
connecting. It enables neither remote Engine diagnostics nor content capture.
The attachment returns `{ release, drained }`. Stop producing work, release every
attachment, and await its drain before the final application-owned flush and disposal.
Repeated attachments share one subscription
until their last release. Omitted or disabled telemetry does not subscribe.

Use `DiagnosticChannel.diagnosticsObserved` and `addDiagnosticSource` for full
diagnostics. The deprecated `observed` and `addSource` aliases retain those
semantics. `locallyObserved` includes metadata and full diagnostic consumers;
`addLocalSource` starts local producer work for either kind of consumer.
Forwarded Engine and attached voice evidence use `emitDiagnostic` and never
notify local metadata subscribers.

Cancellation reported by a structured connector remains separate from failure.
Application duration uses the local command-start and settlement boundaries;
it does not prove browser paint. Unknown classifications stay unknown.
`ConnectorError` supplies explicit cancellation, transport, timeout, or
invalid-response provenance. Error names alone do not establish cancellation. HTTP error status alone leaves the failure category unknown.
Disposal cancels pending requests; only received responses can count as discarded
applications.
See the [telemetry package](../telemetry/README.md) for the sink contract and limits.

## Docs

- Quick start: https://docs.maelstrom-ai.co/getting-started/quick-start/
- Core concepts: https://docs.maelstrom-ai.co/getting-started/core-concepts/
- Client guides: https://docs.maelstrom-ai.co/guides/client/custom-connectors/
- Optional DevTools: [attach a framework-independent collector](https://docs.maelstrom-ai.co/guides/devtools/#use-the-core-without-react) with `@maelstrom-co/devtools` before connecting the Orchestrator.
- API reference: https://docs.maelstrom-ai.co/reference/client/readme/

## License

MIT
