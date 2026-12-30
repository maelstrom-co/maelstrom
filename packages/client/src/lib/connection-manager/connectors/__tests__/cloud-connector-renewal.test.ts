import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';

import {
  AGENT_WIRE_VERSION,
  AgentEventMessage,
  HistoryResponseMessage,
  MessageId,
  RunId,
  SessionId,
  encodeEnvelope,
} from '@maelstrom-co/protocol';
import FakeTimers from '@sinonjs/fake-timers';

import {
  CloudConnector,
  CloudAdmissionError,
  SessionTokenError,
  type GetSessionToken,
} from '../../../../index.js';
import { buildEnvelope } from './connector-test-helpers.js';
import { FakeWebSocket, installFakeWebSocket } from './fake-websocket.js';
import { createSessionHolder, testGrant } from './session-jwt-test-helpers.js';

let restore: () => void;
let clock: ReturnType<typeof FakeTimers.install>;
let sessionHolder: Awaited<ReturnType<typeof createSessionHolder>>;
let originalLocation: PropertyDescriptor | undefined;
const connectors: CloudConnector[] = [];
beforeEach(async () => {
  restore = installFakeWebSocket();
  sessionHolder = await createSessionHolder();
  originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: 'https://app.example' },
  });
  clock = FakeTimers.install({ now: 10_000 });
});
afterEach(async () => {
  for (const connector of connectors.splice(0)) await connector.disconnect();
  mock.restore();
  clock.uninstall();
  restore();
  if (originalLocation)
    Object.defineProperty(globalThis, 'location', originalLocation);
  else Reflect.deleteProperty(globalThis, 'location');
});
const candidate = (overrides = {}) => ({
  sessionId: 'thread-1',
  token: testGrant('replacement-grant'),
  expiresAt: 900_000,
  ...overrides,
});
function latestReplacement(): Record<string, unknown> {
  const frames = FakeWebSocket.instances.at(-1)?.sent ?? [];
  for (let index = frames.length - 1; index >= 0; index--) {
    try {
      const frame = JSON.parse(frames[index] as string) as Record<
        string,
        unknown
      >;
      if (frame.type === 'runtime.token.replace') return frame;
    } catch {
      // The authentication frame is valid JSON too; inspect the next frame.
    }
  }
  return {};
}
const rejection = (code: string, overrides = {}) => {
  const frame = latestReplacement();
  return {
    type: 'runtime.token.replacement-rejected',
    protocol: 'session-jwt-v2',
    sessionId: 'thread-1',
    connectionId: 'connection-1',
    exchangeId: frame.exchangeId ?? '1',
    replacementId:
      frame.replacementId ?? 'oa96-34O4-abCCObvjVaKecUdl0lzAE5EwqeGnVpnmc',
    code,
    ...overrides,
  };
};
const ack = (overrides = {}) => {
  const frame = latestReplacement();
  return {
    type: 'runtime.token.replaced',
    protocol: 'session-jwt-v2',
    projectId: 'project-1',
    sessionId: 'thread-1',
    lifecycleGeneration: 1,
    connectionId: 'connection-1',
    exchangeId: frame.exchangeId ?? '1',
    replacementId:
      frame.replacementId ?? 'oa96-34O4-abCCObvjVaKecUdl0lzAE5EwqeGnVpnmc',
    bindingRevision: 2,
    tokenGeneration: 2,
    expiresAt: 900_000,
    ...overrides,
  };
};
const ready = (overrides = {}) => ({
  type: 'runtime.ready',
  protocol: 'session-jwt-v2',
  projectId: 'project-1',
  sessionId: 'thread-1',
  lifecycleGeneration: 1,
  connectionId: 'connection-1',
  bindingRevision: 1,
  tokenGeneration: 1,
  expiresAt: 310_000,
  resume: false,
  ...overrides,
});
async function waitForSent(ws: FakeWebSocket, count = 1): Promise<void> {
  for (let attempt = 0; attempt < 1_000; attempt++) {
    if (ws.sent.length >= count) return;
    await Bun.sleep(1);
  }
  throw new Error('Timed out waiting for a WebSocket transmission.');
}
function create(
  options: Partial<ConstructorParameters<typeof CloudConnector>[0]> = {},
) {
  const connector = new CloudConnector({
    url: 'wss://runtime.example/connect',
    projectId: 'project-1',
    sessionId: 'thread-1',
    sessionHolder,
    sessionToken: {
      sessionId: 'thread-1',
      token: testGrant('initial-grant'),
      expiresAt: 310_000,
    },
    ...options,
  });
  connectors.push(connector);
  return connector;
}
async function admit(connector: CloudConnector, overrides = {}) {
  const promise = connector.connect(SessionId('thread-1'));
  const ws = FakeWebSocket.instances.at(-1)!;
  ws.emitOpen();
  await waitForSent(ws);
  ws.emitJson(ready(overrides));
  await promise;
  return ws;
}

async function firstReplacement(
  callback: GetSessionToken = async () => candidate(),
  initialReady = {},
) {
  const connector = create();
  const getSessionToken = mock(callback);
  const handle = connector.startRenewal(getSessionToken);
  const ws = await admit(connector, initialReady);
  await clock.tickAsync(240_000);
  await waitForSent(ws, 2);
  expect(ws.sent).toHaveLength(2);
  return { connector, getSessionToken, handle, ws };
}

test('active admission observers can read history before a waiting renewal binds', async () => {
  const connector = create();
  const callback = mock(async () => candidate());
  const renewal = connector.startRenewal(callback);
  let history: Promise<readonly unknown[]> | undefined;
  connector.subscribeAuthorization((status) => {
    if (status.state !== 'active') return;
    expect(renewal.status.state).toBe('waiting');
    history = connector.getHistory(SessionId('thread-1'));
  });
  const ws = await admit(connector);
  const request = ws.sent
    .map((raw) => JSON.parse(raw as string))
    .find((frame) => frame.type === 'client.history.get');
  expect(request).toBeDefined();
  ws.emitJson(
    HistoryResponseMessage({ requestId: MessageId(request.id), entries: [] }),
  );
  expect(await history).toEqual([]);
  expect(renewal.status.state).toBe('scheduled');
  expect(callback).not.toHaveBeenCalled();
  await clock.tickAsync(240_000);
  for (let i = 0; i < 100 && ws.sent.length < 3; i++) await Bun.sleep(1);
  expect(callback).toHaveBeenCalledTimes(1);
  expect(ws.sent).toHaveLength(3);
  expect(renewal.status.state).toBe('pending');
});

test('same-function disconnect re-registration during retirement waits for explicit later replay', async () => {
  const { connector, ws } = await firstReplacement();
  const handler = mock();
  let unsubscribe = connector.subscribe(handler);
  let replayedDuringAuthorization = 0;
  connector.subscribeAuthorization((value) => {
    if (value.state !== 'denied') return;
    unsubscribe();
    unsubscribe = connector.subscribe(handler);
    replayedDuringAuthorization = handler.mock.calls.length;
  });
  ws.emitClose(4403);
  expect(replayedDuringAuthorization).toBe(0);
  expect(handler).not.toHaveBeenCalled();
  const replay = mock();
  connector.subscribe(replay);
  expect(replay).toHaveBeenCalledTimes(1);
  expect(replay.mock.calls[0]?.[0]).toMatchObject({
    type: 'disconnected',
    retryable: false,
  });
  await expect(connector.connect(SessionId('thread-1'))).rejects.toMatchObject({
    code: 'denied',
    retryable: false,
  });
  expect(FakeWebSocket.instances).toHaveLength(1);
  unsubscribe();
});

test('same-function registration during retirement does not replace the original registration', async () => {
  const { connector, ws } = await firstReplacement();
  const handler = mock();
  const unchanged = mock();
  connector.subscribe(handler);
  connector.subscribe(unchanged);
  let replayedDuringAuthorization = 0;
  connector.subscribeAuthorization((value) => {
    if (value.state !== 'denied') return;
    connector.subscribe(handler);
    replayedDuringAuthorization = handler.mock.calls.length;
  });
  ws.emitClose(4403);
  expect(replayedDuringAuthorization).toBe(0);
  expect(handler).toHaveBeenCalledTimes(1);
  expect(unchanged).toHaveBeenCalledTimes(1);
  expect(handler.mock.calls[0]?.[0]).toBe(unchanged.mock.calls[0]?.[0]);
});

