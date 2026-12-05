# @maelstrom-co/agui-server

Public experimental server package for the Maelstrom AG-UI workspace binding. Its root exports `AguiWorkspaceSession` and `rejectWorkspaceRun`. Use matching versions of the browser, server, and protocol packages; the experimental contract may change between releases.

API reference: <https://docs.maelstrom-ai.co/dev/reference/agui-server/readme/>.

The session enters planning through the existing Engine and requires correlated application evidence before admitting another plan. The host supplies authentication, event delivery, and synchronous checkpoint storage. This package depends on the Engine and shared AG-UI contract, with no browser package dependency.

Validate ingress with `readWorkspaceRun` or `WorkspaceRunSchema` from `@maelstrom-co/agui-protocol` before calling `run`. Authorize the session before creating it. The sender receives event objects for host-owned serialization. Checkpoint writes are synchronous and can throw; hosts must treat a failed write as a stopped connection.

The runtime needs Web Crypto and `TextEncoder`. It contains no HTTP server, persistence backend, authentication policy, or goal loop. The [dedicated app](../../apps/agui-demo/README.md) supplies those pieces. See the [wire contract](../agui-protocol/CONTRACT.md) for admission and recovery semantics.

## Connect an independent goal host

Use `readFrontendRun` and `applyWorkspaceDescriptor` from
`@maelstrom-co/agui-protocol` on a trusted application server. POST the
standard `RunAgentInput` to a fixed HTTPS endpoint with a server-owned
credential. Reject redirects and set the authorization, content-type, and
accept headers yourself. The goal host needs only the
[frontend-tool contract](../agui-protocol/CONTRACT.md#public-frontend-tool);
it does not need `AguiWorkspaceSession`. The
[dedicated app](../../apps/agui-demo/README.md#use-a-configured-ag-ui-goal-host)
implements the relay on its existing goal endpoint.

Bind the completed call to the authenticated application binding before
issuing a plan. Compare the proposed command with the planned operation.
Before resuming the host, reconstruct the tool message from trusted history
and, for a confirmed write, the persisted receipt. Preserve the original
assistant call and send the tool message on a fresh run with `parentRunId`
set to the issuing run. The receiving host authenticates the relay and
checks the outstanding thread, run, call, and arguments before using the
result. The package does not authenticate browser-supplied evidence.
