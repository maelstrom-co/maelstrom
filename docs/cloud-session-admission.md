# Cloud admission from React

`CloudConnector` and `prepareSessionToken` are plain exports from
`@maelstrom-co/client`. Use the existing `createMaelstrom` export from
`@maelstrom-co/react`; there is no separate Cloud provider or session owner API.

Create one prepared promise from an **explicit application action**, above the
Provider's lifetime. Retain that promise/result in memory. Neither constructing a
connector nor rendering, mounting, restoring, or retrying a Provider authorizes a
create, reopen, or renewal operation.

```tsx
import { CloudConnector, prepareSessionToken } from '@maelstrom-co/client';
import type { GetSessionToken } from '@maelstrom-co/client';
import { createMaelstrom } from '@maelstrom-co/react';
import { useRef, useState } from 'react';

const m = createMaelstrom({ vessels: [] });

function Application({
  sessionId,
  runtimeUrl,
  getSessionToken,
}: {
  sessionId: string;
  runtimeUrl: string;
  getSessionToken: GetSessionToken;
}) {
  const prepared = useRef<ReturnType<typeof prepareSessionToken> | null>(null);
  const [connection, setConnection] = useState<{
    sessionId: string;
    connector: CloudConnector;
  } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [visible, setVisible] = useState(true);

  async function createExplicitly() {
    if (prepared.current) return;
    // Capture the customer's exact ID for this intent, without normalization.
    const requestedId = sessionId;
    try {
      const intent = prepareSessionToken(
        { operation: 'create', sessionId: requestedId },
        getSessionToken,
      );
      prepared.current = intent;
      const authority = await intent;
      setConnection({
        sessionId: requestedId,
        connector: new CloudConnector({
          url: runtimeUrl,
          sessionId: requestedId,
          sessionToken: authority,
        }),
      });
    } catch {
      // Unknown outcomes may have had a server-side effect. Do not replay.
      setFailure('Explicit session creation did not produce usable authority.');
    }
  }

  return (
    <>
      <button onClick={createExplicitly}>Create session explicitly</button>
      <button onClick={() => setVisible((value) => !value)}>Toggle view</button>
      {failure && <p>{failure}</p>}
      {visible && connection && (
        <m.Provider
          connector={connection.connector}
          sessionId={connection.sessionId}
          onError={() => setFailure('Session admission unavailable.')}
        >
          <p>Application content</p>
        </m.Provider>
      )}
    </>
  );
}
```

The backend callback keeps the application-owned project key server-side and
returns only `{ sessionId, token, expiresAt }`. The returned ID must exactly match
the request. Pass that same caller ID to the Provider. Cloud admission refuses an
omitted/blank original Provider ID; generic connectors retain their historical
optional-ID behavior. A later `sessionId` prop cannot change the Provider's
original identity: use a keyed remount for a different session.

Keep `Application` above any keyed/Activity subtree that remounts the Provider.
The toggle demonstrates a genuine Provider unmount/remount without reauthorizing
creation. StrictMode effect reactivation and transport retry reuse retained
authority too. Disposal or a browser close event is **not** server-side slot
release evidence: rapid remount may truthfully fail with `session_occupied`.
Do not evict the incumbent or acquire new authority to conceal that outcome.

No `pageshow` handler is needed to acquire authority. Existing expiry and denial
gates still apply immediately after restoration, even before a delayed timer
runs. Paused authorization does not mean a vacant slot. Retry is transport-only;
no chart request, history request, voice/text input, or assistant mutation is
replayed. This admission example submits no work and enables no text execution.

After a full reload the in-memory promise is gone. Render an idle explicit-action
UI, not a mount effect that calls the backend again. Do not store the token in
localStorage, sessionStorage, cookies, URLs, or a persisted application store.
Expired/denied authority and terminal transport outcomes do not automatically
invoke explicit recovery. Renewal, reopening, and general recovery are outside
this admission example.
