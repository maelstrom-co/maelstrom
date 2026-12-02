# @maelstrom-co/agui

Public experimental AG-UI workspace adapter for Maelstrom. The three AG-UI packages use the SDK's fixed release version and public npm release pipeline. Experimental APIs and the workspace wire mapping may change between releases; use matching versions of both endpoints.

The [dedicated AG-UI app](../../apps/agui-demo/README.md) composes these libraries with its own goal runner and durable records. Headless clients can use the libraries without importing that app.

## Entrypoints

| Import | Responsibility |
| --- | --- |
| `@maelstrom-co/agui/browser` | `createFrontendToolHandler` and `readFrontendRun` for standard frontend calls; `AguiWorkspaceClient` and `AguiWebSocketConnector` for the experimental workspace wire. |
| `@maelstrom-co/agui-server` | `AguiWorkspaceSession`, Engine dispatch, sequence/revision admission, and checkpoint restoration. |
| `@maelstrom-co/agui-protocol` | Experimental input, result, correlation, and checkpoint schemas. |

`@maelstrom-co/agui` also exports the browser connector from its root. Its runtime dependencies exclude the Engine and server package. The server package has no client dependency. Both depend on the contract package, which imports only the protocol, AG-UI schemas, and Zod. Separate manifests preserve the repository's browser/server dependency boundary; separate subpaths within one mixed manifest do not.

## Application settlement

The Orchestrator owns response application. After its layout-and-Actions batch settles, it calls the optional `EngineConnector.applicationSettled` method. This callback receives the request ID, canonical batch result, observed Action outcomes, and structural Chart snapshot.

The client awaits the callback before releasing admission for later planning. `OrchestratorOptions.applicationAcknowledgmentTimeoutMs` bounds this wait, starting after Actions settle. It defaults to 60,000 ms and accepts finite positive numbers up to 2,147,483,647 ms. The AG-UI adapter also bounds each protocol run at 60 seconds.

The callback receives an optional `AbortSignal` as its second argument. Timeout, connector replacement, disposal, or acknowledgment failure aborts this signal. The adapter clears its pending run, timer, and listener. Cancellation does not undo or replay executed Actions.

Rejected or expired acknowledgment makes queued completion `unknown` and blocks planning on that binding. Pending intents retain their queue deadlines; automatic updates remain buffered. Immediate intents reject, and subsequent explicit flushes return `null`. Install a different connector to resume planning. Reconnecting the same connector cannot clear uncertainty, and a new session does not reconcile prior writes. Legacy `processIntent()` still resolves on response delivery, before application acknowledgment.

The adapter translates this evidence into its application run. A successful acknowledgment advances the revision. Failed or unknown application stops the session. Partial execution remains `unknown`, rather than being reported as a definite failure before any write occurred.

React components only subscribe to protocol errors for display. Application acknowledgment requires no React observer or manual Orchestrator attachment.

## Host responsibilities

