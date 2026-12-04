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
import { useEffect, useRef, useState } from 'react';

const m = createMaelstrom({ vessels: [] });

function AdmissionStatus({ clearError }: { clearError: () => void }) {
  const status = m.useMaelstrom((state) => state.connectionStatus);
  useEffect(() => {
    if (status === 'connected') clearError();
  }, [status, clearError]);
  return null;
}

function Application({
  sessionId,
  projectId,
  runtimeUrl,
  getSessionToken,
}: {
  sessionId: string;
  projectId: string;
  runtimeUrl: string;
  getSessionToken: GetSessionToken;
}) {
  const prepared = useRef<ReturnType<typeof prepareSessionToken> | null>(null);
  const preparing = useRef(false);
  const [connection, setConnection] = useState<{
    sessionId: string;
    connector: CloudConnector;
  } | null>(null);
  const [preparationFailure, setPreparationFailure] = useState<string | null>(null);
  const [admissionFailure, setAdmissionFailure] = useState<string | null>(null);
  const [visible, setVisible] = useState(true);

  async function createExplicitly() {
    if (connection || preparing.current) return;
    preparing.current = true;
    // Capture the customer's exact ID for this intent, without normalization.
    const requestedId = sessionId;
    setPreparationFailure(null);
    try {
      if (
        typeof projectId !== 'string' ||
        projectId.trim().length === 0 ||
        projectId.length > 256
      ) {
        throw new Error('Public Cloud project configuration is required.');
      }
      const intent =
        prepared.current ??
        prepareSessionToken(
          { operation: 'create', sessionId: requestedId },
          getSessionToken,
        );
      prepared.current = intent;
      const authority = await intent;
      setConnection({
        sessionId: authority.sessionId,
        connector: new CloudConnector({
          url: runtimeUrl,
          projectId,
          sessionId: authority.sessionId,
          sessionToken: authority,
        }),
      });
    } catch {
      // Unknown outcomes may have had a server-side effect. Do not replay.
      setPreparationFailure('Explicit session creation did not produce usable authority.');
    } finally {
      preparing.current = false;
    }
  }

  return (
    <>
      <button type="button" onClick={createExplicitly}>Create session explicitly</button>
      <button type="button" onClick={() => setVisible((value) => !value)}>Toggle view</button>
      {preparationFailure && <p>{preparationFailure}</p>}
      {admissionFailure && <p>{admissionFailure}</p>}
      {visible && connection && (
        <m.Provider
          connector={connection.connector}
          sessionId={connection.sessionId}
          onError={() => setAdmissionFailure('Session admission unavailable.')}
        >
          <AdmissionStatus clearError={() => setAdmissionFailure(null)} />
          <p>Application content</p>
        </m.Provider>
      )}
    </>
  );
}
```

If connector construction fails on local configuration, correct that configuration
and click again to reuse the retained preparation **only while its authority
remains usable**. Otherwise the application must explicitly authorize/acquire
appropriate new authority, never automatically replay create or reopen.
A rejected or ambiguous preparation remains retained too; the click never repeats
its backend operation.

For native Cloud admission, obtain `projectId` and the query-free `/connect`
`runtimeUrl` from explicit public application configuration. For example, the
customer backend reads the authenticated application's authorized Cloud project
association and returns only its public project ID and runtime base URL to the
application. Do not expose the entire lifecycle/original-operation binding or
project key. A caller-provided project hint is not authorization; the backend
must independently authorize the session against that association.

The backend callback keeps the application-owned project key server-side and
returns only `{ sessionId, token, expiresAt }`. The returned ID must exactly match
the request. Pass that same caller ID to the Provider. Cloud admission refuses an
omitted/blank original Provider ID; generic connectors retain their historical
optional-ID behavior. A later `sessionId` prop cannot change the Provider's
original identity: use a keyed remount for a different session.

Project backend responses to the exact result shape, without extra fields:

```ts
const getSessionToken: GetSessionToken = async (request) => {
  const value = await backend(request);
  return {
    sessionId: value.sessionId,
    token: value.token,
    expiresAt: value.expiresAt,
  };
};
```

In this no-work example, `onError` displays startup/admission failures. In an
application that submits work, that hook also reports processing failures;
route those separately rather than labeling every error an admission failure.
The child observes the current Provider and clears only admission errors when
it connects, including after an automatic half-open probe or a genuine remount.
It does not prepare another token intent.

Keep `Application` above any keyed/Activity subtree that remounts the Provider.
The toggle demonstrates a genuine Provider unmount/remount without reauthorizing
creation. StrictMode effect reactivation and transport retry reuse retained
authority too, while it remains usable. Disposal or a browser close event is **not** server-side slot
release evidence: rapid remount may truthfully fail with `session_occupied`.
Do not evict the incumbent or acquire new authority to conceal that outcome.

No `pageshow` handler is needed to acquire authority. Existing expiry and denial
gates still apply immediately after restoration, even before a delayed timer
runs. Paused authorization does not mean a vacant slot. Retry is transport-only;
no chart request, history request, voice/text input, or assistant mutation is
replayed. This admission example submits no work and enables no text execution.

## Routing metadata and compatibility

The connector snapshots optional `projectId` configuration. Native Cloud ingress
requires it: the example validates it before preparation, and native integration
must not dial without it. Omission remains source/API-compatible for general
query-free CloudConnector consumers, but the native admission server has **no
route-less fallback**. Do not infer native interoperability from that legacy
transport behavior.

Always supply an absolute, query-free `/connect` base URL: WSS, or WS only for
parsed loopback hosts. Caller query parameters, credentials and fragments remain
invalid. The SDK alone generates exactly `projectId` and `sessionId` parameters,
using canonical ASCII_JSON strings followed by URLSearchParams encoding. It
preserves exact UTF-16 identities, including whitespace and lone surrogates;
consumers must not apply URL decoding twice, normalize IDs or build their own query.
The encoded `/connect?...` request target is limited to 8192 UTF-8 bytes inclusive,
independently of the 4096-byte first authentication frame and fixed 5000-ms
bootstrap deadline. Invalid local config/encoding/target size fails with sanitized,
nonretryable `invalid_request` before dialing; native HTTP upgrade rejection does
not guarantee a canonical admission error code in a browser.

Only the noncredential resource IDs appear in the routing URL. The token remains
exclusively in the first authentication frame, never in URL/cookie/subprotocol
configuration. Native CP authority must match routing and frame scope, and the
connector rejects a ready receipt for a different configured project. Neither a
matching hint nor a ready receipt proves ongoing server authority freshness.

**URL privacy:** project/session IDs can identify resources and may appear in
platform/proxy/browser URL logs. Do not log full URLs, targets, these IDs, bearer
authority or raw errors. Configure request logging and browser/network captures
to omit/redact routing metadata; SDK fixed-message errors alone cannot suppress
platform logs. Local deterministic tests use synthetic identifiers with network
blocked and no real browser capture. Deployment/platform logging exposure must
be assessed separately; universal absence is not promised.

After a full reload the in-memory promise is gone. Render an idle explicit-action
UI, not a mount effect that calls the backend again. Do not store the token in
localStorage, sessionStorage, cookies, URLs, or a persisted application store.
Expired/denied authority and terminal transport outcomes do not automatically
invoke explicit recovery. Renewal, reopening, and general recovery are outside
this admission example.