test('disconnect registrations are independent and preserve unsubscription and explicit receipt replay', async () => {
  const { connector, ws } = await firstReplacement();
  const repeated = mock();
  const removed = mock();
  const retained = mock();
  const unsubscribe = connector.subscribe(repeated);
  connector.subscribe(repeated);
  const remove = connector.subscribe(removed);
  connector.subscribe(retained);
  remove();
  ws.emitClose(1013);
  expect(repeated).toHaveBeenCalledTimes(2);
  expect(removed).not.toHaveBeenCalled();
  expect(retained).toHaveBeenCalledTimes(1);
  unsubscribe();
  const late = mock();
  connector.subscribe(late);
  expect(late).toHaveBeenCalledTimes(1);
  const next = await admit(connector, { connectionId: 'connection-2' });
  next.emitClose(1013);
  expect(repeated).toHaveBeenCalledTimes(3);
  expect(removed).not.toHaveBeenCalled();
  expect(retained).toHaveBeenCalledTimes(2);
  expect(late).toHaveBeenCalledTimes(2);
  connector.subscribe(repeated);
  expect(repeated).toHaveBeenCalledTimes(4);
  connector.subscribe(repeated);
  expect(repeated).toHaveBeenCalledTimes(5);
});

test('terminal replacement failure is committed before a stopped observer reconnects', async () => {
  const { connector, ws, handle } = await firstReplacement();
  const disconnected = mock();
  connector.subscribe(disconnected);
  let reconnect: Promise<unknown> | undefined;
  handle.subscribe((status) => {
    if (status.state === 'stopped') {
      reconnect = connector.connect(SessionId('thread-1')).then(
        () => 'connected',
        (error: unknown) => error,
      );
    }
  });
  ws.emitJson(rejection('invalid_request'));
  const reentrant = FakeWebSocket.instances.at(-1)!;
  if (reentrant !== ws) {
    reentrant.emitOpen();
    reentrant.emitJson(ready({ connectionId: 'connection-2' }));
  }
  expect(reconnect).toBeDefined();
  const outcome = await reconnect;
  expect({
    outcome:
      outcome instanceof CloudAdmissionError
        ? { code: outcome.code, retryable: outcome.retryable }
        : outcome,
    sockets: FakeWebSocket.instances.length,
    disconnects: disconnected.mock.calls.map((call) => call[0]),
  }).toEqual({
    outcome: { code: 'invalid_request', retryable: false },
    sockets: 1,
    disconnects: [
      {
        type: 'disconnected',
        clean: false,
        message: 'Invalid session admission.',
        error: expect.objectContaining({
          code: 'invalid_request',
          retryable: false,
        }),
        retryable: false,
      },
    ],
  });
  const late = mock();
  connector.subscribe(late);
  expect(late).toHaveBeenCalledTimes(1);
  expect(late.mock.calls[0]?.[0]).toBe(disconnected.mock.calls[0]?.[0]);
  await expect(connector.connect(SessionId('thread-1'))).rejects.toMatchObject({
    code: 'invalid_request',
    retryable: false,
  });
});

test('retryable failure publishes retirement before a stopped observer starts a new attempt', async () => {
  const { connector, ws: old, handle } = await firstReplacement();
  const disconnected = mock();
  connector.subscribe(disconnected);
  const previous = connector
    .getHistory(SessionId('thread-1'))
    .catch((error: unknown) => error);
  const fresh = mock(async () => candidate());
  let reconnect: Promise<void> | undefined;
  let history: Promise<unknown> | undefined;
  let next: FakeWebSocket | undefined;
  let nextRenewal: ReturnType<CloudConnector['startRenewal']> | undefined;
  handle.subscribe((status) => {
    if (status.state !== 'stopped') return;
    reconnect = connector.connect(SessionId('thread-1'));
    next = FakeWebSocket.instances.at(-1)!;
    next.emitOpen();
    void waitForSent(next).then(() => {
      next!.emitJson(ready({ connectionId: 'connection-2' }));
    });
    reconnect.then(() => {
      nextRenewal = connector.startRenewal(fresh);
      history = connector
        .getHistory(SessionId('thread-1'))
        .catch((error: unknown) => error);
    });
  });
  old.onerror?.();
  await reconnect;
  expect(await previous).toBeInstanceOf(Error);
  expect(disconnected).toHaveBeenCalledTimes(1);
  expect(disconnected.mock.calls[0]?.[0]).toMatchObject({
    type: 'disconnected',
    retryable: true,
  });
  expect(connector.ready?.connectionId).toBe('connection-2');
  const late = mock();
  connector.subscribe(late);
  expect(late).not.toHaveBeenCalled();
  old.emitClose(4400);
  old.emitJson(ack());
  expect(connector.ready?.connectionId).toBe('connection-2');
  await clock.tickAsync(0);
  for (let i = 0; i < 100 && next?.sent.length !== 3; i++) await Bun.sleep(1);
  expect(fresh).toHaveBeenCalledTimes(1);
  expect(nextRenewal?.status.state).toBe('pending');
  await waitForSent(next!, 3);
  const request = next!.sent
    .map((raw) => JSON.parse(raw as string))
    .find((frame) => frame.type === 'client.history.get');
  expect(request).toBeDefined();
  next!.onmessage?.({
    data: encodeEnvelope(
      HistoryResponseMessage({ requestId: MessageId(request.id), entries: [] }),
    ),
  });
  expect(await history).toEqual([]);
  expect(late).not.toHaveBeenCalled();
  expect(FakeWebSocket.instances).toHaveLength(2);
});

test('synchronous retired-socket close reentry cannot overwrite a newer attempt or renewal owner', async () => {
  const { connector, ws: old, handle } = await firstReplacement();
  const stopped = mock();
  handle.subscribe(stopped);
  const fresh = mock(async () => candidate());
  let reconnect: Promise<void> | undefined;
  let next: FakeWebSocket | undefined;
  let nextRenewal: ReturnType<CloudConnector['startRenewal']> | undefined;
  spyOn(old, 'close').mockImplementationOnce(() => {
    old.emitClose(1000);
    reconnect = connector.connect(SessionId('thread-1'));
    next = FakeWebSocket.instances.at(-1)!;
    next.emitOpen();
    void waitForSent(next).then(() => {
      next!.emitJson(ready({ connectionId: 'connection-2' }));
    });
    reconnect.then(() => {
      nextRenewal = connector.startRenewal(fresh);
    });
    throw new Error('synthetic close failure');
  });
  old.onerror?.();
  await reconnect;
  expect(stopped).toHaveBeenCalledTimes(1);
  expect(stopped.mock.calls[0]?.[0]).toEqual({ state: 'stopped' });
  const late = mock();
  connector.subscribe(late);
  expect(late).not.toHaveBeenCalled();
  await clock.tickAsync(0);
  for (let i = 0; i < 100 && next?.sent.length !== 2; i++) await Bun.sleep(1);
  expect(nextRenewal?.status.state).toBe('pending');
  expect(nextRenewal).toBe(connector.startRenewal(fresh));
  expect(fresh).toHaveBeenCalledTimes(1);
  old.emitClose(4403);
  expect(connector.ready?.connectionId).toBe('connection-2');
  expect(connector.authorization?.state).toBe('active');
  await connector.addAssistantMessage({
    message: 'current work',
    id: MessageId('current-work'),
  });
  expect(next!.sent).toHaveLength(3);
  expect(late).not.toHaveBeenCalled();
});

