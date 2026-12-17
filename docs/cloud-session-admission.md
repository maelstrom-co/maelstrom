# Cloud admission from React

`CloudConnector` and `prepareSessionToken` are plain exports from
`@maelstrom-co/client`. Use the existing `createMaelstrom` export from
`@maelstrom-co/react`; there is no separate Cloud provider.

## Explicit deletion

`createSessionDeleteOwner(binding, { connector, orchestrator }, deleteSession)`
prepares an explicit deletion owner. Retain it above React renders. Capture the
customer backend's authoritative project/session, original UUID,
`operation: 'delete'`, and the application's lifecycle generation once. Never
refresh the capture or create a replacement owner to reset an unknown outcome.

Call `owner.delete()` only on an explicit customer action. It retires local work,
output and renewal before one backend callback, never from mounting, unmounting,
reconnecting, renewing or token acquisition. The callback requires separate
customer delete authorization: read access and session tokens are insufficient.
The SDK imports no Cloud package and holds no backend secret.

The validated immutable receipt preserves independent lifecycle, access-fence
and `history: 'deleted'` facts. Pending/unknown do not prove completion. Lost or
malformed replies stay unknown without replay or remount reset. Retirement,
inaccessibility, expiry and permanent reservation are not original completion.
Read original status separately through a backend authorizing both
original-delete-status and delete under the trusted association. Status never
dispatches removal or remints tokens.

Deletion ends retained conversation history and permanently reserves the
project-scoped ID: create conflicts; reopen/renew cannot resurrect it. This is
not provider cancellation, physical-memory/backup erasure, garbage collection,
hibernation support, production activation or a live-data guarantee.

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
independently of the 4096-byte first authentication frame. The connector allows
5 seconds from dial to send the authentication frame and 15 seconds from dial to
validate `runtime.ready`; the latter is an absolute total, not a new budget after
authentication. Invalid local config/encoding/target size fails with sanitized,
nonretryable `invalid_request` before dialing; native HTTP upgrade rejection does
not guarantee a canonical admission error code in a browser.

Only the noncredential resource IDs appear in the routing URL. The token remains
in the authentication or opt-in replacement control, never in URL/cookie/subprotocol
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
invoke explicit recovery. Reopening and general recovery are outside this
admission example.

## Opt-in same-connection renewal

Applications may explicitly call `connector.startRenewal(getSessionToken)` after
constructing their retained connector, **above the Provider's lifetime**. Do this
in the application-authorized ownership path, not render, an effect, Provider
retry, or a restoration handler. Existing applications that do not opt in keep
retained-authority-only behavior. The callback/result and five sanitized
`SessionTokenError` codes are unchanged.

```ts
// Inside the explicit application action, after preparing initial authority:
const connector = new CloudConnector({
  url: runtimeUrl,
  projectId,
  sessionId,
  sessionToken: authority,
});
const renewal = connector.startRenewal(getSessionToken);
const unsubscribe = renewal.subscribe((status) => {
  if (status.state === 'denied') showApplicationRecovery(status.error);
});
const resume = () => renewal.resume();
window.addEventListener('pageshow', resume);

// Retain connector + renewal together above Provider. On application teardown:
function releaseApplicationOwnership() {
  window.removeEventListener('pageshow', resume);
  unsubscribe();
  renewal.stop();
}
```

The example's `showApplicationRecovery` is application UI, not an SDK helper.
The owner must also remove any visibility listeners it chooses to install.
`resume()` only checks real absolute expiry, acknowledgement and retry deadlines;
it never acquires initial authority, replays work, or clears denial. `stop()` is
permanent for that handle and leaves the socket/acknowledged authority alone.
An old stopped handle cannot affect a newer installation. Disconnect retires the
installation, including one waiting for initial admission. It is **not** reused
on a replacement connection; any new installation is a separate explicit
application ownership action, not a manager or Provider callback.

An installation can wait for initial admission without calling the backend.
After valid admission it captures that exact socket/project/session/lifecycle
and invokes only `renew`, at acknowledged `expiresAt - 60_000`. There is one
acquisition and at most one usable candidate per live policy. Repeated
`startRenewal` calls return the current handle without replacing its callback or
multiplying workers. Changing callback identity does not clear denial.

Renewal requires a secure page context with Web Crypto SHA-256 support.
A secure WebSocket URL alone does not provide that capability. If
`crypto.subtle.digest` is unavailable, renewal stops with the fixed status
`{ state: 'stopped', error: 'invalid_request' }` before calling the backend.
The incumbent remains usable until its own expiry. A present digest API that
fails temporarily still uses acquisition backoff.

The immutable replacement control is sent on the **same socket**. Its derived
SHA-256 replacement ID and per-fresh-exchange `exchangeId` are correlation, not
authority; do not log or persist either. Retries retain both IDs and the exact
serialized control. Only a strict, applicable, unexpired matching acknowledgement installs the new
token/binding and next absolute renewal boundary. Ordinary renewal preserves the
Orchestrator, Chart, requests and Agent input correlations. Text and voice use
the same protected submission gates; no request, mutation, Action, lifecycle
operation or conversation work is automatically resent.

