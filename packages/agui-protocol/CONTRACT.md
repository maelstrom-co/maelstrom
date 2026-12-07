# AG-UI workspace contract

The experimental AG-UI binding carries workspace planning and application results over a host-owned transport. It is separate from the [public frontend tool](#public-frontend-tool). [Transport and ownership](#transport-and-ownership) describes the public browser, server, and contract packages. Both endpoints of the Maelstrom-specific workspace binding must use matching package versions.

## Transport and ownership

`@maelstrom-co/agui` owns the browser adapter, `@maelstrom-co/agui-server` owns the server session, and `@maelstrom-co/agui-protocol` owns shared wire schemas. Applications supply authentication, host dispatch, Engine configuration, and socket checkpoint storage.

The Engine remains the planning entry point. Its configured Planner, validation, retry policy, and history remain in use. The client Orchestrator admits intents through one FIFO and builds the authoritative request snapshot at dispatch. Resize and mutation updates retain their existing coalescing behavior. Native history reads and acknowledged message insertion retain their existing control frames on the same WebSocket.

## Workspace input mapping

Each workspace frame has `type: 'demo.agui.run'` and an `input` validated as AG-UI `RunAgentInput`. The `demo.*` names remain compatibility identifiers for this binding. AG-UI does not define these names or these `forwardedProps` operations.

`threadId` identifies the application session. Each operation has a fresh `runId` and an increasing `sequence`. `messages`, `tools`, and `context` are empty; `state` is null. `forwardedProps` accepts either:

- `kind: 'plan'`: the current acknowledged `revision` and a validated Maelstrom Chart request. The request ID accepts 1 to 256 characters on this binding.
- `kind: 'applied'`: correlation, application status, exact Action outcomes, and the authoritative structural Chart snapshot.

Typed and voice utterances received during active work wait in the client FIFO. Automatic updates wait and coalesce locally. They become later planning runs. Application feedback starts a separate run after command settlement. This mapping preserves the current demo's admission policy; it does not introduce a general interruption classifier or standard mid-run AG-UI input channel.

[AG-UI frontend tool results](https://docs.ag-ui.com/spec/1.0/events/tool-calls#frontend-tools) normally return in the next run's tool messages. The workspace operations above are separate from frontend tool results. Vessel Actions and layout commands are not loop tools.

## Output and application acknowledgment

A successful run emits `RUN_STARTED`, one `CUSTOM` result, then `RUN_FINISHED`. WebSocket hosts send separate messages; the dedicated app returns an ordered event array over HTTP.

`RUN_FINISHED` may omit `outcome` or report `success` with no pending tool calls. Interruptions, cancellation, and pending tool calls stop this binding before it accepts the result.

- `demo:workspace-result` carries the validated Engine response and its session, run, request, call, and revision correlation.
- `demo:application-result` confirms acceptance of the correlated application result and advances the workspace revision.

Action identities in application evidence use the same nonempty string domain as response Actions. The 256-character correlation-ID limit does not apply to Action names or Instance IDs. Encoded workspace frames retain their size limit.

The connector validates the complete run before returning a workspace response. The Orchestrator applies layout before Actions. Its canonical batch settlement supplies Action outcomes and the structural snapshot through `EngineConnector.applicationSettled`. The client awaits this callback before admitting later planning. A failed or incomplete application stops this protocol session. Partial execution is reported as `unknown`. React subscribes to protocol errors for display; acknowledgment requires no component attachment.

`RUN_ERROR` carries a safe message and `WORKSPACE_STOPPED`. Its `rawEvent` contains the binding's thread/run correlation. A terminal event alone never establishes application success. Hosts must keep native Chart-request frames from bypassing workspace admission on the same connection.

## Checkpoints and uncertain outcomes

The checkpoint retains only protocol evidence: thread ID, sequence, revision, stopped state, pending correlation, and an Action-identity digest. It stores no key, prompt, Action parameters, application content, or Chart snapshot. The digest checks the complete set of acknowledged Action identities, including duplicates.

The host supplies a synchronous checkpoint callback and restores that evidence when reconstructing a session. Authentication restoration is host-owned. The adapter marks an in-flight planning checkpoint as stopped before invoking the Engine, so a reset cannot make an unfinished request replayable.

Socket loss during planning or acknowledgment stops continuation. The connector never resends the write. It exposes a typed local error through `snapshot()` and `observe()`. Application UI owns recovery instructions. A new session does not reconcile an uncertain write.

The checkpoint is admission evidence, not durable recovery. Engine conversation history follows the host's configuration. This integration does not add durable goals, cross-reload recovery, Atomic Steps, or general-purpose result-dependent loops.

## Verification boundaries

Package tests cover correlation, sequence, duplicate acknowledgments, incomplete evidence, checkpoint restoration, and headless application settlement. The dedicated AG-UI app composes the exported client and server with durable records and voice. The earlier demo socket attachment covered the WebSocket lifecycle.

## Local failure reasons

`WorkspaceError` carries a `code` and a sanitized `message`. `snapshot()` returns the first terminal error and retains that same object after later failures. Remote error text is not forwarded to application UI.

Pending work settles before error observers run. Observer exceptions are isolated so display failures cannot block protocol cleanup or other observers.

- `connection_lost`: the connection changed or closed with unfinished work.
- `invalid_run`: output violated event order, completeness, or correlation.
- `run_failed`: the host terminated the run.
- `run_timeout`: the run exceeded its time bound.
- `send_failed`: the transport rejected a send.
- `request_too_large`: the encoded input exceeded the frame limit.
- `planning_failed`: planning failed without an earlier terminal protocol error.
- `application_failed`: the client reported a definite application refusal.
- `application_unknown`: application or its acknowledgment has an uncertain outcome.

Applications can use these codes for presentation. None grants permission to replay an uncertain write.

## Public frontend tool

`applyWorkspaceDescriptor(mutationSchema?, description?)` returns a standard
AG-UI 1.0 `Tool` named `apply_workspace`. Its parameters are
`{ intent, expectedMutation }`. Omit the schema for a view-only integration;
the descriptor then requires `expectedMutation: null`. Supply your own bounded
JSON Schema for mutations, including `null` for view-only calls. Validate that
same application contract before issuing any operation.
Include the descriptor in the run's `tools` list.
Local JSON Pointer references remain relative to the supplied mutation schema
after composition. A schema with its own `$id` retains that resource boundary.
Recursive Draft 2019-09 mutation schemas must declare their own `$id`.

`FrontendInputSchema` bounds intent to 8,000 characters. `parseFrontendCall`
bounds the original arguments to 96,000 UTF-8 bytes and checks the issuing
scope. An ordinary `role: "tool"` message carries a serialized `FrontendResult`:

| Result | Meaning |
| --- | --- |
| `applied`, `effect: "view"` | The matching request settled with an observed visible screen. |
| `applied`, `effect: "write"` | The application also supplies bounded `evidence` from its authority. |
| `failed` | The application knows the operation was refused or never submitted. |
| `unknown` | Application could not be confirmed. An effect may have committed. |

Every result carries the issuing `threadId`, `runId`, and `toolCallId`. Applied
results carry the exact `requestId`; failed or unknown results may omit it.
`screen` carries up to 256 visible Instance/Vessel/variant tuples. `evidence`
is an application-owned JSON object of at most 2,000 encoded bytes. Schema
validation does not authenticate a write. A remote host must authenticate the
trusted application server and match the result to its outstanding call and
expected command. It cannot trust a receipt sent directly by a browser.

`readFrontendRun` accepts finite SSE with explicit AG-UI 1.0 message and tool
boundaries. It requires one matching start and successful finish, resolves
server-owned tools from `TOOL_CALL_RESULT`, and accepts at most one unanswered
top-level call. The 96,000-byte argument limit applies to the assembled
arguments even when the stream splits them across deltas.
A nonempty `pendingToolCallIds` must match the stream; absent or
empty lists are derived from the stream. Unsupported interrupts, subagent
tools, truncation and events after the terminal cannot start work. Limits are
2 MB of SSE, 4,096 events and 400,000 bytes of history. The independent host
needs no `demo:*` event, `demo.agui.run` frame, TanStack interrupt, messages
snapshot, or custom terminal result. The bundled TanStack host can opt into
its snapshot format.

For a same-host legacy exchange, `normalizeLegacyDeclaration` can apply the
host's application schema to the original submitted declaration before
comparing it to a canonical applied result. Without that option the
declaration must match exactly. The normalization does not accept changes to
the issuing scope or request ID, and never replaces a failed or unknown result.

An optional standard snapshot must agree with the stream and submitted
history. It can supply an assistant message ID for a streamed call whose
parent ID was omitted.

For a pending call, keep the original assistant call in the returned
history and append its serialized tool result with the matching `toolCallId`.
Post a fresh run on the same thread. Set `parentRunId` to the issuing run ID.
The host owns continuation and can answer or choose a new tool call. See
“Execute a standard frontend tool” in the `@maelstrom-co/agui` README for the
browser handler example.
