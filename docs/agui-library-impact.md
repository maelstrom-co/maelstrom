# How the experimental AG-UI stack changes Maelstrom

The stack adds an optional AG-UI workspace transport and strengthens application
completion across transports. Existing applications keep the legacy connector
default. Applications that use the new transport gain correlated evidence that
the requested Layout and Actions settled before a dependent request starts.

This explanation compares the stack with `main` at
`9e3647c5e53d56a9bb357ac6f4cc3b991f32ec90`. It is intended for SDK maintainers and
application developers who know the [core architecture](./architecture.md).
The baseline already includes tagged Planner results, Action `effect`,
post-handler transitions, and the native agent/tool loop. It also includes
session, run, turn, and tool diagnostics, run duration, and separate requested
and admitted tool-call counts. The stack preserves these baseline features.

## Choose the goal owner

Use the native Agent Session when Maelstrom should own the conversation.
`/shop` uses this path for typed and voice input. The Agent Session awaits
its own `change_screen` tool result before deciding what to do next.
This differs from using a native connector to carry Chart requests that
the client dispatches. The connector alone does not provide a goal loop.

Use the experimental [AG-UI frontend tool](../packages/agui-protocol/CONTRACT.md#public-frontend-tool)
when an existing agent should own the conversation. The dedicated workspace
uses this path, with a bundled goal runtime by default and an optional
independent host. The host issues one pending `apply_workspace` call.
The app returns its result in a fresh AG-UI run, and the host chooses the
next step. Use one goal owner for each submission.

Both paths use the same division of responsibility: the Engine validates
the plan, the client applies the Layout and Actions, and the app's server
owns authorization and write receipts. See the
[Journal create and append example](../apps/agui-demo/README.md#create-a-journal-entry-then-append-to-it)
for where each goal owner gets its evidence.

## Ownership within the dedicated app

The dedicated app uses TanStack AI to decompose a goal and decide whether another
step is needed. Each `apply_workspace` frontend-tool call requests one Maelstrom
plan. The Engine selects and validates a Layout and Actions. The client applies
them and reports their settlement. Only then can the outer goal loop continue.

AG-UI carries interaction events between these owners. It does not take over
Maelstrom's Chart state, Action execution, or the application's records.
The browser's stores remain authoritative for the dispatch-time UI snapshot.
The application server remains authoritative for records and mutation receipts.

Typed input and GPT-Live enter the dedicated app's same `runGoal` path. Speech
supplies natural-language intent. It does not supply an alternative UI plan.
The [voice architecture](./realtime-voice-architecture.md) still defines provider
ownership, credentials, and runtime turn mode.

## Changes to existing libraries

| Library | Change | Effect on consumers |
| --- | --- | --- |
| `@maelstrom-co/client` | Optional application-settlement callback and bounded acknowledgment | Dependent requests can wait for their own application evidence |
| `@maelstrom-co/client` | Opt-in native agent-event WebSocket adapter | The client FIFO can send complete Chart requests over the native event wire |
| `@maelstrom-co/client` | Action summaries preserve original plan indices | Interleaved Instances keep correct positional acknowledgment evidence |
| `@maelstrom-co/engine` | Whole-batch application status on UI-only connections | Layout refusal and uncertain effects have different continuation rules |
| `@maelstrom-co/engine` | Client-dispatched Chart input and configured native planning history | Automatic updates retain their dispatch-time context and history policy |
| `@maelstrom-co/protocol` | Native wire version 3, `chart_request`, and required application status | Native agent peers must upgrade together |
| `@maelstrom-co/react` | Provider `readyTimeoutMs` | Applications can allow lazy Vessel handlers more time to register |
| `@maelstrom-co/realtime-openai-live-server` | Manual redirect handling | The session exchange works with workerd without following redirects |
| Server and worker packages | AG-UI and shared-view import restrictions | Browser code remains outside server dependency paths |

### Client completion belongs to one application batch

`ApplicationSettlement` and `ApplicationActionOutcome` are public client types.
The optional `EngineConnector.applicationSettled(settlement, signal)` callback
receives the request ID, canonical batch result, ordered Action outcomes, and
the observed Chart. A full `chartRequest` snapshot supports native acknowledgment.

The Orchestrator captures this evidence at the requesting operation's own batch
boundary. A queued server push cannot replace that request's observation.
Unsolicited pushes continue to apply independently and do not trigger request
acknowledgment. Transport completion and global command-queue idleness are not
used as substitutes for application completion.

The callback participates in queued intents, immediate requests, and automatic
update flushes. The next planning request waits for it. The existing
`processIntent()` return still means response delivery; callers that need settled
completion use the queued intent ticket. This distinction prevents a response
from being mistaken for a committed application effect.

`applicationAcknowledgmentTimeoutMs` defaults to 60,000 milliseconds. Its timer
starts after Actions settle. A timeout, rejected acknowledgment, connector
replacement, or disposal retires the acknowledgment signal. Cancellation stops
acknowledgment work; it cannot undo an Action that has already executed.

An uncertain acknowledgment blocks further planning on that connector binding.
Queued intents keep their own expiry limits, and automatic updates remain
buffered. A different connector permits new admission after application-owned
reconciliation. Reconnecting the same connector does not clear uncertainty.

The ActionManager still executes different Instances concurrently and each
Instance's Actions in order. Its result array now uses original Execution Plan
indices, including the transition path. This prevents evidence for one Instance
from being assigned to another when their completion order differs.

Relevant implementation:
[settlement types](../packages/client/src/lib/connection-manager/application-settlement.ts),
[Orchestrator](../packages/client/src/lib/orchestrator/orchestrator.ts), and
[ActionManager](../packages/client/src/lib/command-processor/action-manager.ts).

### Client native events remain an explicit choice

`WebSocketConnectorOptions.protocol` accepts `legacy` or `agent`, with `legacy`
as the default. Agent mode sends complete client-dispatched Chart requests,
correlates `accepted` and `ui_change`, and applies the response through the same
command processor. It sends `ui_applied` only after that batch settles and waits
for the matching terminal event.

Duplicate delivery cannot repeat a write. Incorrect correlation, malformed
events, missing terminals, and transport loss stop the uncertain exchange.
Late events from a replaced socket cannot satisfy a new request.
Legacy subclasses can still implement their own settlement hook; constructing
a legacy connector does not install a field that hides a subclass method.

This adapter requires a UI-only Engine connection. It does not drive the native
agent configuration's utterance/tool loop. That loop still owns its transcript,
tools, budgets, and server run queue, and rejects client-dispatched Chart requests
with `unsupported_input`.

### Engine and protocol uncertainty stops continuation

Native agent wire version 3 introduces `AgentChartRequestInput` and requires
whole-batch `status` on `ui_applied`. The baseline's `started`, `tool_call`, and
`tool_result` events remain part of the union. Decoders reject older versions.

| Application status | Required evidence | UI-only connection behavior |
| --- | --- | --- |
| `applied` | One successful outcome for every Action | Finish successfully and admit later work |
| `failed` | Layout refusal before Actions; no Action outcomes | Fail this run and allow later work |
| `unknown` | Partial or uncertain application; evidence may be incomplete | Stop admission and cancel queued runs |

Acknowledgment timeout also stops the connection. Later success cannot reopen
it. These rules preserve uncertainty: an unknown outcome never proves that no
write occurred, and a new connection never authorizes replay.

The UI-only route accepts complete `chart_request` inputs only while idle.
Busy requests receive `connection_busy` without reserving their IDs. The client
can later dispatch a fresh snapshot for a request that was definitely refused.
Accepted or uncertain requests cannot be retried automatically.

The request preserves resize and mutation reasons, each user intent's goal ID
and referents, and explicit `skipReply`. Admission clones it before callbacks. An earlier acknowledgment's
Chart cannot overwrite this newer dispatch-time snapshot. Without explicit
`skipReply: true`, the UI-only route requires a usable nonblank reply. With that
flag, a valid plan may omit `userMessage`; completion still waits for application
acknowledgment. A needs-clarification outcome is rejected on this route.

These are wire-breaking changes for native agent peers. They do not change the
legacy envelope format. Consumers with custom native hosts must upgrade client
and server together and supply the required application status.

### Engine native planning uses configured history

UI-only connections now load the host's configured history and injections when
planning starts. A validated plan is recorded before `ui_change`, using the same
transform, projection, and retention policy as request/reply. History read
failures stop the run. Record failures are logged without discarding a usable
plan.

Stored turns describe planning input and output. They do not certify that the
browser applied the plan. Layout refusal, uncertainty, timeout, and connection
closure do not retract a planning record. Native connections do not consult the
legacy response-replay cache. Reusing an ID across connections is therefore not
a recovery mechanism.

Closing during a history read prevents later planning. Closing during planning
prevents a subsequent record write. An already-started store write can finish
because the store contract has no cancellation signal. Hosts must still
coordinate separate connections that share a session.

See the [Engine connection reference](../packages/engine/README.md#streaming-connections)
for limits, event timing, and diagnostic ownership.

### React and Live session exchange

The React Provider forwards `readyTimeoutMs` to the Orchestrator. The default
remains 500 milliseconds. The value is captured on mount, accepts finite
nonnegative values, and requires a remount to change. Expiry skips an unavailable
Action handler; it never retries a write. Settlement itself remains independent
of React subscriptions.

The OpenAI Live server exchange uses `redirect: 'manual'` instead of
`redirect: 'error'`. It still rejects unsuccessful responses and does not follow
a redirected request with the provider credential. This accommodates workerd's
supported redirect behavior while retaining the server-held-key boundary.

## The three public experimental libraries

| Package | Owns | Does not own |
| --- | --- | --- |
| `@maelstrom-co/agui` | Browser connector, transport-independent client, run validation, acknowledgment, observable errors | Engine, credentials, persistent records |
| `@maelstrom-co/agui-server` | Sequence and revision admission, Engine dispatch, checkpoint restoration | HTTP hosting, authentication, goal decomposition |
| `@maelstrom-co/agui-protocol` | Shared schemas, correlation, Action-identity digest, non-content checkpoints | Browser or server implementation |

The browser package exports the same API at its root and `/browser`. Separate
manifests enforce dependency direction. The server depends on the Engine and
contract package. The browser depends on the client and contract package.
Neither runtime imports the other.

The packages follow the SDK's fixed version, MIT license, public npm metadata,
ES module exports, declaration builds, and generated API-reference registration.
Release discovery includes them because their manifests are publishable.
Runtime tarballs include built output rather than source tests or application
assets. The protocol package also includes its wire-contract document.

Experimental status remains explicit in descriptions, API documentation, and
reference navigation. Public availability does not make the wire mapping stable.
Both endpoints need matching versions. Release preparation chooses the next
SDK-wide version; this stack does not publish an already-used release version.

The binding retains `demo.agui.run`, `demo:workspace-result`, and
`demo:application-result` for compatibility. They are Maelstrom-specific AG-UI
extensions. A supported run contains `RUN_STARTED`, one custom result, and a
successful `RUN_FINISHED` without pending tools. Arbitrary AG-UI agents,
interruptions, and frontend-tool streams are not interchangeable with that
inner protocol. The [wire contract](../packages/agui-protocol/CONTRACT.md)
defines the exact subset.

## App behavior and shared Vessels

`@maelstrom-co/demo-vessels` is a private application-support package for shared
views, definitions, and data helpers. Calendar, Weather, Map, and Labs reuse
those views. The original demo retains its newer Journal and Tasks editors and
activity receipts. The shared Weather implementation includes the compact
Variant and responsive skeleton from the baseline.

The dedicated app supplies its own exact-ID record Actions and read-only views.
Its policy allows one application-effect Action per plan, plus supported
view-only Actions. This is application policy, not a limit in the public
Maelstrom or AG-UI libraries.

The rebase also changes the app's plan validator to respect pre-action Layout
Variants. A Journal can start in `list`, create a record, and transition to
`entry` after handler success. Issuance checks that every Action can replay from
the response Layout and that a new Action target is visible so its handler can
mount. It does not require the Layout to claim the future final Variant.

The app's durable plan and receipt ledger checks the issued plan, Action index,
active binding, record ID, and version. Each mutation and receipt commit in one
transaction. The outer tool declares `expectedMutation`; continuation requires
matching accepted-command and receipt evidence. Missing evidence remains
uncertain. A known mismatch produces `incomplete`.

Those checks prevent specific false completion reports. They cannot prove that
the goal model decomposed every natural-language requirement correctly.
Recovery preserves committed records and receipts in fresh sessions, without
restoring conversation or Layout and without replaying old writes.

## Compatibility evidence and remaining limits

The stack has contract tests for settlement, acknowledgment deadlines, native
history, correlation, dispatch-time snapshots, and dependency boundaries.
Transport-parity tests exercise legacy, native-agent, and AG-UI application
effects. The dedicated app adds issuance, SQL receipts, authorization, and
recovery checks. Packed-consumer and generated-documentation checks validate
the published package surfaces separately from source-conditioned workspace
tests.

These checks establish specific contracts. They do not establish general
cross-runtime AG-UI compatibility or live-model planning reliability.
The [November 2026 prototype walkthrough](../apps/agui-workspace-poc/WALKTHROUGH.md)
describes its own code and fixtures. The December 2026 results below cover
local integration. They do not establish deployed recovery.

Experimental source integration and full feature graduation have different
evidence requirements. Release publication follows
[the repository release workflow](../CONTRIBUTING.md#releasing), including
first-publication setup for new npm packages. Public metadata alone does not
prove that a package has been published or that deployed acceptance has passed.

## Reproduce the paired fixture

From the repository root, after [installing dependencies](../CONTRIBUTING.md#getting-started),
run the [comparison test](../apps/agui-demo/test/workspace-comparison.test.ts)
with Bun 1.4.3 and Node 24.15.0 available through fnm. Run it on its own
without other test or build jobs.

```sh
WORKSPACE_COMPARISON_SAMPLES=5 fnm exec --using=24.15.0 bun --conditions=@maelstrom-co/source test apps/agui-demo/test/workspace-comparison.test.ts
```

The [native driver](../apps/agui-demo/test/native-workspace-driver.ts) and
[external driver](../apps/agui-demo/test/external-workspace-driver.ts) use
the same six Vessels, 12×8 Chart starting at the Tasks list, and unrelated
Journal entry at workspace revision 8. Both use the same typed inputs and
deterministic UI plans, with retries disabled. The append takes its ID and
record version from the actual create result. Each cell runs one untimed
warm-up and five fresh timed samples. Measured pairs alternate owner order,
starting with the external owner.

This is one local pre-integration sample set on macOS arm64 (Darwin 27.2.0),
with Bun 1.4.3 and Node 24.15.0 selected by fnm. The monotonic clock measures
submission to the originating client's settled result. Setup, DOM rendering,
browser ownership, simulated voice, and recovery are outside the timing.
Each sample has one initial submission. The goal adapters, host, and Planner
are scripted; no goal or Planner model inference runs.

| Scenario | Native median [min, max], ms | External median [min, max], ms | Native adapter calls / external runs¹ | Planner calls / tools issued / results returned per owner | Indexed requests / commits per owner |
| --- | ---: | ---: | --- | --- | --- |
| View | 3.83 [2.70, 4.92] | 8.18 [7.46, 8.97] | 2 / 1+1 | 1 / 1 / 1 | 0 / 0 |
| Create then append | 10.64 [9.28, 11.88] | 15.81 [14.51, 51.91] | 3 / 1+2 | 2 / 2 / 2 | 2 / 2 |
| Commit; acknowledgment not delivered | 4.82 [4.25, 5.40] | 7.21 [6.09, 7.95] | 2 / 1+1 | 1 / 1 / 1 | 1 / 1 |

¹ External runs count the initial run plus continuations. The work counts
did not vary within any cell. All 30 timed samples completed the checks;
the external dependent range includes its 51.91 ms sample.

| Scenario | Native samples in ms, sorted | External samples in ms, sorted |
| --- | --- | --- |
| View | 2.70, 3.55, 3.83, 3.91, 4.92 | 7.46, 7.97, 8.18, 8.73, 8.97 |
| Create then append | 9.28, 9.42, 10.64, 10.86, 11.88 | 14.51, 15.57, 15.81, 20.13, 51.91 |
| Commit; acknowledgment not delivered | 4.25, 4.52, 4.82, 4.85, 5.40 | 6.09, 6.72, 7.21, 7.46, 7.95 |

The fixture counts attempts, deliveries, responses, and completions
separately for each link. Native utterance and application exchanges
are logical exchanges in process. The browser-to-app and indexed-operation
links use HTTP-shaped requests in process. The app connects to the
independent host over loopback HTTP with server-sent events (SSE).
For example, a successful external create and append completes three
browser-to-app goal streams, three app-to-host streams, two planning
exchanges, two application exchanges, and two indexed operations.
The native equivalent completes one logical conversation, two
change/acknowledgment exchanges, and two indexed operations. One-way
acknowledgments are not extra round trips. Nested links do not sum to
sequential conversation turns.

In the paired fault case, both owners see `unknown` without write evidence
after one commit. Neither appends nor replays. The native fixture holds the
acknowledgment before Agent Session delivery and manually fires the scheduled
19,573 ms deadline; the elapsed time does not include that wait. The external
fixture cuts the application acknowledgment before delivery:
one attempt, zero deliveries, zero responses, zero completions. A stop
request reaches the app but is pending at the timed endpoint. The separate
[response-loss test](../apps/agui-demo/test/external-workspace.test.ts)
loses the response after acceptance: one attempt, one delivery, one response,
zero completions at the caller.

## Browser ownership and recovery evidence

The [Shop tests](../apps/demo/e2e/shop-ownership.e2e.ts) and
[dedicated workspace tests](../apps/agui-demo/test/ui.browser.test.ts) use
fresh local and locally served hosted entries. Each first typed or simulated
voice submission produces one native utterance and zero external user goals
on `/shop`, and zero native utterances and one external user goal on the
dedicated workspace. A retired voice adapter receives no stale result.
Shop keeps its own catalog; the six-Vessel parity applies to the paired
fixture.

The [native restart test](../apps/agui-demo/test/native-workspace.test.ts)
reopens file-backed SQLite. The [Worker restart tests](../apps/agui-demo/test/workspace-do.test.ts)
recreate workerd over persistent SQLite and check the cold review in
Chromium. The [browser recovery tests](../apps/agui-demo/test/reset-recovery.browser.test.ts)
exercise the recovery controls. Committed but unconfirmed work stays visible
for review, explicit reconciliation creates a new binding, and stale traffic
cannot settle fresh work. Only a distinct new write advances the revision.

These checks exercise local fixtures and supported protocol boundaries.
They do not measure live audio, model quality, deployed latency, cost,
reliability, or compatibility with every AG-UI host.