test('native denial commits event and authority state before authorization and stopped observers', async () => {
  const { connector, ws, handle } = await firstReplacement();
  const existing = mock();
  const late = mock();
  connector.subscribe(existing);
  let replayedDuringAuthorization = 0;
  let renewalDuringAuthorization: string | undefined;
  let reconnect: Promise<unknown> | undefined;
  connector.subscribeAuthorization((value) => {
    if (value.state !== 'denied') return;
    connector.subscribe(late);
    replayedDuringAuthorization = late.mock.calls.length;
    renewalDuringAuthorization = handle.status.state;
  });
  handle.subscribe((status) => {
    if (status.state === 'stopped')
      reconnect = connector
        .connect(SessionId('thread-1'))
        .catch((error: unknown) => error);
  });
  ws.emitClose(4403);
  expect(await reconnect).toMatchObject({ code: 'denied', retryable: false });
  expect(connector.authorization).toEqual({
    state: 'denied',
    reason: 'denied',
  });
  expect(replayedDuringAuthorization).toBe(0);
  expect(renewalDuringAuthorization).toBe('stopped');
  expect(existing).toHaveBeenCalledTimes(1);
  expect(late).not.toHaveBeenCalled();
  const replay = mock();
  connector.subscribe(replay);
  expect(replay).toHaveBeenCalledTimes(1);
  expect(existing.mock.calls[0]?.[0]).toBe(replay.mock.calls[0]?.[0]);
  expect(FakeWebSocket.instances).toHaveLength(1);
});

test('explicit renewal stop keeps incumbent socket and pending application correlations intact', async () => {
  const { connector, ws, handle } = await firstReplacement();
  const history = connector.getHistory(SessionId('thread-1'));
  const request = JSON.parse(ws.sent.at(-1) as string);
  handle.stop();
  expect(handle.status).toEqual({ state: 'stopped' });
  expect(ws.closeCodes).toHaveLength(0);
  expect(connector.ready?.expiresAt).toBe(310_000);
  expect(connector.authorization?.state).toBe('active');
  ws.onmessage?.({
    data: encodeEnvelope(
      HistoryResponseMessage({ requestId: MessageId(request.id), entries: [] }),
    ),
  });
  expect(await history).toEqual([]);
  await connector.addAssistantMessage({
    message: 'still authorized',
    id: MessageId('after-stop'),
  });
  expect(ws.sent).toHaveLength(4);
  expect(FakeWebSocket.instances).toHaveLength(1);
});

test('explicit renewal waits for admission and the acknowledged 60-second boundary', async () => {
  const connector = create();
  const getSessionToken = mock(async () => candidate());
  connector.startRenewal(getSessionToken);
  await clock.tickAsync(1_000);
  expect(getSessionToken).not.toHaveBeenCalled();
  const ws = await admit(connector);
  await clock.tickAsync(238_999);
  expect(getSessionToken).not.toHaveBeenCalled();
  await clock.tickAsync(1);
  expect(getSessionToken).toHaveBeenCalledTimes(1);
  expect(getSessionToken).toHaveBeenCalledWith({
    operation: 'renew',
    sessionId: 'thread-1',
  });
  expect(FakeWebSocket.instances).toHaveLength(1);
  for (let i = 0; i < 100 && ws.sent.length < 2; i++) await Bun.sleep(1);
  expect(ws.sent).toHaveLength(2);
});

test('lost ACK retries keep candidate correlation and issue fresh proof JWTs', async () => {
  const { ws, getSessionToken } = await firstReplacement();
  const first = JSON.parse(ws.sent[1] as string);
  expect(first).toMatchObject({
    type: 'runtime.token.replace',
    protocol: 'session-jwt-v2',
    sessionId: 'thread-1',
    connectionId: 'connection-1',
    exchangeId: '1',
    token: testGrant('replacement-grant'),
  });
  expect(first.replacementId).toMatch(/^[A-Za-z0-9_-]{43}$/);
  let previous = 0;
  let sentCount = 2;
  for (const second of [6, 13, 22, 35, 56, 91]) {
    await clock.tickAsync((second - previous) * 1_000 - 1);
    expect(ws.sent).toHaveLength(sentCount);
    await clock.tickAsync(1);
    await waitForSent(ws, ++sentCount);
    const retry = JSON.parse(ws.sent.at(-1) as string);
    expect(retry).toMatchObject({
      sessionId: first.sessionId,
      connectionId: first.connectionId,
      exchangeId: first.exchangeId,
      replacementId: first.replacementId,
      token: first.token,
    });
    expect(retry.proof).not.toBe(first.proof);
    previous = second;
  }
  expect(getSessionToken).toHaveBeenCalledTimes(1);
  expect(FakeWebSocket.instances).toHaveLength(1);
});

test('temporary rejection retries the same candidate while superseded acquires fresh only after backoff', async () => {
  const { connector, ws, getSessionToken } = await firstReplacement();
  const raw = ws.sent[1];
  ws.emitJson(rejection('temporary_failure'));
  expect(connector.ready?.expiresAt).toBe(310_000);
  await clock.tickAsync(999);
  expect(ws.sent).toHaveLength(2);
  await clock.tickAsync(1);
  await waitForSent(ws, 3);
  expect(ws.sent.at(-1)).not.toBe(raw);
  expect(getSessionToken).toHaveBeenCalledTimes(1);
  ws.emitJson(rejection('superseded'));
  await clock.tickAsync(1_999);
  expect(getSessionToken).toHaveBeenCalledTimes(1);
  await clock.tickAsync(1);
  expect(getSessionToken).toHaveBeenCalledTimes(2);
});

test('candidate denial latches across observers, replacement callbacks and resume until explicit retry', async () => {
  const { connector, ws, getSessionToken, handle } = await firstReplacement();
  handle.subscribe(() => {
    throw new Error('secret');
  });
  handle.subscribe(async () => {
    throw new Error('secret');
  });
  ws.emitJson(rejection('denied'));
  expect(handle.status).toEqual({ state: 'denied', error: 'denied' });
  expect(connector.authorization?.state).toBe('active');
  ws.emitJson({
    type: 'runtime.authorization',
    protocol: 'session-jwt-v2',
    connectionId: 'connection-1',
    state: 'active',
    reason: 'valid',
  });
  handle.resume();
  const other = mock(async () => candidate());
  expect(connector.startRenewal(other)).toBe(handle);
  await clock.tickAsync(10_000);
  expect(other).not.toHaveBeenCalled();
  expect(getSessionToken).toHaveBeenCalledTimes(1);
  handle.retry();
  await clock.tickAsync(0);
  expect(getSessionToken).toHaveBeenCalledTimes(2);
});

test('confirmed incumbent denial blocks use and clears renewal without permitting explicit retry', async () => {
  const { connector, ws, getSessionToken, handle } = await firstReplacement();
  ws.emitJson({
    type: 'runtime.authorization',
    protocol: 'session-jwt-v2',
    connectionId: 'connection-1',
    state: 'denied',
    reason: 'denied',
  });
  expect(handle.status.state).toBe('denied');
  expect(clock.countTimers()).toBe(1);
  handle.retry();
  handle.resume();
  ws.emitJson(ack());
  await clock.tickAsync(100_000);
  expect(getSessionToken).toHaveBeenCalledTimes(1);
  await expect(connector.getHistory(SessionId('thread-1'))).rejects.toThrow(
    'Session access denied.',
  );
  expect(connector.authorization?.state).toBe('denied');
});

test('a pending observer cannot send a candidate that expired during observation', async () => {
  const connector = create();
  const handle = connector.startRenewal(async () =>
    candidate({ expiresAt: 251_000 }),
  );
  handle.subscribe((status) => {
    if (status.state === 'pending') clock.setSystemTime(251_000);
  });
  const ws = await admit(connector);
  await clock.tickAsync(240_000);
  await Bun.sleep(10);
  expect(ws.sent).toHaveLength(1);
  expect(connector.ready?.expiresAt).toBe(310_000);
});