Applications supply transport, authentication, and their Engine configuration. The server session accepts a lazy Engine supplier, an event sender, and a synchronous checkpoint callback. The dedicated app uses a same-origin HTTP exchange with a durable app-owned plan and receipt ledger. Its [runtime boundaries](../../apps/agui-demo/README.md#runtime-boundaries) separate standard frontend-tool continuation from the inner workspace operations.

The adapter retains the experimental `demo.agui.run` and `demo:*` wire names for endpoint compatibility. They are Maelstrom-specific extensions, outside standard AG-UI mid-run input semantics. The [workspace contract](../agui-protocol/CONTRACT.md) defines the mapping, typed local failure reasons, and recovery limits. These names also preserve compatibility with the earlier demo socket attachment.

Runtime requirements are WebSocket for `AguiWebSocketConnector`, Web Crypto, `TextEncoder`, and `AbortController`. `AguiWorkspaceClient` accepts a host-owned transport. The tested binding uses AG-UI `1.0.0`; arbitrary AG-UI agents and event streams are not interchangeable with this workspace protocol.

## Execute a standard frontend tool

Register `applyWorkspaceDescriptor()` through `RunAgentInput.tools`. Keep one
handler per live binding and thread so the same call ID cannot execute twice.
Each handler admits 200 distinct calls, including calls whose
execution fails. Read `remainingCapacity` before accepting another call.
An idle, exhausted handler rejects a new call with `FrontendToolCapacityError`.
Duplicate or concurrent submissions remain unavailable.

The view-only example takes two application-owned operations. `submit` sends
the run to the goal host. `settle` returns the view request's own terminal
result. Bind both to the new thread and use the signal to release its resources.

```ts title="workspace-view-host.ts"
import type { Message, RunAgentInput } from '@ag-ui/core';
import {
  createFrontendToolHandler,
  type FrontendExecutionResult,
  readFrontendRun,
} from '@maelstrom-co/agui/browser';
import {
  applyWorkspaceDescriptor,
  FrontendResultSchema,
} from '@maelstrom-co/agui-protocol';

export function createWorkspaceViewHost(
  open: (threadId: string, signal: AbortSignal) => {
    submit: (input: RunAgentInput, signal: AbortSignal) => Promise<Response>;
    settle: (intent: string, signal: AbortSignal) => Promise<FrontendExecutionResult>;
  },
) {
  const tools = [applyWorkspaceDescriptor()];
  function startBinding() {
    const threadId = crypto.randomUUID();
    const lifetime = new AbortController();
    const { submit, settle } = open(threadId, lifetime.signal);
    const handle = createFrontendToolHandler(threadId, lifetime.signal, async (call, signal) => {
      if (call.input.expectedMutation !== null) {
        return { status: 'failed', reason: 'refused' };
      }
      return settle(call.input.intent, signal);
    });
    return { threadId, lifetime, submit, handle, messages: [] as Message[] };
  }

  let binding = startBinding();
  let active = false;
  return {
    async run(intent: string) {
      if (active) throw new Error('Wait for the active run to settle.');
      const { threadId, lifetime, submit, handle } = binding;
      const { signal } = lifetime;
      signal.throwIfAborted();
      if (handle.remainingCapacity === 0)
        return { status: 'capacity_exhausted' as const };

      active = true;
      try {
        let input: RunAgentInput = {
          threadId,
          runId: crypto.randomUUID(),
          messages: [...binding.messages, { id: crypto.randomUUID(), role: 'user', content: intent }],
          tools,
          context: [],
          state: null,
        };
        let unsettled: 'failed' | 'unknown' | undefined;
        for (;;) {
          const run = await readFrontendRun(await submit(input, signal), input, signal);
          if (unsettled) {
            lifetime.abort();
            return { status: unsettled };
          }
          if (!run.pending) {
            binding.messages = run.messages;
            return { status: 'completed' as const, reply: run.text };
          }
          if (handle.remainingCapacity === 0)
            return { status: 'capacity_exhausted' as const };

          const message = await handle(run.pending);
          const outcome = FrontendResultSchema.parse(JSON.parse(String(message.content)));
          if (outcome.status !== 'applied') unsettled = outcome.status;
          input = {
            ...input,
            runId: crypto.randomUUID(),
            parentRunId: input.runId,
            messages: [...run.messages, message],
          };
        }
      } catch (error) {
        lifetime.abort();
        throw error;
      } finally {
        active = false;
      }
    },
    rotate() {
      if (active) throw new Error('Wait for the active run to settle.');
      binding.lifetime.abort();
      binding = startBinding();
    },
    close() {
      binding.lifetime.abort();
    },
  };
}
```

Call `run()` with a user goal. If the host leaves a call unanswered, `run.messages`
preserves the original assistant call. The handler returns a tool message with
the matching `toolCallId` and the serialized result in `content`. The browser
sends this history on the same thread using a fresh `runId` and the issuing
run's ID as `parentRunId`. The host decides the next tool call.

On `capacity_exhausted`, the browser has no application result to send for the
unadmitted call. Once `run()` settles, call `rotate()` to open a new thread and
binding with a fresh handler. Call `close()` on disconnect. If an operation
is uncertain, reconcile it with the application before starting new work;
rotating does not resolve its outcome.

The descriptor advertises the mutation contract to the host. The handler
checks the call before making a view request and reports a known refusal
if the host requests a mutation.

See the [frontend contract](../agui-protocol/CONTRACT.md) for limits and trust
requirements. The existing workspace transport exports remain available.
