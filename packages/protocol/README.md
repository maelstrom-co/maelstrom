# @maelstrom-co/protocol

[![license](https://img.shields.io/badge/license-MIT-blue.svg?style=flat-square)](https://github.com/maelstrom-co/maelstrom/blob/main/LICENSE)

Shared types, Zod schemas, and message envelopes for Maelstrom. Both the engine and everything that talks to it import from this package — the protocol is the contract that survives implementation changes.

📚 **Full documentation:** <https://docs.maelstrom-ai.co/reference/protocol/readme/>

The protocol is transport-agnostic. WebSocket, HTTP, in-process, or your own carrier — every payload is the same shape on both sides.

> Looking for an introduction? See [The Protocol](https://docs.maelstrom-ai.co/understanding/protocol) on the docs site. This README is the technical reference for the package surface.

---

## Quickstart

```ts
import {
  ChartRequestMessage,
  SessionId,
  defineVessel,
  validateVessel,
} from '@maelstrom-co/protocol';

const calendar = defineVessel({
  id: 'calendar',
  name: 'Calendar',
  description: 'Shows a month or week view',
  defaultVariant: 'month',
  variants: {
    month: {
      props: {},
      minSize: { width: 4, height: 3 },
      actions: [
        {
          name: 'showWeek',
          description: 'Switch to a week view',
          transitionsTo: 'week',
        },
      ],
    },
    week: {
      props: {},
      minSize: { width: 3, height: 2 },
      actions: [],
    },
  },
});

const validation = validateVessel(calendar);
if (!validation.valid) {
  throw new Error(validation.issues.map((i) => i.message).join(', '));
}

const message = ChartRequestMessage({
  sessionId: SessionId('user-42'),
  request: /* build a ChartRequest */,
});
```

---

## Branded IDs

Every identifier in Maelstrom is a branded string — structurally `string`, nominally distinct. Brands prevent the confusion bugs that pure-string IDs invite (passing a `VesselId` where an `InstanceId` was expected) and erase to plain strings on the wire.

| Brand          | Auto-generated      | Used for                                  |
|----------------|---------------------|-------------------------------------------|
| `SessionId`    | `session-<Nano ID>` | One conversation                          |
| `MessageId`    | Nano ID             | One envelope                              |
| `InstanceId`   | No                  | One mounted vessel on the chart           |
| `VesselId`     | No                  | A registered vessel type                  |
| `VariantName`  | No                  | A state within a vessel                   |
| `ActionName`   | No                  | A transition exposed by a variant         |
| `RunId`        | No                  | One Agent Run                             |
| `CallId`       | No                  | One call the agent loop makes             |
| `ChangeId`     | No                  | One UI change the browser acknowledges    |

```ts
import { SessionId, VesselId, MessageId } from '@maelstrom-co/protocol';

const session = SessionId();             // auto-generated, e.g. session-<nanoid>
const explicit = SessionId('user-42');   // existing identifier

const vessel = VesselId('calendar');     // always developer-provided

session === vessel;  // type error — different brands
```

`SessionId()` and `MessageId()` accept an optional override so you can rehydrate stored sessions or supply deterministic IDs in tests. The remaining brands accept only an explicit value — empty strings are rejected at construction.

---

## Message envelopes

Every input to the engine is an `EngineMessage` — a tagged envelope carrying `sessionId`, `id`, and `timestamp` alongside the variant payload. Outputs use the same envelope pattern with `EngineOutput`, carrying `sessionId` and `id` so callers can correlate request and response.

```ts
type EngineMessage =
  | { type: 'chart_request';     sessionId; id; timestamp; request }
  | { type: 'assistant_message'; sessionId; id; timestamp; content };

type EngineOutput =
  | { type: 'chart_response';           sessionId; id; response }
  | { type: 'assistant_message_result'; sessionId; id; outcome };
```

### Variants

**`ChartRequestMessage`** — asks the engine for a layout and execution plan. Carries a `ChartRequest` describing the current chart state, registered vessels, and the reasons for the update.

**`AssistantInjectionMessage`** records developer-supplied content in configured Engine history without invoking the Planner. The Engine rejects injections when history is not configured. The corresponding `assistant_message_result` output reports `outcome: 'inserted' | 'deduped'`, subject to the retention limits described under [duplex wire envelopes](#duplex-wire-envelopes).

### Smart constructors

Envelopes are constructed via factories that share their name with their type (the identifier doubles as type and value, exploiting TypeScript's separate namespaces). The factory fills in `id` (Nano ID) and `timestamp` (`Date.now()`) unless you pass them.

```ts
import {
  ChartRequestMessage,
  AssistantInjectionMessage,
  SessionId,
  MessageId,
} from '@maelstrom-co/protocol';

const chartMsg = ChartRequestMessage({
  sessionId: SessionId('user-42'),
  request: buildChartRequest(),
});

// Explicit id/timestamp when you need them (rehydration, replay, tests)
const injection = AssistantInjectionMessage({
  sessionId: SessionId('user-42'),
  content: 'FYI: flights tend to be cheaper on Tuesdays.',
  id: MessageId('injection-1'),
  timestamp: 1_700_000_000_000,
});
```

A non-finite `timestamp` (`NaN`, `±Infinity`) is rejected at construction — it would silently corrupt history ordering, which sorts by this field.

### Duplex wire envelopes

The duplex transport exchanges `ClientEnvelope` and `ServerEnvelope` values. Chart requests and assistant injections use these wire shapes (`?` marks an optional field):

```text
AcknowledgedAssistantMessage {
  type: 'client.assistant_message.acknowledged';
  id: MessageId;
  sessionId: SessionId;
  timestamp: number;
  content: string;
}

AssistantMessageResultMessage {
  type: 'engine.assistant_message.result';
  requestId: MessageId;
  sessionId: SessionId;
  outcome: 'inserted' | 'deduped';
}

MaelstromResponseMessage {
  type: 'engine.maelstrom.response';
  requestId: MessageId;
  sessionId?: SessionId;
  response: MaelstromResponse;
}

EngineErrorMessage {
  type: 'engine.error';
  requestId?: MessageId;
  sessionId?: SessionId;
  error: string;
  code?: string;
}
```

`AcknowledgedAssistantMessage()` constructs an injection that requests a receipt. It generates `id` and defaults `timestamp` to `Date.now()` when omitted. The constructor rejects empty or whitespace-only IDs, empty content, and non-finite timestamps.

Both injection variants require configured Engine history. Without it, the Engine rejects the injection and records no content. For a valid legacy `assistant_message`, `handleEnvelope` suppresses Engine failures and returns no reply. Use acknowledged injections when callers need failure responses.

The Engine host maps the acknowledged request to an assistant injection. On success, it returns `engine.assistant_message.result`, with the request's `id` in `requestId` and the same `sessionId`. Failure produces a correlated `engine.error`.

An `inserted` outcome means the store accepted the append. History limits may immediately remove that entry, so replaying its ID can return `inserted` again. A `deduped` outcome means the store found an entry with that ID in the session. The protocol does not guarantee permanent deduplication.

A successful `chart_request` produces `engine.maelstrom.response`; failure produces `engine.error`. The response's `requestId` echoes the input's `id`. Errors can omit `requestId` when the host cannot recover it from the incoming frame. Clients must accept absent or unknown error codes and use `error` as the display message.

The Engine's `handleEnvelope` adapter decodes an incoming frame and resolves to a `ServerEnvelope` or `null`. The host encodes each non-null reply with `encodeEnvelope` before sending it. Clients decode replies with `decodeServerEnvelope`.

### Agent wire frames

The agent loop is experimental in 0.3 and may change in any minor release, without deprecation aliases.

The agent wire travels inside two wrapper frames. `client.agent.input` (`AgentInputMessage`) carries one `AgentInput` under `input`, and `engine.agent.event` (`AgentEventMessage`) carries one `AgentEvent` under `event`. Both frames carry `id` and `sessionId` and decode through `decodeClientEnvelope` / `decodeServerEnvelope`.

```ts
type AgentInput =
  | { type: 'utterance'; version: 4; inputId: MessageId; text: string; chart: ChartRequest; source: 'text' | 'voice' }
  | { type: 'chart_request'; version: 4; inputId: MessageId; request: ChartRequest }
  | { type: 'ui_applied'; version: 4; acknowledgmentId: MessageId; changeId: ChangeId; status: 'applied' | 'failed' | 'unknown'; chart: ChartRequest; actionOutcomes: AgentActionOutcome[] };

type AgentEvent =
  | { type: 'placeholder'; version: 4; inputId: MessageId; text: string }
  | { type: 'accepted'; version: 4; inputId: MessageId; runId: RunId | null; disposition: AgentDisposition; ack: string }
  | { type: 'message'; version: 4; runId: RunId; turnId: string; delta: string }
  | { type: 'ui_change'; version: 4; runId: RunId | null; changeId: ChangeId; response: MaelstromResponse }
  | { type: 'finished'; version: 4; runId: RunId; ok: boolean; reason: AgentFinishReason; reply?: string; metrics: AgentRunMetrics; error?: string; code?: string; screenUnconfirmed?: true; uiSettlement?: AgentUiSettlement }
  | { type: 'refused'; version: 4; inputId: MessageId; error: string; code: string; continuation: 'safe' | 'fenced' }
  | { type: 'error'; version: 4; inputId?: MessageId; changeId?: ChangeId; runId?: RunId; error: string; code?: string }
  | { type: 'started'; version: 4; runId: RunId }
  | { type: 'tool_call'; version: 4; runId: RunId; turnId: string; callId: CallId; name: string }
  | { type: 'tool_result'; version: 4; runId: RunId; turnId: string; callId: CallId; name: string; ok: boolean; summary: string }
  | { type: 'history'; version: 4; entry: SessionHistoryEntry };
```

`AgentInputMessage()` and `AgentEventMessage()` are smart constructors like the other frames, but they default only `id` (agent frames carry no `timestamp`):

```ts
const frame = AgentInputMessage({ sessionId, input: utterance });
ws.send(encodeEnvelope(frame));
```

Every member carries `version` equal to `AGENT_WIRE_VERSION` (4). Upgrade the browser and Engine together. A v4 decoder rejects v3 frames, and a v3 decoder rejects v4 frames. Required evidence, new members, and new enum values require a version bump. Optional fields may keep the version when ignoring them preserves semantics. `CallId` is distinct from the provider's `ToolCallId`.

UI-only utterances and client-dispatched Chart requests start a server-minted run without a model loop. The run sends `placeholder` and `accepted`, then `ui_change` if it has a batch. Its `finished` follows the acknowledgement or the acknowledgement deadline. A plan can end before dispatch; a client-dispatched request with a valid planned response always sends a change. In `accepted`, only `noise` has a null `runId`.

The native `chart_request` input carries the client's complete dispatch-time request. Resize, mutation, and user reasons remain intact. While a run is pending, a UI-only connection reports `connection_busy` and sends a `refused` terminal with `continuation: 'safe'` without accepting the input or issuing a change. If the session cannot accept later Chart requests, the refusal carries `continuation: 'fenced'`. The continuation is required. A diagnostic `error` alone never releases admission. The client owns FIFO admission and update coalescing; a later dispatch captures current state again. Prior acknowledgement Charts do not supply this input's planning state. This member travels inside `client.agent.input`; it is distinct from the top-level request/reply `chart_request` envelope.

| Batch status | Required evidence | Connection outcome |
| --- | --- | --- |
| `applied` | Layout and every Action succeeded; one `{ ok: true }` per Action, in Execution Plan order. | Confirmed application. A sibling goal can still fail or ask a question. |
| `failed` | Layout refusal before Actions; no Action outcomes. This includes zero-Action batches. | `ui_apply_failed`; later work may continue using the acknowledged Chart. |
| `unknown` | Partial or uncertain effects; outcomes may be an incomplete prefix, including none. | `ui_apply_unknown`; for a client-dispatched request, queued work is cancelled and admission stops on that connection. |

The decoder rejects missing status, `applied` with any false outcome, and `failed` with any outcome. The connection checks outcome count against the delivered plan: excess evidence or incomplete `applied` evidence leaves the change pending. `unknown` remains unknown even when every reported Action succeeded. `chart` carries the observed Chart after settlement, including a refused or partial change. Positional evidence trusts the browser to match each Action; it does not independently verify Action identities or durable business effects.

Acknowledgement timeout on a client-dispatched request also stops the connection. Independent utterances may continue after an earlier utterance times out. Late evidence or a fresh Chart cannot reopen it. Configured tool loops settle each show separately: refusal produces `ui_apply_failed`, uncertainty produces `ui_apply_unknown`, and both record an accurate transcript note. Other queued shows may continue; the acknowledged show is not requeued. Neither continuation nor a fresh Chart reconciles uncertain application effects. See [Streaming connections](../engine/README.md#streaming-connections) for timing and admission limits.

`finished` carries `reply` only when there is reply text. It is the last turn's full text on success and the closing message on a budget ending. It is absent when the run failed, was cancelled or ended without text.

Every accepted UI-only run includes `finished.uiSettlement`. The terminal
identifies the accepted input and run. `application` is `not_dispatched`,
`applied`, `failed` (a refused Layout), or `unknown` (partial or uncertain
effects). Dispatched outcomes name the change. If the Engine received an
acknowledgement, the terminal echoes its `acknowledgmentId` and ordered Action
success flags. Before releasing a dependent request, the browser checks the
terminal's `continuation` against its own evidence.

`goals` preserves the Planner's decisions in input order, including each
named clarification's question and options. A `planned` verdict can have an
`unknown` effect. A Planner failure before any decision leaves `goals` empty.
The run's `ok`, `reason` and `code` still describe the aggregate outcome. The
same decisions and aggregate failure appear in history under `uiOutcome`.

`finished.metrics` counts `turns`, `toolCalls`, `elapsedMs`, `inputTokens` and `outputTokens`. `toolCalls` is an object `{ requested, admitted }`. `requested` counts every tool call the model asked for, including the ones the run refused. `admitted` counts the calls the run's policy let through, and a call whose arguments are rejected after admission still counts.

Agent runs send `placeholder`, then `accepted` with disposition `agent` and a non-null `runId`. `started` follows once the loop actually begins, which may be after a queue wait. `started` is sent for agent runs only, never for `ui_only` runs. While the loop runs, `message` deltas stream per `turnId` and each `tool_call` is followed by one `tool_result` with the same `callId`. A non-null `runId` in `accepted` is followed by exactly one `finished` for that run. A `tool_call` names the tool but carries no arguments. A `tool_result` reports `ok` and a `summary` that is not whitespace-only and at most 200 characters, and a failed call describes its cause in `summary`.

An agent run can also send a `ui_change` when its model calls `change_screen`. It carries the run's `runId` and a `changeId`, and has no `userMessage`. A failed Screen Change is reported with `error` carrying `runId` and `changeId`, not with `finished`. That `changeId` may name a change that no `ui_change` carried. An acknowledgement timeout is reported the same way with code `ui_ack_timeout`. A run waits for its `change_screen` calls, so these events normally precede its `finished`. They can follow it only when the run was cancelled or ended on a budget or error while a change was still awaiting acknowledgement.

---

## ChartRequest

The payload carried inside `ChartRequestMessage`. It tells the engine everything it needs to make a decision: chart dimensions, layout mode, current vessel instances, registered vessel definitions, and the reasons that triggered the request.

```ts
interface ChartRequest {
  type: 'chart_request';
  context: {
    updateReasons: readonly UpdateReason[];
    chartDimensions: ChartDimensions;
    layoutMode: 'grid' | 'tiling';
  };
  instances: readonly VesselInstanceSnapshot[];
  vessels: readonly Vessel[];
  layout: GridLayout | TilingLayout;
  skipReply?: boolean;
}
```

Identity (`id`), session binding (`sessionId`), and timestamp live on the surrounding envelope, not in this payload.

### skipReply

`skipReply` is optional and defaults to `false`. A client that renders the Planner's reply leaves it unset. It is for a caller that owns the conversation itself, such as an agent loop. The caller writes what the user reads and hears, so the Planner may omit `userMessage` or answer with a `NeedsClarification` result that asks the user a question, optionally with the layout and Actions it could already settle. See [Planner output](#planner-output). `Engine.handle` ships a replyless plan result as a `MaelstromResponse` without `userMessage`. It still refuses a `NeedsClarification` result with a `ValidationError` on field `skipReply`, because a `chart_response` has no shape for a question.

`ChartRequestSchema` strips unknown keys, including the `intentFacts` key older clients sent. A `user_intent` reason's `referents` reach every Planner stage unchanged, but the built-in Planners do not render them yet. Put values they need into the reason's intent text.

### Update reasons

Three discriminated reasons can trigger an update. A single `ChartRequest` can batch any combination — the engine considers them together.

```ts
type UpdateReason =
  | { type: 'user_intent';     id?: string; intent: string; referents?: Readonly<Record<string, JsonValue>> }
  | { type: 'chart_resize';    previous: ChartDimensions; current: ChartDimensions }
  | { type: 'vessel_mutation'; instanceId: InstanceId; changes: string };
```

- **`user_intent`** — text the user typed or spoke.
- **`chart_resize`** — the chart container changed size; carries before/after, not a delta.
- **`vessel_mutation`** — an active vessel changed state.

A `user_intent` reason has two optional fields for a caller that sends several goals in one request:

- `id` names the reason so a Planner verdict can point at it. It is unique within the request and never blank.
- `referents` holds exact values the caller already knows, such as ids and quantities, carried to every Planner stage unchanged. A Planner decides whether to read them. They are inputs, not instructions. The Planner still chooses the Actions and their parameters. Every value must be a `JsonValue`, and `UserIntentReasonSchema` rejects anything JSON cannot carry, such as a function or an `undefined` property.

```ts
const request: ChartRequest = {
  ...baseRequest,
  skipReply: true,
  context: {
    ...baseRequest.context,
    updateReasons: [
      { type: 'user_intent', id: 'r1', intent: 'Show my latest order', referents: { orderId: 'ORD-42' } },
    ],
  },
};
```

### Vessel instance snapshots

Each vessel instance that is currently mounted is represented by a snapshot:

```ts
interface VesselInstanceSnapshot {
  instanceId: InstanceId;
  vesselId: VesselId;
  variant: VariantName;
}
```

---

## MaelstromResponse

The payload returned inside `ChartResponseOutput`.

```ts
interface MaelstromResponse {
  type: 'maelstrom_response';
  requestId: MessageId;
  userMessage?: string;
  rationale: string;
  executionPlan: readonly ActionExecution[];
  layout: GridLayout | TilingLayout;
}

interface ActionExecution {
  instanceId: InstanceId;
  action: string;
  params?: Record<string, unknown>;
}
```

`requestId` echoes the originating envelope `id` so callers can correlate without external bookkeeping. `executionPlan` lists Action invocations to apply in order after the Layout. `userMessage` is the natural-language summary the LLM produced for end users; `rationale` is the LLM's internal reasoning, useful for logging and debugging.

`userMessage` is absent when the request set `skipReply: true` and the Planner wrote no reply. The reference Engine never sends an empty string in its place. Clients that render the reply must handle an absent value.

---

## Planner output

A Planner result is what a Planner hands the Engine. It never reaches the client: the Engine heals it into a `MaelstromResponse`. Every result carries a top-level `type` discriminant: `'plan'` for a layout result, `'needs_clarification'` for a question.

The LLM never writes `type`. `GridModelOutputSchema` and `TilingModelOutputSchema` are the structured-output schemas handed to the model, and they have no `type` field. The Planner parses the model output, then stamps `type: 'plan'`:

```ts
const output: GridModelOutput = GridModelOutputSchema.parse(modelJson);
const result: GridResponse = { ...output, type: 'plan' };
```

`GridResponseSchema` and `TilingResponseSchema` parse a plan result for a request without `skipReply`. They are the model output schemas plus the required `type: 'plan'`, so both require `userMessage`. Use them to validate a result, never as an LLM schema.

For a request with `skipReply: true` the Planner may return one of these instead:

- **`GridResponseWithoutReplySchema` / `TilingResponseWithoutReplySchema`**: the same tagged shapes with an optional `userMessage` and optional `verdicts`. The strict schemas stay unchanged.
- **`GridNeedsClarificationSchema` / `TilingNeedsClarificationSchema`**: a question for the user when the Planner cannot finish without one. It may also carry the `layout` and `executionPlan` the Planner could already settle. For "Show Apple and Alphabet stock" it can lay out Apple and ask which Alphabet share class the user means. The `layout` must match the request mode. Without either field it leaves the screen unchanged. `NeedsClarificationSchema` accepts a layout of either mode, for a caller that does not know the request.

```ts
interface NeedsClarification<M extends LayoutMode = LayoutMode> {
  type: 'needs_clarification';
  question: string;              // never blank
  options?: readonly string[];   // suggested answers, each non-blank
  layout?: M extends 'grid' ? GridResponse['layout'] : TilingResponse['layout'];
  executionPlan?: GridResponse['executionPlan']; // same limit as a plan result
  verdicts?: readonly PlannerReasonVerdict[];
}
```

Both replyless shapes may carry `verdicts`, one verdict per `user_intent` reason the Planner can name by its `id`. `PlannerReasonVerdictSchema` parses one verdict:

```ts
type PlannerReasonVerdict =
  | { id: string; status: 'planned' }
  | { id: string; status: 'failed' }
  | {
      id: string;
      status: 'needs_clarification';
      question: string;              // required, never blank
      options?: readonly string[];   // each non-blank
    };
// id is a user_intent reason id, never blank
```

`planned` means the result plans for that reason, `failed` means it cannot, and `needs_clarification` asks its own required `question`. A reason without a verdict shares the result's own outcome, and a result without `verdicts` gives every reason that outcome. The Engine keeps only verdicts whose `id` matches a `user_intent` reason id of the request, the first one per id. Verdicts stay inside the Engine and never ship in a `MaelstromResponse`. The LLM structured-output schemas have no `verdicts` field.

`PlannerOutputFor<R>` turns that rule into a type. For a request type whose `skipReply` is absent or `false` it is the reply-bearing `GridResponse | TilingResponse`, always tagged `'plan'`. For `skipReply: true`, or a flag only known as `boolean`, it is `GridResponseWithoutReply | TilingResponseWithoutReply | NeedsClarification`, so switching on `type` tells a plan from a clarification. A clarification is never valid without `skipReply: true`.

---

## Layouts

### Grid

Explicit `(row, column, width, height)` placement on a discrete grid. The engine emits one `GridPosition` per visible instance.

```ts
interface GridLayout {
  type: 'grid';
  positions: readonly GridPosition[];
}

interface GridPosition {
  instanceId: InstanceId;
  position: { row: number; column: number };
  size: { width: number; height: number };
}
```

### Tiling

A split tree of horizontal / vertical divisions with instance leaves, expressed as a preorder array. A split token is an axis, optionally followed by `:` and comma-separated integer weights — and the weight count declares the token's arity.

```ts
interface TilingLayout {
  type: 'tiling';
  tree: readonly TilingNode[];      // 'H' | 'V' | `ID:${InstanceId}` | null
  instances: readonly TilingInstance[];
}

interface TilingInstance {
  instanceId: InstanceId;
  vesselId: string;
  variant: string;
}
```

A leaf carries the mandatory `ID:` prefix, so no Instance ID can be mistaken for a split token — an Instance called `H:hero` appears as `ID:H:hero`. Build leaves with `tilingLeafToken` and read them with `tilingLeafInstanceId` rather than slicing the prefix by hand:

```ts
import {
  isTilingSplit,
  tilingLeafInstanceId,
  tilingLeafToken,
} from '@maelstrom-co/protocol';

const tree = ['V', tilingLeafToken(calendarId), tilingLeafToken(tasksId)];

for (const node of layout.tree) {
  const instanceId = tilingLeafInstanceId(node);
  if (instanceId !== null) { /* a leaf naming instanceId */ }
  else if (isTilingSplit(node)) { /* 'H', 'V', or a weighted token */ }
  else { /* null — empty subtree */ }
}
```

Classification is not enough to walk the tree, because a split's arity is declared rather than fixed at two. A two-child walker over an n-ary tree fails silently: it consumes two subtrees from a token that declared six, and every token after that is read at the wrong position.

```ts
import {
  isTilingSplit,
  parseTilingSplitToken,
  type TilingNode,
} from '@maelstrom-co/protocol';

/** Consumes the subtree starting at `index`; returns the index just past it. */
function walk(tree: readonly TilingNode[], index: number): number {
  const node = tree[index];
  if (node === undefined) return index;

  if (isTilingSplit(node)) {
    const { weights } = parseTilingSplitToken(node);
    let cursor = index + 1;
    for (let child = 0; child < weights.length; child++) {
      cursor = walk(tree, cursor);
    }
    return cursor;
  }

  // A leaf: an `ID:`-prefixed Instance token, or null for empty space.
  return index + 1;
}
```

#### Split tokens and weights

| Token | Children | Proportions |
| ----- | -------- | ----------- |
| `'V'` | 2 | 50% / 50%, left to right |
| `'H'` | 2 | 50% / 50%, top to bottom |
| `'V:1,1,1'` | 3 | one third each, left to right |
| `'H:2,1'` | 2 | two thirds top, one third bottom |

- **The number of weights is the number of children.** `'V:1,1,1'` consumes the next three subtrees from the preorder array, not two.
- Each child takes `weight / sum(weights)` of the parent region along the axis, so a weight is a share relative to its siblings rather than a fraction of the parent. Bare `'H'` / `'V'` mean exactly `[1, 1]` and stay the preferred spelling for an even two-way split.
- A token declares between 2 and `MAX_SPLIT_CHILDREN` (12) weights, each an integer between 1 and `MAX_SPLIT_WEIGHT` (1000). Empty fields are ignored rather than counted, so `'V:1,1,'` is a two-way split.
- `parseTilingSplitToken(token)` reads a token into `{ axis, weights, repaired, discardedChildCount }`; `formatTilingSplitToken(axis, weights)` writes one back, emitting the bare axis for an even two-way split. A malformed suffix is repaired rather than rejected — `repaired` reports that the weights are a substitute, and a non-zero `discardedChildCount` means the arity itself was cut.
- **An instance id appears at most once in the tree.** An Instance is one entry in the store rendering as one tile, so a repeat describes something that cannot be rendered. Weight the split instead of repeating the leaf; the client gates call `findFirstDuplicateTilingLeaf`, while the engine's heal pass uses `findDuplicateTilingLeaves` to collect every repeat.

---

## Vessels

`VesselDefinition` is the author-facing shape — readable plain TypeScript, no brands. `validateVessel` runs the Zod parse and returns the branded `Vessel` (or a structured failure).

```ts
import { defineVessel, validateVessel } from '@maelstrom-co/protocol';

const calendar = defineVessel({
  id: 'calendar',
  name: 'Calendar',
  description: 'Shows a calendar — month or week view',
  defaultVariant: 'month',
  variants: {
    month: {
      description: 'Full-month view',
      props: {},
      minSize: { width: 4, height: 3 },
      actions: [
        {
          name: 'showWeek',
          description: 'Switch to a week view',
          transitionsTo: 'week',
        },
      ],
    },
    week: {
      props: {},
      minSize: { width: 3, height: 2 },
      actions: [],
    },
  },
});

const result = validateVessel(calendar);
if (result.valid) {
  // result.vessel: Vessel  (branded — VesselId, VariantName, ActionName all in place)
} else {
  // result.issues: ValidationIssue[]
}
```

`defineVessel` is a const-preserving identity helper — it widens nothing, so downstream type-level helpers see the literal vessel shape (useful for typed action runners).

Validation enforces:

- At least one variant exists
- `defaultVariant` is a key in `variants`
- Action names are unique within a variant
- Every `transitionsTo` target resolves to an existing variant

### Capability snapshot

`readCapabilitySnapshot(vessels)` projects validated Vessels into the catalog a model reads to learn what the app can show: each Vessel's purpose, Variants, Actions and parameters, with control characters stripped and long enum lists capped. The projection is pure. It returns `{ snapshot, optionOmissions }`, where `optionOmissions` lists the declared enum values it had to leave out. Send `snapshot` to the model and log `optionOmissions` for developers.

```ts
import { readCapabilitySnapshot, vesselOnlyShows } from '@maelstrom-co/protocol';

const { snapshot, optionOmissions } = readCapabilitySnapshot(vessels);
const showOnly = vessels.filter(vesselOnlyShows).map((vessel) => vessel.id);
```

`vesselOnlyShows(vessel)` is true when the Vessel can only change what is shown: no Variant offers an Action, or every Action declares `effect: 'none'`. An `idempotent` Action, an `any` Action and an Action that omits `effect` all count as able to change data.

---

## Result

A discriminated union for fallible operations. The engine returns `Result<EngineOutput, EngineError>` from `handle()` so it never throws across the contract boundary.

```ts
type Result<T, E> =
  | { ok: true;  value: T }
  | { ok: false; error: E };
```

Helpers:

```ts
import { ok, err, isOk, isErr, unwrap } from '@maelstrom-co/protocol';

const success = ok(42);
const failure = err('boom');

if (isOk(success)) success.value;   // T
if (isErr(failure)) failure.error;  // E

unwrap(success);  // T  — throws on err. Use sparingly at system boundaries.
```

---

## Wire-format schemas

Every input payload has a Zod schema for wire-format validation. Smart constructors enforce invariants for programmatic construction; schemas are the equivalent guarantee for deserialised JSON. Use `safeParse` at any boundary that ingests bytes. Engine outputs are constructed in-process and don't ship with parsers — consumers receive them through the engine `handle()` Result, never off the wire.

```ts
import { EngineMessageSchema } from '@maelstrom-co/protocol';

const parsed = EngineMessageSchema.safeParse(JSON.parse(body));
if (!parsed.success) {
  // parsed.error.issues describes what went wrong
}
```

The schemas brand identifier fields via `.transform(...)`, so the parsed result carries `SessionId`, `MessageId`, `InstanceId`, etc. — no second pass needed.

`JsonValueSchema` validates a `JsonValue`: a string, finite number, boolean, `null`, or an array or plain object of those, at any depth.

---

## Drift guards

Hand-written TypeScript interfaces and Zod schemas live side-by-side. Internal compile-time checks (`_drift-guards.ts`) verify that every `z.infer<typeof Schema>` matches the corresponding hand-written interface — a wire-format change that drifts from the type contract fails to build.

This means you can:

- Trust that `z.infer<typeof ChartRequestSchema>` and `interface ChartRequest` agree
- Refactor either side and have TypeScript catch the divergence
- Author readable types without sacrificing runtime validation

A handful of fields are deliberately carved out of the drift check (the inner `TilingInstance.vesselId` / `variant` fields are typed as plain `string` in the interface but branded by the schema's transforms). Round-trip behaviour for those carve-outs is exercised in the package test suite.

---

## Errors

A protocol-level error catalogue is deferred to a follow-up cut. For now, `Result.error` from the engine surfaces as `EngineError` (defined in `@maelstrom-co/engine`).