test('matching late ACK recovers expired incumbent on the same socket without replaying rejected work', async () => {
  const { connector, ws, getSessionToken } = await firstReplacement();
  const history = connector
    .getHistory(SessionId('thread-1'))
    .catch((error) => error);
  await clock.tickAsync(60_000);
  expect(connector.authorization).toEqual({
    state: 'paused',
    reason: 'expired',
  });
  expect((await history).message).toBeDefined();
  await expect(
    connector.process({
      ...buildEnvelope(MessageId('expired-chart')),
      sessionId: SessionId('thread-1'),
    }),
  ).rejects.toThrow('Session authority expired.');
  await expect(connector.getHistory(SessionId('thread-1'))).rejects.toThrow(
    'Session authority expired.',
  );
  await expect(
    connector.addAssistantMessage({
      message: 'blocked',
      id: MessageId('blocked'),
    }),
  ).rejects.toThrow('Session authority expired.');
  await expect(
    connector.addAssistantMessageAcknowledged({
      message: 'blocked',
      id: MessageId('blocked-ack'),
    }),
  ).rejects.toThrow('Session authority expired.');
  await expect(
    connector.sendInput({
      type: 'utterance',
      version: AGENT_WIRE_VERSION,
      inputId: MessageId('blocked-input'),
      text: 'spoken',
      source: 'voice',
      chart: buildEnvelope(MessageId('snapshot')).request,
    }),
  ).rejects.toThrow('Session authority expired.');
  const events = mock();
  connector.onEvent(events);
  ws.onmessage?.({
    data: encodeEnvelope(
      AgentEventMessage({
        sessionId: SessionId('thread-1'),
        event: {
          type: 'message',
          version: AGENT_WIRE_VERSION,
          runId: RunId('run-1'),
          turnId: 'turn-1',
          delta: 'protected',
        },
      }),
    ),
  });
  expect(events).not.toHaveBeenCalled();
  const sent = ws.sent.length;
  ws.emitJson(ack());
  expect(connector.ready?.expiresAt).toBe(900_000);
  expect(connector.ready?.bindingRevision).toBe(2);
  expect(connector.authorization).toEqual({ state: 'active', reason: 'valid' });
  expect(ws.sent).toHaveLength(sent);
  await connector.addAssistantMessage({
    message: 'new',
    id: 'new-id' as never,
  });
  expect(ws.sent).toHaveLength(sent + 1);
  expect(getSessionToken).toHaveBeenCalledTimes(1);
  expect(FakeWebSocket.instances).toHaveLength(1);
  await clock.tickAsync(529_999);
  expect(getSessionToken).toHaveBeenCalledTimes(1);
  await clock.tickAsync(1);
  expect(getSessionToken).toHaveBeenCalledTimes(2);
});

test.each([
  { projectId: 'wrong' },
  { sessionId: 'wrong' },
  { connectionId: 'old' },
  { replacementId: 'Z'.repeat(43) },
  { expiresAt: 900_001 },
  { lifecycleGeneration: 2 },
  { bindingRevision: 0 },
  { tokenGeneration: 0 },
])('mismatched or malformed ACK cannot install %j', async (overrides) => {
  const { connector, ws } = await firstReplacement();
  ws.emitJson(ack(overrides));
  expect(connector.ready?.expiresAt).not.toBe(900_000);
});

test('nonregressing ACK bindings, duplicates and obsolete controls retain installed authority', async () => {
  const { connector, ws } = await firstReplacement();
  ws.emitJson(ack({ bindingRevision: 1, tokenGeneration: 1 }));
  expect(connector.ready?.expiresAt).toBe(900_000);
  ws.emitJson(ack({ expiresAt: 950_000, bindingRevision: 99 }));
  ws.emitJson(rejection('denied'));
  expect(connector.ready?.expiresAt).toBe(900_000);
  expect(connector.ready?.bindingRevision).toBe(1);
  expect(connector.authorization?.state).toBe('active');
});

test('positive but regressing bindings cannot install or adopt a different lifecycle', async () => {
  const { connector, ws } = await firstReplacement(undefined, {
    bindingRevision: 5,
    tokenGeneration: 5,
  });
  for (const overrides of [
    { bindingRevision: 4, tokenGeneration: 6 },
    { bindingRevision: 6, tokenGeneration: 4 },
    { lifecycleGeneration: 2 },
  ]) {
    ws.emitJson(ack(overrides));
    expect(connector.ready?.expiresAt).toBe(310_000);
  }
  ws.emitJson(ack({ bindingRevision: 6, tokenGeneration: 6 }));
  expect(connector.ready?.expiresAt).toBe(900_000);
});

test('strict current controls reject extra fields but old-connection controls are ignored', async () => {
  const { connector, ws } = await firstReplacement();
  ws.emitJson({
    type: 'runtime.token.replaced',
    connectionId: 'old',
    bad: true,
  });
  expect(connector.ready).not.toBeNull();
  ws.emitJson(ack({ extra: true }));
  expect(connector.ready).toBeNull();
});

test.each(['authority_stale', 'authority_unavailable'])(
  'ACK does not invent CP freshness during %s pause',
  async (reason) => {
    const { connector, ws } = await firstReplacement();
    ws.emitJson({
      type: 'runtime.authorization',
      protocol: 'session-jwt-v2',
      connectionId: 'connection-1',
      state: 'paused',
      reason,
    });
    ws.emitJson(ack());
    expect(connector.ready?.expiresAt).toBe(900_000);
    expect(connector.authorization).toEqual({ state: 'paused', reason });
    await expect(connector.getHistory(SessionId('thread-1'))).rejects.toThrow(
      'Session authority paused.',
    );
  },
);

test.each(['authority_stale', 'authority_unavailable'])(
  'late ACK cannot erase remote %s pause hidden by incumbent expiry',
  async (reason) => {
    const { connector, ws } = await firstReplacement();
    ws.emitJson({
      type: 'runtime.authorization',
      protocol: 'session-jwt-v2',
      connectionId: 'connection-1',
      state: 'paused',
      reason,
    });
    await clock.tickAsync(60_000);
    expect(connector.authorization?.reason).toBe('expired');
    ws.emitJson(ack());
    expect(connector.ready?.expiresAt).toBe(900_000);
    expect(connector.authorization).toEqual({ state: 'paused', reason });
  },
);

test('candidate expiry is immediate and independent of a valid incumbent', async () => {
  const { connector, ws, getSessionToken, handle } = await firstReplacement(
    async () => candidate({ expiresAt: 252_000 }),
  );
  await clock.tickAsync(2_000);
  expect(handle.status.state).toBe('backoff');
  expect(connector.authorization?.state).toBe('active');
  ws.emitJson(ack({ expiresAt: 252_000 }));
  expect(connector.ready?.expiresAt).toBe(310_000);
  await clock.tickAsync(999);
  expect(getSessionToken).toHaveBeenCalledTimes(1);
  await clock.tickAsync(1);
  expect(getSessionToken).toHaveBeenCalledTimes(2);
  expect(ws.sent).toHaveLength(2);
});

