# @maelstrom-co/realtime-elevenlabs

Direct browser WebSocket adapter for ElevenAgents, implementing the provider-neutral `RealtimeProviderAdapter` contract.

The host supplies `getSignedUrl(signal)`. It must mint a new signed URL for each explicit connection attempt using the visitor-owned credential. The adapter only accepts `wss://api.elevenlabs.io/v1/convai/conversation`, never logs signed URLs or provider payloads, and never forwards credentials to another origin. Do not persist the visitor credential or signed URL.

```ts
const adapter = new ElevenLabsAdapter({
  getSignedUrl: async (signal) => {
    // Host-owned direct bootstrap to ElevenLabs. Respect cancellation.
    return signedUrl;
  },
  voiceId: visitorSelectedVoiceId,
});
```

Provision the dedicated authenticated agent only after an explicit user action. This creates durable ElevenLabs tool and agent resources; it does not connect a conversation or request microphone access. The visitor-owned key is sent directly to the fixed ElevenLabs API origin and must remain in memory. Do not use this browser flow for application-owned production credentials; those belong on a server.

```ts
const { agentId, receipt } = await setupElevenLabsAgent({ apiKey, voiceId });
```

`receipt` is optional: it is absent when a matching agent was discovered and safely reused. Keep any returned receipt in memory only. Cleanup is explicit and removes only the agent; attached client tools are retained and may remain billable.

```ts
if (receipt) {
  await cleanupElevenLabsAgent({ apiKey, agentId, receipt });
}
```

The helper translates the readonly canonical client tool definitions from `@maelstrom-co/realtime` into ElevenLabs' schema and creates an authenticated agent with prompt and voice overrides. It first completes owned-agent pagination and verifies creator, versioned configuration markers, exact agent settings, and every referenced client tool before reusing a matching dedicated agent. Discovery is conservative: changed, ambiguous, denied, incomplete, or partially provisioned resources stop setup rather than being adopted or duplicated. A non-secret local marker records an interrupted multi-resource attempt so a later page load cannot blindly create replacement tools. If that blocker is reported, review the account and resolve partial resources before clearing the `maelstrom-realtime-elevenlabs-setup-pending` site-storage marker. After clearing the marker, reload the page before trying Save again. If a setup request returned an unknown outcome, do not automatically retry it; reload only after reconciling the account. Exact-attempt rediscovery remains available without a reload when the matching agent is found. Credentials and resource IDs are not persisted.

Identical in-flight calls are single-flighted, and known successful creations are reused in the current runtime. Setup and cleanup serialize same-origin resource management with the Web Locks API before authoritative discovery or mutation. This coordinates tabs on one origin only; it does not provide account-wide, cross-origin, or cross-device exactly-once behavior. Browsers without Web Locks may reuse a safely verified discovered agent, but refuse provisioning or cleanup that would mutate resources. A discovered agent has no cleanup receipt. A receipt is returned only for an agent created by this runtime; pass it with the same key and ID to `cleanupElevenLabsAgent` after explicit user intent. Cleanup re-reads ownership and compares the full normalized behavioral configuration captured after verified creation, including the vendor-selected model and original tool IDs; after independently verifying the tools, it reads and compares the agent again immediately before deletion. Unexpected model, knowledge-base, workflow, or other configuration changes refuse deletion. The provider API exposes no conditional-delete precondition, so a remote edit in the interval between this final read and the delete may still race with cleanup. It issues only a non-forced agent deletion. It never deletes attached tools, which remain in the ElevenLabs account. Do not retry an uncertain create or delete. A receipt is lost on reload; manage that agent in the ElevenLabs dashboard instead.

The adapter dispatches only tool names passed by `RealtimeSession`, preserves native call IDs, and sends settled tool results. The browser owns microphone capture, negotiated audio conversion, playout and teardown. Management-endpoint CORS and live agent behavior have not been verified.
