# AG-UI demo compatibility

This app connects TanStack AI goals to the Calendar, Weather, Journal, Tasks,
Map, and Labs [Vessels](../../docs/architecture.md). Typed input and GPT-Live
share one app-owned goal runner. The app owns authorization, records, receipts,
and recovery.

The integration remains experimental. Its three AG-UI packages are public SDK
packages with an experimental API contract. The Cloudflare resources and deployment workflows are
configured; deployed live-provider and recovery verification remain release gates.

## Supported configuration

| Component | Version or identity | Role |
| --- | --- | --- |
| `@tanstack/ai` | `1.0.0` | Goal planning, authorized read tools, and frontend-tool continuation |
| `@tanstack/ai-openai` | `1.0.0` | OpenAI text adapter |
| `@ag-ui/core` | `1.0.0` | Outer goal events and schemas |
| `@maelstrom-co/agui`, `agui-server`, `agui-protocol` | `0.2.1`, experimental, built from this checkout | Inner workspace plan and acknowledgment exchange |
| Maelstrom client, Engine, protocol, and React packages | `0.2.1`, built from this checkout | UI planning, application, and settlement |
| Goal and Engine model | `gpt-5.4-mini` | Separate goal and UI planning calls |
| Voice model | `gpt-live-1`, managed backend `gpt-6-luna` | Speech and delegation to the shared goal runner |
| Local durable runtime | Miniflare `5.20261012.0-beta` | The Worker and SQLite Durable Objects |
| Cloudflare compatibility | `2026-07-22`, `nodejs_compat` | Hosted runtime configuration |

The SDK artifacts include local changes beyond the published `0.2.1`
release. Installing that release alone does not reproduce this checkout.
The independent-host fixture exercises the AG-UI 1.0 subset in the
[frontend contract](../../packages/agui-protocol/CONTRACT.md).

## Runtime boundaries

The outer `/api/goal` stream uses standard AG-UI frontend-tool continuation.
The default upstream is the bundled TanStack AI runtime.
`read_workspace` returns authorized records, exact IDs and versions, fixed Map
reference data, and the last accepted UI observation.

`apply_workspace` requests one UI application. The browser waits for its
Orchestrator ticket and canonical settlement before returning the tool result.
The server verifies the issued call and enriches its result with authoritative
workspace evidence before allowing continuation. Browser-supplied history must
match the server-owned history.

The inner `/api/workspace/exchange` transport uses `AguiWorkspaceClient` and
`AguiWorkspaceSession`. Its custom `demo.agui.run` plan and acknowledgment runs
follow the [workspace wire contract](../../packages/agui-protocol/CONTRACT.md).
They are Maelstrom-specific operations with their own session identities.
The dedicated app uses both interfaces. An independent goal host only needs
the outer frontend-tool contract.

Each plan allows one application-effect Action plus supported view-only Actions.
Dependent writes require successive continuations. Automatic Chart resize
requests cannot perform application effects or complete a pending frontend tool.
Layout application precedes Action execution. Retained hidden Instances keep
their Action handlers until removal or replacement.
The response Layout declares pre-action Variants. Successful Actions apply
their transitions afterward, and continuation observes the settled Variants.

## Completion evidence

| Result | Meaning | Continuation |
| --- | --- | --- |
| Application `applied` | The matching Layout and Actions settled and their evidence was accepted | The goal runtime may inspect the result and plan another step |
| Goal `completed` | Every declared mutation passed verification, and the goal model reports the work complete or answers an authorized read | A new goal may start |
| Goal `incomplete`, binding still active | Some requested work remains unavailable or needs clarification | Answer the clarification or start a new goal on the current binding |
| Goal `incomplete` after external command refusal | The app knows the refused operation did not go through; earlier confirmed writes remain saved | The host can explain the refusal, but the binding stops. Reconcile and continue on a fresh binding |
| Workspace error | Transport or application uncertainty prevents confirmation | The binding stops and requires explicit reconciliation |

A client-observed Chart can confirm a view's structure and variants. It
cannot attest to loaded weather values, Map tiles, or a durable write. This
app proves writes with server-owned records and receipts. A factual read-only
goal needs no UI application.