test('expired rejection retires candidate; invalid_request is terminal and sanitized', async () => {
  const { connector, ws, getSessionToken, handle } = await firstReplacement();
  ws.emitJson(rejection('expired'));
  ws.emitJson(ack());
  expect(connector.ready?.expiresAt).toBe(310_000);
  await clock.tickAsync(1_000);
  for (let i = 0; i < 100 && ws.sent.length < 3; i++) await Bun.sleep(1);
  expect(getSessionToken).toHaveBeenCalledTimes(2);
  ws.emitJson(rejection('invalid_request', { exchangeId: '2' }));
  expect(connector.ready).toBeNull();
  expect(handle.status.state).toBe('stopped');
  handle.resume();
  handle.retry();
  await clock.tickAsync(30_000);
  expect(getSessionToken).toHaveBeenCalledTimes(2);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('stop retires an outstanding callback and old handles cannot mutate a new installation', async () => {
  const pending = deferred<ReturnType<typeof candidate>>();
  const connector = create();
  const callback = mock(() => pending.promise);
  const handle = connector.startRenewal(callback);
  const ws = await admit(connector);
  await clock.tickAsync(240_000);
  handle.resume();
  handle.resume();
  expect(callback).toHaveBeenCalledTimes(1);
  handle.stop();
  const next = connector.startRenewal(async () => candidate());
  handle.stop();
  handle.retry();
  handle.resume();
  pending.resolve(candidate());
  await clock.tickAsync(0);
  for (let i = 0; i < 100 && ws.sent.length < 2; i++) await Bun.sleep(1);
  expect(ws.sent).toHaveLength(2);
  expect(next.status.state).toBe('pending');
  expect(handle.status.state).toBe('stopped');
});

test('unclassified crypto failure is outcome-unknown without attaching or reacquiring authority', async () => {
  const connector = create();
  const callback = mock(async () => candidate());
  const handle = connector.startRenewal(callback);
  const ws = await admit(connector);
  spyOn(crypto.subtle, 'digest').mockRejectedValueOnce(
    new Error('raw crypto secret'),
  );
  await clock.tickAsync(240_000);
  expect(handle.status).toEqual({ state: 'denied', error: 'outcome_unknown' });
  expect(ws.sent).toHaveLength(1);
  expect(connector.authorization?.state).toBe('active');
  await clock.tickAsync(30_000);
  handle.resume();
  expect(callback).toHaveBeenCalledTimes(1);
  expect(ws.sent).toHaveLength(1);
});

test('candidate expiry retires a stalled digest immediately and fences its late result', async () => {
  const pending = deferred<ArrayBuffer>();
  const connector = create();
  let acquisitions = 0;
  const callback = mock(async () =>
    candidate({ expiresAt: ++acquisitions === 1 ? 252_000 : 900_000 }),
  );
  const handle = connector.startRenewal(callback);
  const ws = await admit(connector);
  spyOn(crypto.subtle, 'digest').mockImplementationOnce(() => pending.promise);
  await clock.tickAsync(240_000);
  await clock.tickAsync(2_000);
  expect(handle.status.state).toBe('backoff');
  expect(ws.sent).toHaveLength(1);
  await clock.tickAsync(1_000);
  for (let i = 0; i < 100 && ws.sent.length < 2; i++) await Bun.sleep(1);
  expect(callback).toHaveBeenCalledTimes(2);
  expect(ws.sent).toHaveLength(2);
  pending.resolve(new ArrayBuffer(32));
  await clock.tickAsync(0);
  expect(ws.sent).toHaveLength(2);
});

test('disconnect retires a digest and never automatically installs an owner on a replacement connection', async () => {
  const pending = deferred<ArrayBuffer>();
  const connector = create();
  const callback = mock(async () => candidate());
  const handle = connector.startRenewal(callback);
  const old = await admit(connector);
  const digest = spyOn(crypto.subtle, 'digest').mockImplementationOnce(
    () => pending.promise,
  );
  await clock.tickAsync(240_000);
  expect(digest).toHaveBeenCalledTimes(1);
  await connector.disconnect();
  const connection = connector.connect(SessionId('thread-1'));
  const ws = FakeWebSocket.instances.at(-1)!;
  ws.emitOpen();
  await waitForSent(ws);
  ws.emitJson(ready({ connectionId: 'connection-2' }));
  await connection;
  pending.resolve(new ArrayBuffer(32));
  old.emitJson(ack());
  await clock.tickAsync(20_000);
  expect(old.sent).toHaveLength(1);
  expect(ws.sent).toHaveLength(1);
  expect(callback).toHaveBeenCalledTimes(1);
  expect(handle.status.state).toBe('stopped');
  expect(connector.ready?.connectionId).toBe('connection-2');
});

test.each([
  () => candidate({ sessionId: 'wrong' }),
  () => candidate({ expiresAt: 250_000 }),
  () => candidate({ token: 'raw-secret' }),
  () => ({
    sessionId: 'thread-1',
    get token(): string {
      throw new Error('raw-secret');
    },
    expiresAt: 900_000,
  }),
])(
  'invalid callback candidates are outcome-unknown and never reacquired automatically',
  async (result) => {
    const connector = create();
    const callback = mock(async () => result());
    const handle = connector.startRenewal(callback);
    const ws = await admit(connector);
    await clock.tickAsync(240_000);
    expect(ws.sent).toHaveLength(1);
    expect(handle.status).toEqual({
      state: 'denied',
      error: 'outcome_unknown',
    });
    await clock.tickAsync(30_000);
    handle.resume();
    expect(callback).toHaveBeenCalledTimes(1);
  },
);

test('callback denial remains latched after stop/new callback; only explicit candidate retry renews', async () => {
  const connector = create();
  const handle = connector.startRenewal(async () => {
    throw new SessionTokenError('denied');
  });
  await admit(connector);
  await clock.tickAsync(240_000);
  handle.stop();
  const callback = mock(async () => candidate());
  const next = connector.startRenewal(callback);
  next.resume();
  await clock.tickAsync(1_000);
  expect(callback).not.toHaveBeenCalled();
  next.retry();
  await clock.tickAsync(0);
  expect(callback).toHaveBeenCalledTimes(1);
});

test('renewal does not acquire from a no-longer-open socket before the close event arrives', async () => {
  const connector = create();
  const callback = mock(async () => candidate());
  connector.startRenewal(callback);
  const ws = await admit(connector);
  ws.readyState = FakeWebSocket.CLOSING;
  await clock.tickAsync(240_000);
  expect(callback).not.toHaveBeenCalled();
  expect(ws.sent).toHaveLength(1);
});

test('disconnect retires an installation even before initial dialing', async () => {
  const connector = create();
  const callback = mock(async () => candidate());
  const handle = connector.startRenewal(callback);
  await connector.disconnect();
  expect(handle.status.state).toBe('stopped');
  const ws = await admit(connector);
  await clock.tickAsync(240_000);
  expect(callback).not.toHaveBeenCalled();
  expect(ws.sent).toHaveLength(1);
});

test('resume checks overdue ACK/retry deadlines immediately without acquiring again', async () => {
  const { connector, ws, getSessionToken, handle } = await firstReplacement();
  clock.setSystemTime(270_000);
  handle.resume();
  expect(ws.sent).toHaveLength(2);
  expect(getSessionToken).toHaveBeenCalledTimes(1);
  await clock.tickAsync(1_000);
  await waitForSent(ws, 3);
  clock.setSystemTime(320_000);
  handle.resume();
  expect(connector.authorization?.reason).toBe('expired');
  await clock.tickAsync(1_000);
  await waitForSent(ws, 4);
  ws.emitJson(ack());
  expect(connector.authorization?.state).toBe('active');
});

test('fresh identical acknowledged results back off without sending or looping, then a new candidate succeeds', async () => {
  let acquisitions = 0;
  const { connector, ws, getSessionToken, handle } = await firstReplacement(
    async () => {
      acquisitions++;
      return acquisitions <= 3
        ? candidate()
        : candidate({
            token: testGrant('replacement-grant-c'),
            expiresAt: 1_300_000,
          });
    },
  );
  ws.emitJson(ack());
  handle.subscribe(() => {
    handle.resume();
  });
  await clock.tickAsync(590_000);
  expect(handle.status.state).toBe('backoff');
  expect(ws.sent).toHaveLength(2);
  expect(getSessionToken).toHaveBeenCalledTimes(2);
  handle.resume();
  handle.resume();
  await clock.tickAsync(999);
  expect(getSessionToken).toHaveBeenCalledTimes(2);
  await clock.tickAsync(1);
  expect(getSessionToken).toHaveBeenCalledTimes(3);
  expect(ws.sent).toHaveLength(2);
  await clock.tickAsync(1_999);
  expect(getSessionToken).toHaveBeenCalledTimes(3);
  await clock.tickAsync(1);
  for (let i = 0; i < 100 && ws.sent.length < 3; i++) await Bun.sleep(1);
  expect(ws.sent).toHaveLength(3);
  const frame = JSON.parse(ws.sent.at(-1) as string);
  ws.emitJson(
    ack({
      replacementId: frame.replacementId,
      exchangeId: frame.exchangeId,
      expiresAt: 1_300_000,
      tokenGeneration: 3,
      bindingRevision: 3,
    }),
  );
  expect(handle.status.state).toBe('scheduled');
  expect(connector.ready?.expiresAt).toBe(1_300_000);
  expect(connector.authorization?.state).toBe('active');
  expect(FakeWebSocket.instances).toHaveLength(1);
  expect(clock.countTimers()).toBe(2);
});

test('retired B controls cannot affect a freshly acquired B after B to C to B', async () => {
  let acquisitions = 0;
  const { connector, ws, handle } = await firstReplacement(async () =>
    candidate({
      token:
        ++acquisitions === 2
          ? testGrant('candidate-c')
          : testGrant('candidate-b'),
    }),
  );
  const oldB = JSON.parse(ws.sent[1] as string);
  ws.emitJson(rejection('superseded'));
  await clock.tickAsync(1_000);
  for (let i = 0; i < 100 && ws.sent.length < 3; i++) await Bun.sleep(1);
  const c = JSON.parse(ws.sent.at(-1) as string);
  ws.emitJson(
    rejection('superseded', {
      replacementId: c.replacementId,
      exchangeId: c.exchangeId,
    }),
  );
  await clock.tickAsync(2_000);
  for (let i = 0; i < 100 && ws.sent.length < 4; i++) await Bun.sleep(1);
  expect(ws.sent).toHaveLength(4);
  const freshB = JSON.parse(ws.sent.at(-1) as string);
  expect([oldB.exchangeId, c.exchangeId, freshB.exchangeId]).toEqual([
    '1',
    '2',
    '3',
  ]);
  expect(freshB.replacementId).toBe(oldB.replacementId);
  ws.emitJson(
    rejection('denied', {
      replacementId: oldB.replacementId,
      exchangeId: oldB.exchangeId,
    }),
  );
  expect(handle.status.state).toBe('pending');
  expect(connector.ready?.expiresAt).toBe(310_000);
  ws.emitJson(
    ack({ exchangeId: freshB.exchangeId, replacementId: freshB.replacementId }),
  );
  expect(connector.ready?.expiresAt).toBe(900_000);
});

test('retired B ACK cannot install B from a fresh acquisition on the same connection', async () => {
  const { connector, ws } = await firstReplacement();
  const retiredB = JSON.parse(ws.sent[1] as string);
  ws.emitJson(rejection('superseded'));
  await clock.tickAsync(1_000);
  for (let i = 0; i < 100 && ws.sent.length < 3; i++) await Bun.sleep(1);
  const freshB = JSON.parse(ws.sent.at(-1) as string);
  expect(freshB.exchangeId).toBe('2');
  ws.emitJson(
    ack({
      exchangeId: retiredB.exchangeId,
      replacementId: retiredB.replacementId,
    }),
  );
  expect(connector.ready?.expiresAt).toBe(310_000);
  ws.emitJson(ack({ exchangeId: freshB.exchangeId }));
  expect(connector.ready?.expiresAt).toBe(900_000);
});

test('stop and reinstall on the same socket cannot deliver retired B denial to a new owner', async () => {
  const { connector, ws, handle } = await firstReplacement();
  const retiredB = JSON.parse(ws.sent[1] as string);
  handle.stop();
  const next = connector.startRenewal(async () => candidate());
  await clock.tickAsync(0);
  for (let i = 0; i < 100 && ws.sent.length < 3; i++) await Bun.sleep(1);
  const freshB = JSON.parse(ws.sent.at(-1) as string);
  expect(freshB.exchangeId).toBe('2');
  ws.emitJson(
    rejection('denied', {
      exchangeId: retiredB.exchangeId,
      replacementId: retiredB.replacementId,
    }),
  );
  expect(next.status.state).toBe('pending');
  expect(handle.status.state).toBe('stopped');
  expect(FakeWebSocket.instances).toHaveLength(1);
  ws.emitJson(rejection('denied', { exchangeId: freshB.exchangeId }));
  expect(next.status.state).toBe('denied');
  expect(connector.authorization?.state).toBe('active');
});

test('replacement hashing preserves exact Unicode and escaped lone-surrogate JSON identity', async () => {
  const sessionId = '雪\ud800';
  const connector = create({
    sessionId,
    sessionToken: {
      sessionId,
      token: testGrant('initial-grant'),
      expiresAt: 310_000,
    },
  });
  const callback = mock(async () => candidate({ sessionId }));
  connector.startRenewal(callback);
  const connection = connector.connect(SessionId(sessionId));
  const ws = FakeWebSocket.instances.at(-1)!;
  ws.emitOpen();
  await waitForSent(ws);
  ws.emitJson(ready({ sessionId }));
  await connection;
  await clock.tickAsync(240_000);
  for (let i = 0; i < 100 && ws.sent.length < 2; i++) await Bun.sleep(1);
  const expectedDigest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(
      JSON.stringify([
        ws.readyState === FakeWebSocket.OPEN ? 'connection-1' : '',
        sessionId,
        testGrant('replacement-grant'),
      ]),
    ),
  );
  const expectedReplacementId = btoa(
    String.fromCharCode(...new Uint8Array(expectedDigest)),
  )
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  expect(JSON.parse(ws.sent[1] as string).replacementId).toBe(
    expectedReplacementId,
  );
  expect(callback).toHaveBeenCalledWith({ operation: 'renew', sessionId });
});

test('result getters are snapshotted once and retirement during a getter cannot attach', async () => {
  const connector = create();
  let reads = 0;
  const handle = connector.startRenewal(async () => ({
    sessionId: 'thread-1',
    get token() {
      reads++;
      handle.stop();
      return testGrant('candidate-b');
    },
    expiresAt: 900_000,
  }));
  const ws = await admit(connector);
  await clock.tickAsync(240_000);
  await Bun.sleep(5);
  expect(reads).toBe(1);
  expect(ws.sent).toHaveLength(1);
  expect(handle.status.state).toBe('stopped');
});

test('ACK deadline starts at the actual send after a reentrant observer resumes a delayed clock', async () => {
  const connector = create();
  const handle = connector.startRenewal(async () => candidate());
  handle.subscribe((status) => {
    if (status.state === 'pending') {
      clock.setSystemTime(270_000);
      handle.resume();
    }
  });
  const ws = await admit(connector);
  await clock.tickAsync(240_000);
  for (let i = 0; i < 100 && ws.sent.length < 2; i++) await Bun.sleep(1);
  expect(ws.sent).toHaveLength(2);
  await clock.tickAsync(4_999);
  expect(ws.sent).toHaveLength(2);
});

test('reentrant status observation does not multiply workers or timers', async () => {
  const connector = create();
  const callback = mock(async () => candidate());
  const handle = connector.startRenewal(callback);
  handle.subscribe(() => {
    handle.resume();
  });
  const ws = await admit(connector);
  await clock.tickAsync(240_000);
  for (let i = 0; i < 100 && ws.sent.length < 2; i++) await Bun.sleep(1);
  expect(callback).toHaveBeenCalledTimes(1);
  expect(ws.sent).toHaveLength(2);
  expect(clock.countTimers()).toBe(2);
});

test('repeated ACK cycles keep bounded timers and the same socket', async () => {
  const connector = create();
  let generation = 1;
  const callback = mock(async () =>
    candidate({
      token: testGrant(`generation-${generation}`),
      expiresAt: Date.now() + 300_000,
    }),
  );
  const handle = connector.startRenewal(callback);
  const ws = await admit(connector);
  for (let cycle = 0; cycle < 25; cycle++) {
    const count = ws.sent.length;
    await clock.tickAsync(240_000);
    for (let i = 0; i < 100 && ws.sent.length === count; i++)
      await Bun.sleep(1);
    const frame = JSON.parse(ws.sent.at(-1) as string);
    expect(frame.exchangeId).toBe(String(cycle + 1));
    generation++;
    ws.emitJson(
      ack({
        exchangeId: frame.exchangeId,
        replacementId: frame.replacementId,
        expiresAt: Date.now() + 300_000,
        tokenGeneration: generation,
        bindingRevision: generation,
      }),
    );
    expect(handle.status.state).toBe('scheduled');
    expect(clock.countTimers()).toBe(2);
  }
  expect(callback).toHaveBeenCalledTimes(25);
  expect(FakeWebSocket.instances).toHaveLength(1);
  handle.stop();
  expect(clock.countTimers()).toBe(1);
});

test.each(
  [
    undefined,
    null,
    1,
    '',
    '0',
    '01',
    '+1',
    '-1',
    '1.0',
    '1e0',
    ' 1',
    '1 ',
    '1\n',
    '9007199254740992',
  ].flatMap((exchangeId) => [
    { kind: 'ack', exchangeId },
    { kind: 'rejection', exchangeId },
  ]),
)(
  'missing or malformed exchangeId fails closed without old-wire fallback: %j',
  async ({ kind, exchangeId }) => {
    const { connector, ws } = await firstReplacement();
    const frame =
      kind === 'ack'
        ? ack({ exchangeId })
        : rejection('temporary_failure', { exchangeId });
    ws.emitJson(frame);
    expect(connector.ready).toBeNull();
    expect(connector.authorization?.state).not.toBe('denied');
  },
);

test.each([
  'denied',
  'invalid_request',
  'superseded',
  'expired',
  'temporary_failure',
])(
  'old exchange rejection %s is inert while the current exchange remains actionable',
  async (code) => {
    const { connector, ws, handle, getSessionToken } = await firstReplacement();
    const retired = JSON.parse(ws.sent[1] as string);
    ws.emitJson(rejection('superseded'));
    await clock.tickAsync(1_000);
    for (let i = 0; i < 100 && ws.sent.length < 3; i++) await Bun.sleep(1);
    const fresh = JSON.parse(ws.sent.at(-1) as string);
    expect(fresh.exchangeId).toBe('2');
    ws.emitJson(
      rejection(code, {
        exchangeId: retired.exchangeId,
        replacementId: retired.replacementId,
      }),
    );
    expect(handle.status.state).toBe('pending');
    expect(connector.ready?.expiresAt).toBe(310_000);
    expect(getSessionToken).toHaveBeenCalledTimes(2);
    ws.emitJson(rejection(code, { exchangeId: fresh.exchangeId }));
    expect(handle.status.state).toBe(
      code === 'denied'
        ? 'denied'
        : code === 'invalid_request'
          ? 'stopped'
          : 'backoff',
    );
    expect(connector.authorization?.state).not.toBe('denied');
  },
);

test('installed-match ACK recovery echoes the current request exchange and preserves identical lost-ACK retries', async () => {
  const { connector, ws, getSessionToken } = await firstReplacement();
  const first = JSON.parse(ws.sent[1] as string);
  await clock.tickAsync(6_000);
  await waitForSent(ws, 3);
  const retry = JSON.parse(ws.sent[2] as string);
  expect(retry).toMatchObject({
    exchangeId: first.exchangeId,
    replacementId: first.replacementId,
    token: first.token,
  });
  expect(retry.proof).not.toBe(first.proof);
  ws.emitJson(ack({ exchangeId: '2' }));
  expect(connector.ready?.expiresAt).toBe(310_000);
  ws.emitJson(ack({ exchangeId: '1' }));
  expect(connector.ready?.expiresAt).toBe(900_000);
  expect(getSessionToken).toHaveBeenCalledTimes(1);
  expect(FakeWebSocket.instances).toHaveLength(1);
});

test('a digest reserves its exchange before retirement; same-socket reinstall cannot reuse it', async () => {
  const pending = deferred<ArrayBuffer>();
  const connector = create();
  const first = connector.startRenewal(async () => candidate());
  const ws = await admit(connector);
  spyOn(crypto.subtle, 'digest').mockImplementationOnce(() => pending.promise);
  await clock.tickAsync(240_000);
  expect(ws.sent).toHaveLength(1);
  first.stop();
  const next = connector.startRenewal(async () => candidate());
  await clock.tickAsync(0);
  for (let i = 0; i < 100 && ws.sent.length < 2; i++) await Bun.sleep(1);
  expect(JSON.parse(ws.sent[1] as string).exchangeId).toBe('2');
  pending.resolve(new ArrayBuffer(32));
  await clock.tickAsync(0);
  expect(ws.sent).toHaveLength(2);
  ws.emitJson(ack({ exchangeId: '1' }));
  expect(connector.ready?.expiresAt).toBe(310_000);
  ws.emitJson(ack({ exchangeId: '2' }));
  expect(connector.ready?.expiresAt).toBe(900_000);
  expect(next.status.state).toBe('scheduled');
});

test('clock rollback, expiry and resume cannot reset the connection exchange allocator', async () => {
  let acquisitions = 0;
  const { connector, ws, handle } = await firstReplacement(async () =>
    candidate({
      token:
        ++acquisitions === 1
          ? testGrant('candidate-b')
          : testGrant('candidate-c'),
      expiresAt: acquisitions === 1 ? 252_000 : 900_000,
    }),
  );
  await clock.tickAsync(2_000);
  expect(handle.status.state).toBe('backoff');
  const retired = JSON.parse(ws.sent[1] as string);
  clock.setSystemTime(200_000);
  handle.resume();
  handle.resume();
  expect(ws.sent).toHaveLength(2);
  await clock.tickAsync(53_000);
  for (let i = 0; i < 100 && ws.sent.length < 3; i++) await Bun.sleep(1);
  const current = JSON.parse(ws.sent.at(-1) as string);
  expect(current.exchangeId).toBe('2');
  ws.emitJson(
    ack({
      exchangeId: retired.exchangeId,
      replacementId: retired.replacementId,
    }),
  );
  expect(connector.ready?.expiresAt).toBe(310_000);
  ws.emitJson(
    ack({
      exchangeId: current.exchangeId,
      replacementId: current.replacementId,
    }),
  );
  expect(connector.ready?.expiresAt).toBe(900_000);
});

test('only a retired connection releases its allocator and no renewal owner is reused automatically', async () => {
  const {
    connector,
    ws: old,
    handle,
    getSessionToken,
  } = await firstReplacement();
  await connector.disconnect();
  expect(handle.status.state).toBe('stopped');
  const connected = connector.connect(SessionId('thread-1'));
  const ws = FakeWebSocket.instances.at(-1)!;
  ws.emitOpen();
  await waitForSent(ws);
  ws.emitJson(ready({ connectionId: 'connection-2' }));
  await connected;
  await clock.tickAsync(0);
  expect(ws.sent).toHaveLength(1);
  expect(getSessionToken).toHaveBeenCalledTimes(1);
  const fresh = mock(async () => candidate());
  connector.startRenewal(fresh);
  await clock.tickAsync(0);
  for (let i = 0; i < 100 && ws.sent.length < 2; i++) await Bun.sleep(1);
  const frame = JSON.parse(ws.sent[1] as string);
  expect(frame.exchangeId).toBe('1');
  expect(frame.connectionId).toBe('connection-2');
  old.emitJson(ack());
  old.emitJson(rejection('denied'));
  ws.emitJson(ack({ connectionId: 'connection-1', exchangeId: '0' }));
  expect(connector.ready?.expiresAt).toBe(310_000);
  ws.emitJson(
    ack({
      connectionId: 'connection-2',
      exchangeId: frame.exchangeId,
      replacementId: frame.replacementId,
    }),
  );
  expect(connector.ready?.expiresAt).toBe(900_000);
  expect(fresh).toHaveBeenCalledTimes(1);
  expect(FakeWebSocket.instances).toHaveLength(2);
});

test('old exchange controls cannot change candidate expiry state before a matching control or resume', async () => {
  const { connector, ws, handle } = await firstReplacement(async () =>
    candidate({ expiresAt: 252_000 }),
  );
  clock.setSystemTime(253_000);
  ws.emitJson(ack({ exchangeId: '2', expiresAt: 252_000 }));
  ws.emitJson(rejection('expired', { exchangeId: '2' }));
  expect(handle.status.state).toBe('pending');
  expect(connector.ready?.expiresAt).toBe(310_000);
  handle.resume();
  expect(handle.status.state).toBe('backoff');
});

test('acquiring clock rollback waits until due without multiplying workers', async () => {
  const connector = create();
  const callback = mock(async () => candidate());
  const handle = connector.startRenewal(callback);
  let rolledBack = false;
  handle.subscribe((status) => {
    if (status.state === 'acquiring' && !rolledBack) {
      rolledBack = true;
      clock.setSystemTime(249_500);
      handle.resume();
    }
  });
  const ws = await admit(connector);
  await clock.tickAsync(240_000);
  expect(callback).not.toHaveBeenCalled();
  expect(handle.status.state).toBe('scheduled');
  expect(clock.countTimers()).toBe(2);
  await clock.tickAsync(499);
  expect(callback).not.toHaveBeenCalled();
  await clock.tickAsync(1);
  for (let i = 0; i < 100 && ws.sent.length < 2; i++) await Bun.sleep(1);
  expect(callback).toHaveBeenCalledTimes(1);
  expect(ws.sent).toHaveLength(2);
});

test('pending retry clock rollback preserves due/correlation and actual-send ACK deadline', async () => {
  const { ws, handle, getSessionToken } = await firstReplacement();
  let rolledBack = false;
  handle.subscribe((status) => {
    if (status.state === 'pending' && !rolledBack) {
      rolledBack = true;
      clock.setSystemTime(255_500);
      handle.resume();
    }
  });
  await clock.tickAsync(6_000);
  expect(ws.sent).toHaveLength(2);
  await clock.tickAsync(499);
  expect(ws.sent).toHaveLength(2);
  await clock.tickAsync(1);
  await waitForSent(ws, 3);
  expect(ws.sent).toHaveLength(3);
  const first = JSON.parse(ws.sent[1] as string);
  const retry = JSON.parse(ws.sent[2] as string);
  expect(retry).toMatchObject({
    exchangeId: first.exchangeId,
    replacementId: first.replacementId,
    token: first.token,
  });
  expect(retry.proof).not.toBe(first.proof);
  expect(getSessionToken).toHaveBeenCalledTimes(1);
  await clock.tickAsync(4_999);
  expect(handle.status.state).toBe('pending');
  await clock.tickAsync(1);
  expect(handle.status.state).toBe('backoff');
});

test.each([undefined, {}, { subtle: {} }, { subtle: { digest: null } }])(
  'unavailable Web Crypto stops before backend acquisition: %j',
  async (cryptoValue) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto')!;
    const connector = create();
    const callback = mock(async () => candidate());
    const handle = connector.startRenewal(callback);
    const ws = await admit(connector);
    try {
      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        value: cryptoValue,
      });
      await clock.tickAsync(240_000);
      expect(handle.status).toEqual({
        state: 'stopped',
        error: 'invalid_request',
      });
      handle.resume();
      handle.retry();
      await clock.tickAsync(30_000);
      expect(callback).not.toHaveBeenCalled();
      expect(ws.sent).toHaveLength(1);
      expect(connector.ready?.expiresAt).toBe(310_000);
      expect(connector.authorization?.state).toBe('active');
      await clock.tickAsync(30_000);
      expect(connector.authorization?.reason).toBe('expired');
    } finally {
      Object.defineProperty(globalThis, 'crypto', descriptor);
    }
  },
);