Each send has a 5000-ms ACK deadline, followed by increasing
backoff of 1, 2, 4, 8, 16, then 30 seconds, capped at 30 seconds. Silence and temporary rejection resend the exact
same unexpired candidate/control without invoking the backend again.
Superseded/expired candidates retire; a fresh `renew` acquisition follows
backoff. A fresh acquisition returning the identical already-acknowledged token
and expiry is nonadvancing: it sends no replacement and uses sanitized
`temporary_failure` acquisition backoff without resetting the already-due
boundary or extending incumbent validity. This does not change retransmission
or installed-match ACK recovery for an unacknowledged pending candidate.
Callback temporary/unknown failures use sanitized renew-only backoff.
Other callback failures and candidate denial stop automatic renewal and expose
only sanitized `status`/observations. A candidate denial does not revoke a
still-valid incumbent. After restoring permission, the application may
explicitly call `renewal.retry()` for candidate-denial recovery on the same
eligible connection. This is not an instruction to retry from an observer.
Confirmed incumbent denial remains terminal for protected use and automatic
renewal: `retry()`, `resume()`, active controls and replacement callbacks cannot
clear it; preserve the existing separately explicit fresh-owner recovery
boundary. Invalid replacement requests are terminal sanitized connector errors.
Observer exceptions/rejected promises are isolated.

Incumbent and candidate expiries are independent. Incumbent expiry pauses all
protected sends **and delivery** without closing replacement recovery transport.
A still-valid matching late ACK may install replacement authority, but never
replays requests rejected while paused. A stale/unavailable remote authorization
pause survives expiry and ACK; neither ACK nor ready establishes a fresh CP
read. The 5-second ACK deadline is distinct from Runtime's authoritative-evidence
age requirement and its refresh target.

### Amended planned replacement wire

Both sides must implement the required `exchangeId: string` amendment to the
planned `session-token-v1` replacement controls. Bootstrap authentication, ready,
authorization and the backend callback remain unchanged. Old replacement controls
without `exchangeId` are **not interoperable**: missing/malformed IDs fail closed,
with no silent old-wire fallback. This is not server deployment or activation.

```ts
// Client → Runtime
{ type: 'runtime.token.replace', protocol: 'session-token-v1',
  sessionId, connectionId, exchangeId, replacementId, token }

// Runtime → Client
{ type: 'runtime.token.replaced', protocol: 'session-token-v1',
  projectId, sessionId, lifecycleGeneration, connectionId, exchangeId,
  replacementId, bindingRevision, tokenGeneration, expiresAt }

{ type: 'runtime.token.replacement-rejected', protocol: 'session-token-v1',
  sessionId, connectionId, exchangeId, replacementId, code }
```

`exchangeId` is a canonical positive base-10 integer **string**, from `"1"`
through `"9007199254740991"` inclusive. Zero, leading zeros, signs, fractions,
exponents, whitespace and values beyond the safe-integer boundary are invalid.
The bounded allocator belongs to the admitted connection capture, not a handle,
token or binding revision. Each fresh usable exchange reserves a new value before
async digest continuation; retries reuse it. Same-socket stop/reinstall, successful
ACK, expiry, resume and clock rollback never reset or reuse reservations. Discarded
reservations may leave gaps. Only retirement of that connection releases its
allocator; old-socket controls are independently fenced. No retired-ID ledger,
watermark or quarantine is kept.

Both IDs and the existing project/session/connection/lifecycle/expiry and
nonregressing binding checks must match before an ACK can install authority.
Rejections must match both IDs and their session/connection before changing the
pending exchange. A fresh acquisition of retired token B therefore receives a
new exchange ID: old B ACKs/denials cannot affect it even when the derived
replacement ID is identical. The unchanged derivation is:

```text
replacementId = base64url(SHA256(UTF8(JSON.stringify([connectionId, sessionId, token]))))
```

Runtime's required counterpart still validates the derived binding and looks up
an installed match before newer-generation rejection. For an installed match,
it must verify that authority is **currently applicable and unexpired**, then
construct a reply echoing the **current request's exchangeId**. Replaying a cached
old serialized ACK with an old exchange ID is not recovery. This contract needs
no durable nonce ledger and does not prove a fresh CP read or lifecycle permission.
The Runtime counterpart is not implemented by this SDK slice.

At allocator exhaustion, renewal stops with sanitized
`{ state: 'stopped', error: 'invalid_request' }`. This is an SDK renewal integration
failure, **not a new backend callback error code or incumbent denial**. It cannot
wrap/reset/reconnect, invoke another automatic acquisition, extend incumbent
expiry or replay application work. A still-valid incumbent and its independent
protected-use gate remain unchanged. The last reserved pending exchange may
still retry and accept its matching ACK before renewal stops; same-socket handle
replacement cannot evade exhaustion.

**SDK-only boundary:** these deterministic tests do not enable server renewal or
text/native execution. The trusted backend must authorize `renew` against the
verified current-open captured lifecycle generation, and Runtime must enforce
that binding, issuance eligibility, enrollment, fresh authority and native
fences. The callback deliberately has no lifecycle-generation field. Browser
ready/ACK receipts cannot prove current backend eligibility or actual remote
freshness. T06 correction remains deferred, T07 partial, and full T08/native
journey and release gates remain unproved.