## Create a Journal entry, then append to it

Both paths can create the entry `旅` on `2026-11-09`, then append `旅`.
The two paths differ in who chooses the next tool call and where that owner
gets proof of the write.

### Native Agent Session

The [native fixture](./test/native-workspace-driver.ts) configures
`createEngine` with an `AgentConfig` whose `screenChangeAuthority` comes from
the [app's authority factory](./src/server/native-workspace-authority.ts).
The connection uses an authenticated workspace principal. The optional
factory checks the live binding and session; the SDK does not implement
Journal or its authorization policy.

The original `change_screen` goal declares
`referents.expectedMutation: { kind: 'journal.create', title: '旅', date: '2026-11-09' }`.
The app accepts a Journal create or append declaration, or `null` for a view.
Before the client can execute the write, the authority matches the declaration
to the planned command and issues permission for that request and Action.
After application settles, the authority checks the matching committed
receipt. The awaited tool result supplies `applicationEvidence.recordId`
and `applicationEvidence.version` from the committed record. The next
`change_screen` goal declares `journal.append` with
`target: { id: recordId, version }` and `text: '旅'` inside
`referents.expectedMutation`. The record version comes from the first write,
even if the workspace revision has a different value.

### External AG-UI goal host

The [external fixture](./test/external-workspace-driver.ts) connects the app's
authenticated relay to a fixed [independent host](./test/independent-host.ts).
The host issues the same create command in `apply_workspace` arguments:
`{ intent: 'Create Journal 旅', expectedMutation: { kind: 'journal.create', title: '旅', date: '2026-11-09' } }`.
The app checks the issuing thread, run and call, the active binding, the
exact request and Action index, and the stored receipt before confirming
the write. The relay includes the original assistant call with the matching
serialized `role: 'tool'` message in a fresh run on the same thread.
`parentRunId` identifies the issuing run. For the applied write, the tool
message's parsed `content` contains `status: 'applied'`, `effect: 'write'`,
`requestId`, `screen`, issuing IDs, and bounded
`evidence: { recordId, version }`. The host authenticates the relay and
matches the result to the outstanding call before using that evidence in
the next `expectedMutation.target: { id: recordId, version }`.

### Refusal and uncertainty

A known refusal means the app can establish that the operation did not go
through. An unknown outcome can follow a commit. Losing an acknowledgment
before delivery and losing the response after acceptance can both leave
the caller uncertain. Neither outcome supplies confirmed write evidence to
the caller. On uncertainty, stop dependent writes and do not replay the
original write. Inspect the saved records and receipts, then explicitly
rebind. The new binding rejects retired traffic, including stale
acknowledgments and continuations.

## Use a configured AG-UI goal host

On the server, set `AGUI_GOAL_HOST_URL` to the independent host's fixed HTTPS
endpoint and set `AGUI_GOAL_HOST_TOKEN` in the server environment. The
standalone local host reads these variables. An embedding server can use
`new LocalWorkspaceHost(origin, { goalHost: fixedGoalHost(endpoint, token) })`
from `src/server/http-host.ts` and `src/server/external-goal-host.ts`. Without
that configuration, local and hosted startup use the bundled runtime.
Standalone local mode keeps its ledger in memory. For writes that must
survive an app restart, supply a durable repository such as
`SqlWorkspaceRepository` to `LocalWorkspaceHost`.

Configure the receiving host to accept the app relay's `Authorization: Bearer`
credential. The relay sends a standard `RunAgentInput` by POST, with
`Content-Type: application/json` and `Accept: text/event-stream`. Emit standard
tool and text events. Read the returned standard tool message in a new run
and verify the original call, parent run, thread, and declared command before
using its result. A write result provides the committed `recordId` and
record `version`, or `deleted: true`. A failed or unknown result contains no
receipt. Explain uncertainty and do not issue a replacement write.

The app server rebuilds the upstream history and results from its private
ledger. The browser claim does not authenticate a receipt. The remote host
does not receive browser cookies, the visitor provider key, or a workspace
record dump. The UI Planner still uses its separately supplied credential.

Each `apply_workspace` call declares `expectedMutation`: one exact record command,
or `null` when no records should change. Before continuation, the server compares
that declaration with the accepted plan's command and committed receipt. The
receipt must belong to the current binding and the pending tool's exact request.
An empty plan cannot satisfy a declared write. A mismatch ends the goal as
`incomplete` before another model call. The result preserves the Engine message
and actual command evidence. Missing receipt evidence stops the binding through
the `WORKSPACE_STOPPED` error path; it does not produce a third goal status.

The goal model still interprets the request and checks requested views. Command
verification does not independently prove that it included every requested step.

The server commits each record mutation and its receipt in one SQLite
transaction. It checks the exact issued plan, ordered Action index, binding,
and target version. An exact duplicate operation returns its saved receipt.
An unconfirmed operation cannot execute after recovery. This guarantee applies
to this app's data store; consumers must define equivalent guarantees for their
own application effects.

## Workspace recovery

A routing cookie selects one Durable Object. A separate authorization cookie
controls access. Same-origin checks and the active browser binding also apply.
Workspace access requires the same browser's cookies; there are no accounts or
cross-device recovery.

Reload, runtime restart, or an uncertain result requires inspection of saved
records and operation receipts. **Reconcile and continue** creates fresh
protocol sessions. It preserves committed records and receipts without replaying
old writes. It does not restore the prior conversation or visible Layout.
The new binding rejects requests from the retired binding, including another tab.
An open tab can reset only its active binding. After inspection or a failed
cold load, the server grants a five-minute reset proof for that generation.
Opening a new binding invalidates the proof. Recovery checks access metadata
without reading damaged records or receipts.

Journal entries, Tasks and subtasks, dated Calendar events, issued plans,
receipts, and accepted application evidence persist for seven days after last
use. **Reset workspace** deletes the records, receipts, authorization, and
binding history. Provider keys stay in memory and require re-entry after reload.

Each UI planning call sends all authorized workspace records to OpenAI,
including Journal text, Tasks, and Calendar events. Local storage retention
does not describe the provider's handling of those records.

## Vessel data

| Vessel | Data owner | Limit |
| --- | --- | --- |
| Journal | Authorized workspace | Entries start empty; dependent updates use observed IDs and versions |
| Tasks | Authorized workspace | Tasks and subtasks start empty; ambiguous title matches are rejected |
| Calendar | Authorized workspace | Events need an absolute date, local time, and IANA timezone |
| Weather | App-owned loading | External data may be unavailable; an applied view does not prove loaded values |
| Map | Fixed demo places and app-owned route loading | Four reference locations; route and tile availability are separate from settlement |
| Labs | Demo labels | No medical measurements |

## Local and hosted targets

Repository setup follows [Contributing](../../CONTRIBUTING.md#getting-started).
These commands run from the repository root after dependency installation.

| Command | Target | Observable result |
| --- | --- | --- |
| `bunx nx run @maelstrom-co/agui-demo:build-hosted --skip-nx-cache` | Browser build | `apps/agui-demo/dist/client` |
| `bun run --cwd apps/agui-demo dev:durable` | Persistent local Worker, after the browser build | `http://127.0.0.1:4311`, with `Durable · 7 days` after opening |
| `bun run --cwd apps/agui-demo preview` | Bun host, after the browser build | In-memory records; process exit loses them |

Both local hosts accept `AGUI_PORT`. The durable runner also accepts
`AGUI_STORAGE`. Its default storage
directory is `apps/agui-demo/.wrangler/state/agui`. Changing the origin or
deleting that directory prevents access to the prior local workspace.

Production uses Worker `maelstrom-agui`, stack `MaelstromAgui`, and configured
domain `agui.maelstrom-ai.co`. Preview stack `MaelstromAguiPreview` creates
`maelstrom-agui-alchemy-pr-<number>` in the preview account.
The [preview lifecycle](../../CONTRIBUTING.md#preview-the-applications) publishes its validated
URL and removes the stack during teardown.

The original home demo uses its native path. Its historical AG-UI integrations
remain documented in the [archived integration guide](../demo/AGUI.md).