test.each([false, true])(
  'explicit disconnect retires before stopped observer reconnects (nested disconnect %s)',
  async (nested) => {
    const { connector, ws, handle } = await firstReplacement();
    let reconnect: Promise<void> | undefined;
    handle.subscribe((status) => {
      if (status.state !== 'stopped') return;
      if (nested) void connector.disconnect();
      reconnect = connector.connect(SessionId('thread-1'));
    });
    await connector.disconnect();
    expect(FakeWebSocket.instances).toHaveLength(2);
    const next = FakeWebSocket.instances.at(-1)!;
    expect(next).not.toBe(ws);
    next.emitOpen();
    await waitForSent(next);
    next.emitJson(ready({ connectionId: 'connection-2' }));
    await reconnect;
    expect(connector.ready?.connectionId).toBe('connection-2');
    expect(next.closeCodes).toHaveLength(0);
  },
);

const incumbentDenial = {
  type: 'runtime.authorization',
  protocol: 'session-jwt-v2',
  connectionId: 'connection-1',
  state: 'denied',
  reason: 'denied',
};

test('incumbent denial commits pending outcomes and authorization before renewal observer disconnects', async () => {
  const { connector, ws, handle } = await firstReplacement();
  const pending = [
    connector.getHistory(SessionId('thread-1')),
    connector.process({
      ...buildEnvelope(MessageId('denied-chart')),
      sessionId: SessionId('thread-1'),
    }),
    connector.addAssistantMessageAcknowledged({
      message: 'pending',
      id: MessageId('denied-assistant'),
    }),
  ].map((promise) => promise.catch((error: unknown) => error));
  let observed: unknown;
  handle.subscribe((status) => {
    if (status.state !== 'denied') return;
    observed = connector.authorization;
    void connector.disconnect();
  });
  ws.emitJson(incumbentDenial);
  expect(observed).toEqual({ state: 'denied', reason: 'denied' });
  for (const result of pending)
    expect(await result).toMatchObject({ code: 'denied' });
});

test('authorization observer retirement suppresses stale renewal denial notification', async () => {
  const { connector, ws, handle } = await firstReplacement();
  const statuses = mock();
  handle.subscribe(statuses);
  connector.subscribeAuthorization((status) => {
    if (status.state === 'denied') handle.stop();
  });
  ws.emitJson(incumbentDenial);
  expect(statuses.mock.calls.map((call) => call[0].state)).toEqual(['stopped']);
  expect(handle.status.state).toBe('stopped');
});

test('active admission observer replacement leaves waiting renewal for the new attempt', async () => {
  const connector = create();
  const retiredCallback = mock(async () => candidate());
  const retired = connector.startRenewal(retiredCallback);
  const callback = mock(async () => candidate());
  let replacement: Promise<void> | undefined;
  let next: FakeWebSocket | undefined;
  let replaced = false;
  connector.subscribeAuthorization((status) => {
    if (status.state !== 'active' || replaced) return;
    replaced = true;
    void connector.disconnect();
    connector.startRenewal(callback);
    replacement = connector.connect(SessionId('thread-1'));
    next = FakeWebSocket.instances.at(-1)!;
    next.emitOpen();
    void waitForSent(next).then(() => {
      next!.emitJson(ready({ connectionId: 'connection-2' }));
    });
  });
  const original = connector.connect(SessionId('thread-1'));
  const originalSocket = FakeWebSocket.instances.at(-1)!;
  originalSocket.emitOpen();
  await waitForSent(originalSocket);
  originalSocket.emitJson(ready());
  await expect(original).rejects.toMatchObject({
    kind: 'cancelled',
    message: 'Cloud connection disconnected.',
  });
  expect(retired.status.state).toBe('stopped');
  expect(callback).not.toHaveBeenCalled();
  await replacement;
  await clock.tickAsync(240_000);
  for (let i = 0; i < 100 && next!.sent.length < 2; i++) await Bun.sleep(1);
  expect(retiredCallback).not.toHaveBeenCalled();
  expect(callback).toHaveBeenCalledTimes(1);
  expect(next!.sent).toHaveLength(2);
  expect(connector.ready?.connectionId).toBe('connection-2');
});

test('merged renewal ACK preserves an outstanding recovery read on the incumbent dial', async () => {
  const { connector, ws } = await firstReplacement();
  const pending = connector.getRecoverySnapshot(SessionId('thread-1'));
  const { id } = JSON.parse(ws.sent.at(-1) as string);
  ws.emitJson(ack());
  ws.emitJson({
    type: 'engine.recovery.response',
    sessionId: 'thread-1',
    requestId: id,
    entries: [],
    unknownAttempts: [{ inputId: MessageId('lost-input'), outcome: 'unknown' }],
  });
  expect(await pending).toEqual({
    entries: [],
    unknownAttempts: [{ inputId: MessageId('lost-input'), outcome: 'unknown' }],
  });
  expect(FakeWebSocket.instances).toHaveLength(1);
  expect(ws.sent.map((raw) => JSON.parse(raw as string).type)).toEqual([
    'runtime.authenticate',
    'runtime.token.replace',
    'client.recovery.get',
  ]);
});
