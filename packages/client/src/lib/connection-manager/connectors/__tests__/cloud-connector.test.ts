import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from 'bun:test';

import {
  AGENT_WIRE_VERSION,
  AgentEventMessage,
  type AgentInput,
  type SessionRecoverySnapshot,
  AssistantMessageResultMessage,
  decodeServerEnvelope,
  EngineErrorMessage,
  encodeEnvelope,
  HistoryResponseMessage,
  isErr,
  type MaelstromResponse,
  MaelstromResponseMessage,
  MessageId,
  RunId,
  SessionId,
} from '@maelstrom-co/protocol';
import FakeTimers from '@sinonjs/fake-timers';

import {
  connectorAttempt,
  CloudAdmissionError,
  CloudConnector,
  ConnectorError,
  ConnectionManager,
  type CloudVoiceEvent,
  prepareSessionToken,
  SessionTokenError,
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
  clock.uninstall();
  restore();
  if (originalLocation)
    Object.defineProperty(globalThis, 'location', originalLocation);
  else Reflect.deleteProperty(globalThis, 'location');
});
const token = () => ({
  sessionId: 'thread-1',
  token: testGrant('initial-grant'),
  expiresAt: Date.now() + 300_000,
});
function create(
  options: Partial<ConstructorParameters<typeof CloudConnector>[0]> = {},
) {
  const connector = new CloudConnector({
    url: 'wss://runtime.example/connect',
    sessionId: 'thread-1',
    sessionToken: token(),
    sessionHolder,
    ...options,
  });
  connectors.push(connector);
  return connector;
}
async function waitForSent(ws: FakeWebSocket, count = 1): Promise<void> {
  for (let attempt = 0; attempt < 1_000; attempt++) {
    if (ws.sent.length >= count) return;
    await Bun.sleep(1);
  }
  throw new Error('Timed out waiting for a WebSocket transmission.');
}
async function emitReadyAfterAuthentication(
  ws: FakeWebSocket,
  message: ReturnType<typeof ready>,
): Promise<void> {
  await waitForSent(ws);
  ws.emitJson(message);
}
function socket() {
  const ws = FakeWebSocket.instances.at(-1);
  if (!ws) throw new Error('No socket');
  return ws;
}
const ready = (overrides: Record<string, unknown> = {}) => ({
  type: 'runtime.ready' as const,
  protocol: 'session-jwt-v2' as const,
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

const request = (id = 'chart-1') => ({
  ...buildEnvelope(MessageId(id)),
  sessionId: SessionId('thread-1'),
});
const response = (id: string): MaelstromResponse => ({
  type: 'maelstrom_response',
  requestId: MessageId(id),
  userMessage: 'done',
  rationale: '',
  executionPlan: [],
  layout: { type: 'grid', positions: [] },
});
const input = (): AgentInput => ({
  type: 'utterance',
  version: AGENT_WIRE_VERSION,
  inputId: MessageId('input-1'),
  text: 'show me',
  source: 'text',
  chart: request().request,
});
async function admit(connector: CloudConnector = create()) {
  const pending = connector.connect(SessionId('thread-1'));
  socket().emitOpen();
  await waitForSent(socket());
  await emitReadyAfterAuthentication(socket(), ready());
  await pending;
  return connector;
}
test('Cloud preparation opens before token settlement and adopts an already-open socket once', async () => {
  let resolveToken!: (value: ReturnType<typeof token>) => void;
  const pendingToken = new Promise<ReturnType<typeof token>>((resolve) => {
    resolveToken = resolve;
  });
  const preparing = CloudConnector.prepare({
    sessionHolder,
    url: 'wss://runtime.example/connect',
    sessionId: 'thread-1',
    sessionToken: pendingToken,
  });
  expect(FakeWebSocket.instances).toHaveLength(1);
  const provisional = socket();
  provisional.emitOpen();
  resolveToken(token());
  const connector = await preparing;
  connectors.push(connector);
  const connecting = connector.connect(SessionId('thread-1'));
  await waitForSent(provisional);
  expect(FakeWebSocket.instances).toHaveLength(1);
  expect(provisional.sent).toHaveLength(1);
  expect(JSON.parse(provisional.sent[0] as string)).toMatchObject({
    type: 'runtime.authenticate',
    sessionId: 'thread-1',
    token: testGrant('initial-grant'),
  });
  await emitReadyAfterAuthentication(provisional, ready());
  await connecting;
  expect(provisional.sent).toHaveLength(1);
});

test('Cloud preparation retains its provisional timeout after token settlement until adoption', async () => {
  const connector = await CloudConnector.prepare({
    sessionHolder,
    url: 'wss://runtime.example/connect',
    sessionId: 'thread-1',
    sessionToken: Promise.resolve(token()),
  });
  connectors.push(connector);
  const provisional = socket();
  await clock.tickAsync(5_000);
  expect(provisional.readyState).toBe(FakeWebSocket.CLOSED);
  const connecting = connector.connect(SessionId('thread-1'));
  expect(FakeWebSocket.instances).toHaveLength(2);
  const fallback = socket();
  fallback.emitOpen();
  await waitForSent(fallback);
  await emitReadyAfterAuthentication(fallback, ready());
  await connecting;
});

test('Cloud preparation also adopts a connecting socket when the token settles first', async () => {
  const connector = await CloudConnector.prepare({
    sessionHolder,
    url: 'wss://runtime.example/connect',
    sessionId: 'thread-1',
    sessionToken: Promise.resolve(token()),
  });
  connectors.push(connector);
  const provisional = socket();
  const connecting = connector.connect(SessionId('thread-1'));
  expect(FakeWebSocket.instances).toHaveLength(1);
  expect(provisional.sent).toHaveLength(0);
  provisional.emitOpen();
  await waitForSent(provisional);
  expect(provisional.sent).toHaveLength(1);
  await emitReadyAfterAuthentication(provisional, ready());
  await connecting;
  expect(provisional.sent).toHaveLength(1);
});

test('Cloud preparation closes timed-out provisional sockets and falls back without reacquiring authority', async () => {
  let resolveToken!: (value: ReturnType<typeof token>) => void;
  const pendingToken = new Promise<ReturnType<typeof token>>((resolve) => {
    resolveToken = resolve;
  });
  const preparing = CloudConnector.prepare({
    sessionHolder,
    url: 'wss://runtime.example/connect',
    sessionId: 'thread-1',
    sessionToken: pendingToken,
  });
  const provisional = socket();
  await clock.tickAsync(5_000);
  expect(provisional.readyState).toBe(FakeWebSocket.CLOSED);
  resolveToken(token());
  const connector = await preparing;
  connectors.push(connector);
  const connecting = connector.connect(SessionId('thread-1'));
  expect(FakeWebSocket.instances).toHaveLength(2);
  const fallback = socket();
  fallback.emitOpen();
  await waitForSent(fallback);
  expect(fallback.sent).toHaveLength(1);
  await emitReadyAfterAuthentication(
    fallback,
    ready({ expiresAt: token().expiresAt }),
  );
  await connecting;
});

test('Cloud preparation cancellation after token settlement closes and fences the provisional socket', async () => {
  const controller = new AbortController();
  const connector = await CloudConnector.prepare({
    sessionHolder,
    url: 'wss://runtime.example/connect',
    sessionId: 'thread-1',
    sessionToken: Promise.resolve(token()),
    signal: controller.signal,
  });
  connectors.push(connector);
  const provisional = socket();
  controller.abort();
  expect(provisional.readyState).toBe(FakeWebSocket.CLOSED);
  await expect(connector.connect(SessionId('thread-1'))).rejects.toMatchObject({
    message: 'Cloud preparation cancelled.',
  });
  await expect(connector.connect(SessionId('thread-1'))).rejects.toMatchObject({
    message: 'Cloud preparation cancelled.',
  });
  await connector.disconnect();
  await expect(connector.connect(SessionId('thread-1'))).rejects.toMatchObject({
    message: 'Cloud preparation cancelled.',
  });
  expect(FakeWebSocket.instances).toHaveLength(1);
});

test('Cloud preparation abort remains terminal through disconnect before first connect', async () => {
  const controller = new AbortController();
  const connector = await CloudConnector.prepare({
    sessionHolder,
    url: 'wss://runtime.example/connect',
    sessionId: 'thread-1',
    sessionToken: Promise.resolve(token()),
    signal: controller.signal,
  });
  connectors.push(connector);
  const provisional = socket();
  controller.abort();
  await connector.disconnect();
  expect(provisional.readyState).toBe(FakeWebSocket.CLOSED);
  await expect(connector.connect(SessionId('thread-1'))).rejects.toMatchObject({
    message: 'Cloud preparation cancelled.',
  });
  expect(FakeWebSocket.instances).toHaveLength(1);
});

test('Cloud preparation cancellation and token failure close the provisional socket', async () => {
  const controller = new AbortController();
  let resolveToken!: (value: ReturnType<typeof token>) => void;
  const pendingToken = new Promise<ReturnType<typeof token>>((resolve) => {
    resolveToken = resolve;
  });
  const preparing = CloudConnector.prepare({
    sessionHolder,
    url: 'wss://runtime.example/connect',
    sessionId: 'thread-1',
    sessionToken: pendingToken,
    signal: controller.signal,
  });
  const provisional = socket();
  controller.abort();
  await expect(preparing).rejects.toMatchObject({
    message: 'Cloud preparation cancelled.',
  });
  expect(provisional.readyState).toBe(FakeWebSocket.CLOSED);
  resolveToken(token());

  const rejected = CloudConnector.prepare({
    sessionHolder,
    url: 'wss://runtime.example/connect',
    sessionId: 'thread-1',
    sessionToken: Promise.reject(new Error('private token failure')),
  });
  const failedSocket = socket();
  await expect(rejected).rejects.toMatchObject({
    code: 'outcome_unknown',
    message: 'Session operation outcome unknown.',
  });
  expect(failedSocket.readyState).toBe(FakeWebSocket.CLOSED);

  const expired = CloudConnector.prepare({
    sessionHolder,
    url: 'wss://runtime.example/connect',
    sessionId: 'thread-1',
    sessionToken: Promise.resolve({ ...token(), expiresAt: Date.now() }),
  });
  const expiredSocket = socket();
  await expect(expired).rejects.toMatchObject({ code: 'invalid_request' });
  expect(expiredSocket.readyState).toBe(FakeWebSocket.CLOSED);
});

test('Cloud preparation observes token rejection before pre-abort and WebSocket-construction failures', async () => {
  const controller = new AbortController();
  controller.abort();
  let rejectPreAborted!: (error: Error) => void;
  const preAbortedToken = new Promise<ReturnType<typeof token>>((_, reject) => {
    rejectPreAborted = reject;
  });
  await expect(
    CloudConnector.prepare({
      sessionHolder,
      url: 'wss://runtime.example/connect',
      sessionId: 'thread-1',
      sessionToken: preAbortedToken,
      signal: controller.signal,
    }),
  ).rejects.toMatchObject({ code: 'invalid_request' });
  rejectPreAborted(new Error('pre-aborted secret'));
  await Promise.resolve();

  const originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = class extends FakeWebSocket {
    constructor(url: string) {
      super(url);
      throw new Error('socket constructor secret');
    }
  } as unknown as typeof WebSocket;
  let rejectAfterSocketFailure!: (error: Error) => void;
  const socketFailureToken = new Promise<ReturnType<typeof token>>(
    (_, reject) => {
      rejectAfterSocketFailure = reject;
    },
  );
  try {
    await expect(
      CloudConnector.prepare({
        sessionHolder,
        url: 'wss://runtime.example/connect',
        sessionId: 'thread-1',
        sessionToken: socketFailureToken,
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  } finally {
    globalThis.WebSocket = originalWebSocket;
  }
  rejectAfterSocketFailure(new Error('socket-failure secret'));
  await Promise.resolve();
});

test('Cloud preparation sanitizes rejected token promises to bounded lifecycle outcomes', async () => {
  const unknown = CloudConnector.prepare({
    sessionHolder,
    url: 'wss://runtime.example/connect',
    sessionId: 'thread-1',
    sessionToken: Promise.reject(
      new ConnectorError('transport', 'untrusted connector message'),
    ),
  });
  const unknownError = await unknown.catch((error: unknown) => error);
  expect(unknownError).toBeInstanceOf(SessionTokenError);
  expect(unknownError).toMatchObject({
    code: 'outcome_unknown',
    message: 'Session operation outcome unknown.',
  });
  expect((unknownError as Error).cause).toBeUndefined();

  const known = CloudConnector.prepare({
    sessionHolder,
    url: 'wss://runtime.example/connect',
    sessionId: 'thread-1',
    sessionToken: Promise.reject({ code: 'denied', message: 'private detail' }),
  });
  const knownError = await known.catch((error: unknown) => error);
  expect(knownError).toBeInstanceOf(SessionTokenError);
  expect(knownError).toMatchObject({
    code: 'denied',
    message: 'Session access denied.',
  });
  expect((knownError as Error).message).not.toContain('private detail');
});

test('retiring a prepared Cloud connector closes its socket and prevents a stale connect', async () => {
  const connector = await CloudConnector.prepare({
    sessionHolder,
    url: 'wss://runtime.example/connect',
    sessionId: 'thread-1',
    sessionToken: Promise.resolve(token()),
  });
  connectors.push(connector);
  const provisional = socket();
  connector.retireSession('thread-1');
  await Promise.resolve();
  await expect(connector.connect(SessionId('thread-1'))).rejects.toMatchObject({
    message: 'Session installation retired.',
  });
  expect(provisional.readyState).toBe(FakeWebSocket.CLOSED);
});

test('Cloud voice uses only the admitted socket, correlates SDP, and drops stale or malformed events', async () => {
  const connector = await admit();
  const ws = socket();
  const events: unknown[] = [];
  connector.subscribeVoice((event) => events.push(event));
  connector.activateVoice('attempt-1');
  expect(JSON.parse(ws.sent.at(-1) as string)).toEqual({
    type: 'runtime.voice.activate',
    connectionId: 'connection-1',
    attemptId: 'attempt-1',
  });
  const answer = connector.sendVoiceOffer('attempt-1', 'v=0\\r\\n');
  const offer = JSON.parse(ws.sent.at(-1) as string);
  expect(offer).toMatchObject({
    type: 'runtime.voice.sdp.offer',
    connectionId: 'connection-1',
    attemptId: 'attempt-1',
    sdp: 'v=0\\r\\n',
  });
  ws.emitJson({
    type: 'runtime.voice.sdp.answer',
    connectionId: 'connection-1',
    attemptId: 'attempt-1',
    requestId: 'unknown-request',
    sdp: 'unmatched',
  });
  ws.emitJson({
    type: 'runtime.voice.sdp.answer',
    connectionId: 'old-connection',
    attemptId: 'attempt-1',
    requestId: offer.requestId,
    sdp: 'stale',
  });
  expect(events).toHaveLength(0);
  ws.emitJson({
    type: 'runtime.voice.sdp.answer',
    connectionId: 'connection-1',
    attemptId: 'attempt-1',
    requestId: offer.requestId,
    sdp: 'v=answer\\r\\n',
  });
  expect(await answer).toBe('v=answer\\r\\n');
  ws.emitJson({
    type: 'runtime.voice.sdp.answer',
    connectionId: 'connection-1',
    attemptId: 'attempt-1',
    requestId: offer.requestId,
    sdp: 'duplicate',
  });
  expect(events).toHaveLength(1);
  const toolCall = {
    type: 'runtime.voice.tool_call',
    connectionId: 'connection-1',
    attemptId: 'attempt-1',
    invocationId: 'invoke',
    callId: 'call',
    name: 'submit_intent',
    argumentsJson: '{"intent":"show labs"}',
  };
  ws.emitJson(toolCall);
  ws.emitJson(toolCall);
  expect(events).toHaveLength(2);
  ws.emitJson({
    type: 'runtime.voice.output_started',
    connectionId: 'connection-1',
    attemptId: 'attempt-1',
    outputId: 'response-2',
    afterInterruptionId: 'interrupt-1',
  });
  expect(events.at(-1)).toMatchObject({
    type: 'runtime.voice.output_started',
    outputId: 'response-2',
    afterInterruptionId: 'interrupt-1',
  });
  connector.completeVoiceTool('attempt-1', 'invoke', {
    status: 'applied',
    summary: 'settled',
    extra: 'do not forward',
  } as { status: 'applied'; summary: string });
  expect(JSON.parse(ws.sent.at(-1) as string)).toEqual({
    type: 'runtime.voice.tool_result',
    attemptId: 'attempt-1',
    invocationId: 'invoke',
    result: { status: 'applied', summary: 'settled' },
    connectionId: 'connection-1',
  });
  connector.completeVoiceTool('attempt-1', 'invoke', {
    status: 'unknown',
    summary: '🙂'.repeat(512),
  });
  expect(JSON.parse(ws.sent.at(-1) as string).result.summary).toBe(
    '🙂'.repeat(512),
  );
  expect(() =>
    connector.completeVoiceTool('attempt-1', 'invoke', {
      status: 'unknown',
      summary: '🙂'.repeat(513),
    }),
  ).toThrow('Invalid session admission');
  await connector.disconnect();
});
test('Cloud voice drops a late SDP answer after the bounded exchange timeout', async () => {
  const connector = await admit();
  const events: CloudVoiceEvent[] = [];
  connector.subscribeVoice((event) => events.push(event));
  connector.activateVoice('attempt-timeout');
  const pending = connector
    .sendVoiceOffer('attempt-timeout', 'offer-sdp')
    .catch((error: unknown) => error);
  const offer = JSON.parse(socket().sent.at(-1) as string);
  await clock.tickAsync(30_000);
  expect(await pending).toBeInstanceOf(Error);
  socket().emitJson({
    type: 'runtime.voice.sdp.answer',
    connectionId: 'connection-1',
    attemptId: 'attempt-timeout',
    requestId: offer.requestId,
    sdp: 'late-answer',
  });
  expect(events).toEqual([]);
});
test('Cloud voice attempt identity cannot overlap or be reused, and terminal transitions settle SDP immediately', async () => {
  const connector = await admit();
  const ws = socket();
  const events: CloudVoiceEvent[] = [];
  connector.subscribeVoice((event) => events.push(event));
  connector.activateVoice('attempt-1');
  expect(() => connector.activateVoice('attempt-2')).toThrow('already active');
  const pending = connector
    .sendVoiceOffer('attempt-1', 'offer-sdp')
    .catch((error: unknown) => error);
  connector.stopVoice('attempt-1');
  expect(await pending).toBeInstanceOf(Error);
  expect(events).toEqual([
    {
      type: 'runtime.voice.closed',
      connectionId: 'connection-1',
      attemptId: 'attempt-1',
      reason: 'stopped',
    },
  ]);
  expect(() => connector.activateVoice('attempt-1')).toThrow();
  ws.emitJson({
    type: 'runtime.voice.sdp.answer',
    connectionId: 'connection-1',
    attemptId: 'attempt-1',
    requestId: 'late',
    sdp: 'late',
  });
  expect(events).toHaveLength(1);
  connector.activateVoice('attempt-2');
  const next = connector
    .sendVoiceOffer('attempt-2', 'offer-sdp')
    .catch((error: unknown) => error);
  ws.emitJson({
    type: 'runtime.voice.closed',
    connectionId: 'connection-1',
    attemptId: 'attempt-2',
    reason: 'revoked',
  });
  expect(await next).toBeInstanceOf(Error);
  expect(events.at(-1)).toEqual({
    type: 'runtime.voice.closed',
    connectionId: 'connection-1',
    attemptId: 'attempt-2',
    reason: 'revoked',
  });
});
test('Cloud authorization loss notifies the voice adapter and rejects its pending SDP exchange', async () => {
  const connector = await admit();
  const events: CloudVoiceEvent[] = [];
  connector.subscribeVoice((event) => events.push(event));
  connector.activateVoice('attempt-auth');
  const pending = connector
    .sendVoiceOffer('attempt-auth', 'offer-sdp')
    .catch((error: unknown) => error);
  socket().emitJson(authorization('paused', 'authority_stale'));
  expect(await pending).toBeInstanceOf(Error);
  expect(events).toEqual([
    {
      type: 'runtime.voice.closed',
      connectionId: 'connection-1',
      attemptId: 'attempt-auth',
      reason: 'failed',
    },
  ]);
  socket().emitJson({
    type: 'runtime.voice.tool_call',
    connectionId: 'connection-1',
    attemptId: 'attempt-auth',
    invocationId: 'stale',
    callId: 'call',
    name: 'submit_intent',
    argumentsJson: '{"intent":"do not run"}',
  });
  expect(events).toHaveLength(1);
});
test('Cloud voice stop retires local ownership even when WebSocket send throws', async () => {
  const connector = await admit();
  const ws = socket();
  connector.activateVoice('attempt-send-failure');
  const send = ws.send.bind(ws);
  ws.send = () => {
    throw new Error('socket send failed');
  };
  expect(() => connector.stopVoice('attempt-send-failure')).toThrow(
    'Cloud send failed',
  );
  ws.send = send;
  expect(() => connector.activateVoice('attempt-next')).not.toThrow();
});

test('Cloud voice invocation exhaustion terminates rather than silently dropping the 257th unique call', async () => {
  const connector = await admit();
  const events: CloudVoiceEvent[] = [];
  connector.subscribeVoice((event) => events.push(event));
  connector.activateVoice('attempt-cap');
  for (let index = 0; index < 257; index++) {
    socket().emitJson({
      type: 'runtime.voice.tool_call',
      connectionId: 'connection-1',
      attemptId: 'attempt-cap',
      invocationId: `invocation-${index}`,
      callId: `call-${index}`,
      name: 'submit_intent',
      argumentsJson: '{"intent":"x"}',
    });
  }
  expect(
    events.filter((event) => event.type === 'runtime.voice.tool_call'),
  ).toHaveLength(256);
  expect(events.at(-1)).toEqual({
    type: 'runtime.voice.closed',
    connectionId: 'connection-1',
    attemptId: 'attempt-cap',
    reason: 'failed',
  });
  expect(() =>
    connector.completeVoiceTool('attempt-cap', 'invocation-0', {
      status: 'applied',
      summary: 'x',
    }),
  ).toThrow('not active');
});
test('Cloud voice preserves the complete runtime.ready connection ID bound', async () => {
  const connectionId = 'é'.repeat(128);
  const connector = create();
  const pending = connector.connect(SessionId('thread-1'));
  socket().emitOpen();
  await emitReadyAfterAuthentication(socket(), ready({ connectionId }));
  await pending;
  const events: CloudVoiceEvent[] = [];
  connector.subscribeVoice((event) => events.push(event));
  connector.activateVoice('wide-connection');
  socket().emitJson({
    type: 'runtime.voice.ready',
    connectionId,
    attemptId: 'wide-connection',
  });
  expect(events).toEqual([
    { type: 'runtime.voice.ready', connectionId, attemptId: 'wide-connection' },
  ]);
});
function emit(frame: Parameters<typeof encodeEnvelope>[0], ws = socket()) {
  ws.onmessage?.({ data: encodeEnvelope(frame) });
}

test('explicit retirement fences reentrant renewal observers before any late chart frame', async () => {
  const connector = await admit();
  const renewal = connector.startRenewal(async () => token());
  const before = socket().sent.length;
  renewal.subscribe((status) => {
    if (status.state === 'stopped')
      void connector.process(request('retired')).catch(() => {});
  });
  connector.retireSession('thread-1');
  expect(socket().sent.length).toBe(before);
  await expect(connector.connect(SessionId('thread-1'))).rejects.toThrow();
});
test('close retirement preserves independent attempt observers and rejects recovery before deferred teardown', async () => {
  const connector = await admit();
  const attempt = connector[connectorAttempt](SessionId('thread-1'));
  const renewal = connector.startRenewal(async () => token());
  const order: string[] = [];
  const observer = mock(() => {
    order.push('attempt');
  });
  attempt.subscribe(observer);
  attempt.subscribe(observer);
  renewal.subscribe((status) => {
    if (status.state === 'stopped') order.push('renewal');
  });
  const pendingRecovery = connector.getRecoverySnapshot(SessionId('thread-1'));
  const pendingOutcome = pendingRecovery.catch((error: unknown) => error);
  const before = socket().sent.length;
  connector.retireSession('thread-1');
  const lateRecovery = connector.getRecoverySnapshot(SessionId('thread-1'));
  expect(socket().sent.length).toBe(before);
  await expect(lateRecovery).rejects.toThrow();
  expect(await pendingOutcome).toBeInstanceOf(Error);
  expect(observer).toHaveBeenCalledTimes(2);
  expect(order).toEqual(['attempt', 'attempt', 'renewal']);
  const lateObserver = mock(() => {});
  attempt.subscribe(lateObserver);
  expect(lateObserver).toHaveBeenCalledTimes(1);
  await expect(connector.connect(SessionId('thread-1'))).rejects.toThrow();
});
const authorization = (
  state: string,
  reason: string,
  connectionId = 'connection-1',
) => ({
  type: 'runtime.authorization',
  protocol: 'session-jwt-v2',
  connectionId,
  state,
  reason,
});
const agentFrame = () =>
  AgentEventMessage({
    sessionId: SessionId('thread-1'),
    event: {
      type: 'message',
      version: AGENT_WIRE_VERSION,
      runId: RunId('run-1'),
      turnId: 'turn-1',
      delta: 'hi',
    },
  });

describe('CloudConnector admission boundary regressions', () => {
  test('snapshots chart identity once and ignores caller top-level toJSON', async () => {
    const connector = await admit();
    let sessionReads = 0;
    let idReads = 0;
    const toJSON = mock(() => ({ ...request('forged'), sessionId: 'wrong' }));
    const pending = connector.process({
      ...request(),
      get sessionId() {
        return SessionId(++sessionReads === 1 ? 'thread-1' : 'wrong');
      },
      get id() {
        return MessageId(++idReads === 1 ? 'captured' : 'changed');
      },
      ...{ toJSON },
    });
    expect(sessionReads).toBe(1);
    expect(idReads).toBe(1);
    expect(toJSON).not.toHaveBeenCalled();
    expect(JSON.parse(socket().sent.at(-1) as string)).toMatchObject({
      sessionId: 'thread-1',
      id: 'captured',
      type: 'chart_request',
    });
    emit(
      MaelstromResponseMessage({
        requestId: MessageId('captured'),
        response: response('captured'),
      }),
    );
    expect(await pending).toEqual(response('captured'));
    const sent = socket().sent.length;
    await expect(
      connector.process({ ...request(), sessionId: SessionId('wrong') }),
    ).rejects.toBeDefined();
    expect(socket().sent).toHaveLength(sent);
  });

  test.each(['pause', 'retire'] as const)(
    'rechecks authority and socket ownership after nested chart serialization can %s them',
    async (action) => {
      const connector = await admit();
      const chart = request();
      const payload = chart.request;
      chart.request = {
        ...payload,
        ...{
          toJSON() {
            if (action === 'pause')
              socket().emitJson(authorization('paused', 'authority_stale'));
            else void connector.disconnect();
            return payload;
          },
        },
      };
      await expect(connector.process(chart)).rejects.toBeDefined();
      expect(socket().sent).toHaveLength(1);
    },
  );

  test.each(['inserted', 'deduped'] as const)(
    'uses the captured assistant ID for a %s receipt',
    async (outcome) => {
      const connector = await admit();
      let reads = 0;
      const pending = connector.addAssistantMessageAcknowledged({
        get id() {
          return MessageId(
            ++reads === 1 ? 'captured-assistant' : 'changed-assistant',
          );
        },
        message: 'hello',
      });
      const frame = JSON.parse(socket().sent.at(-1) as string);
      expect(reads).toBe(1);
      expect(frame.id).toBe('captured-assistant');
      emit(
        AssistantMessageResultMessage({
          requestId: MessageId(frame.id),
          sessionId: SessionId('thread-1'),
          outcome,
        }),
      );
      expect(await pending).toBe(outcome);
      expect(socket().sent).toHaveLength(2);
    },
  );

  test.each(['initial', 'reactivation'] as const)(
    'expires active authority between observers during %s publication',
    async (path) => {
      const connector = create();
      if (path === 'reactivation') {
        await admit(connector);
        socket().emitJson(authorization('paused', 'authority_stale'));
      }
      connector.subscribeAuthorization((state) => {
        if (state.state === 'active') clock.setSystemTime(310_001);
      });
      const observed: string[] = [];
      connector.subscribeAuthorization((state) => {
        observed.push(`${state.state}:${state.reason}`);
      });
      if (path === 'initial') await admit(connector);
      else socket().emitJson(authorization('active', 'valid'));
      expect(observed).toEqual(['paused:expired']);
      expect(connector.authorization).toEqual({
        state: 'paused',
        reason: 'expired',
      });
      expect(socket().readyState).toBe(FakeWebSocket.OPEN);
      const sent = socket().sent.length;
      await expect(connector.process(request())).rejects.toMatchObject({
        message: 'Session authority expired.',
      });
      expect(socket().sent).toHaveLength(sent);
    },
  );

  test.each(['late', 'timely', 'expired'] as const)(
    'classifies a %s throwing bootstrap parse against current authority and deadline',
    async (path) => {
      const connector = create();
      const monotonic = spyOn(performance, 'now').mockReturnValue(0);
      const pending = connector.connect(SessionId('thread-1'));
      socket().emitOpen();
      const parse = spyOn(JSON, 'parse').mockImplementation(() => {
        if (path === 'late') monotonic.mockReturnValue(15_001);
        if (path === 'expired') clock.setSystemTime(310_001);
        throw new SyntaxError('Malformed');
      });
      try {
        socket().onmessage?.({ data: '{' });
      } finally {
        parse.mockRestore();
        monotonic.mockRestore();
      }
      await expect(pending).rejects.toMatchObject(
        path === 'expired'
          ? { message: 'Session authority expired.', retryable: false }
          : {
              code: path === 'late' ? 'bootstrap_timeout' : 'invalid_request',
              retryable: path === 'late',
            },
      );
      if (path === 'late') await admit(connector);
      else
        await expect(
          connector.connect(SessionId('thread-1')),
        ).rejects.toBeDefined();
    },
  );

  test.each(
    (['invalid', 'rejection', 'ready'] as const).flatMap((frame) =>
      (['late', 'timely', 'expired'] as const).map((path) => ({ frame, path })),
    ),
  )(
    'rechecks authority and deadline after $path bootstrap validation of $frame',
    async ({ frame, path }) => {
      const connector = create();
      const monotonic = spyOn(performance, 'now').mockReturnValue(0);
      const pending = connector.connect(SessionId('thread-1'));
      socket().emitOpen();
      await waitForSent(socket());
      const data =
        frame === 'ready'
          ? ready()
          : frame === 'rejection'
            ? {
                type: 'runtime.admission.rejected',
                protocol: 'session-jwt-v2',
                code: 'session_occupied',
              }
            : { type: 'invalid' };
      const originalKeys = Object.keys;
      let validationCalls = 0;
      const keys = spyOn(Object, 'keys').mockImplementation((value: object) => {
        if ((value as { type?: unknown }).type === data.type) {
          validationCalls++;
          if (path === 'late') monotonic.mockReturnValue(15_001);
          if (path === 'expired') clock.setSystemTime(310_001);
        }
        return originalKeys(value);
      });
      try {
        socket().emitJson(data);
      } finally {
        keys.mockRestore();
        monotonic.mockRestore();
      }
      expect(validationCalls).toBeGreaterThan(0);
      if (frame === 'ready' && path === 'timely') {
        await pending;
        expect(connector.ready?.connectionId).toBe('connection-1');
      } else {
        await expect(pending).rejects.toMatchObject(
          path === 'expired'
            ? { message: 'Session authority expired.', retryable: false }
            : {
                code:
                  path === 'late'
                    ? 'bootstrap_timeout'
                    : frame === 'rejection'
                      ? 'session_occupied'
                      : 'invalid_request',
                retryable: path === 'late',
              },
        );
        if (path === 'late') await admit(connector);
        else
          await expect(
            connector.connect(SessionId('thread-1')),
          ).rejects.toBeDefined();
      }
    },
  );

  test('preserves sanitized occupancy error across the ready/subscription gap', async () => {
    const connector = create();
    const manager = new ConnectionManager(connector, {
      sessionId: SessionId('thread-1'),
      initialDelayMs: 10,
      maxRetries: 3,
    });
    const closed = mock(() => {});
    manager.events.on('circuit_closed', closed);
    try {
      const result = manager.connect().catch((error: unknown) => error);
      socket().emitOpen();
      await emitReadyAfterAuthentication(socket(), ready());
      socket().emitClose(4409, 'untrusted reason');
      const error = await result;
      expect(error).toBeInstanceOf(CloudAdmissionError);
      expect(error).toMatchObject({
        code: 'session_occupied',
        retryable: false,
        message: 'Session connection is occupied.',
      });
      expect(closed).not.toHaveBeenCalled();
      expect(error).toBe(manager.store.state.connectionError);
      await clock.tickAsync(120_000);
      expect(FakeWebSocket.instances).toHaveLength(1);
    } finally {
      await manager.dispose();
    }
  });
});

describe('CloudConnector routing', () => {
  test('advertises its admitted Cloud voice channel', () => {
    const connector = create();
    expect(connector.capabilities.voice).toBe(true);
  });

  test('merged recovery routing isolates malformed response kinds with a shared chart ID', async () => {
    const connector = await admit();
    const recovery = connector.getRecoverySnapshot(SessionId('thread-1'));
    const { id } = JSON.parse(socket().sent.at(-1) as string);
    const chart = connector.process(request(id));
    socket().emitJson({ type: 'engine.history.response', requestId: id });
    const rejected = recovery.catch((error: unknown) => error);
    socket().emitJson({
      type: 'engine.recovery.response',
      sessionId: 'thread-1',
      requestId: id,
    });
    expect(await rejected).toMatchObject({ kind: 'invalid_response' });
    emit(
      MaelstromResponseMessage({
        requestId: MessageId(id),
        response: response(id),
      }),
    );
    expect(await chart).toEqual(response(id));
  });

  test.each(['engine.error', 'engine.history.response'])(
    'merged recovery routing handles malformed %s without cross-kind rejection',
    async (type) => {
      const connector = await admit();
      const pending = connector.getRecoverySnapshot(SessionId('thread-1'));
      const { id } = JSON.parse(socket().sent.at(-1) as string);
      const result = pending.catch((error: unknown) => error);
      socket().emitJson({ type, requestId: id, sessionId: 'thread-1' });
      socket().emitJson({
        type: 'engine.recovery.response',
        requestId: id,
        sessionId: 'thread-1',
        entries: [],
        unknownAttempts: [],
      });
      if (type === 'engine.error')
        expect(await result).toMatchObject({ kind: 'invalid_response' });
      else expect(await result).toEqual({ entries: [], unknownAttempts: [] });
    },
  );

  test('merged recovery read ignores foreign and retired dial responses without replay', async () => {
    const connector = await admit();
    const oldSocket = socket();
    const oldDelivery = oldSocket.onmessage;
    const first = connector
      .getRecoverySnapshot(SessionId('thread-1'))
      .catch((error: unknown) => error);
    await connector.disconnect();
    expect(await first).toBeInstanceOf(Error);
    await admit(connector);
    const pending = connector.getRecoverySnapshot(SessionId('thread-1'));
    const { id } = JSON.parse(socket().sent.at(-1) as string);
    const frame = {
      type: 'engine.recovery.response',
      requestId: id,
      sessionId: 'thread-1',
      entries: [],
      unknownAttempts: [],
    };
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    oldDelivery?.({ data: JSON.stringify(frame) });
    socket().emitJson({ ...frame, sessionId: 'foreign' });
    await Promise.resolve();
    expect(settled).toBe(false);
    socket().emitJson(frame);
    expect(await pending).toEqual({ entries: [], unknownAttempts: [] });
    expect(socket().sent.map((raw) => JSON.parse(raw as string).type)).toEqual([
      'runtime.authenticate',
      'client.recovery.get',
    ]);
  });

  test('reads recorded unknown outcomes without replay and retires pending recovery on disconnect', async () => {
    const connector = await admit();
    const snapshot: SessionRecoverySnapshot = {
      entries: [],
      unknownAttempts: [{ inputId: MessageId('input-1'), outcome: 'unknown' }],
    };
    for (let read = 0; read < 2; read++) {
      const pending = connector.getRecoverySnapshot(SessionId('thread-1'));
      const frame = JSON.parse(socket().sent.at(-1) as string);
      expect(frame.type).toBe('client.recovery.get');
      socket().emitJson({
        type: 'engine.recovery.response',
        sessionId: 'thread-1',
        requestId: frame.id,
        ...snapshot,
      });
      await expect(pending).resolves.toEqual(snapshot);
    }
    const interrupted = connector
      .getRecoverySnapshot(SessionId('thread-1'))
      .catch((error: unknown) => error);
    await connector.disconnect();
    expect(await interrupted).toBeInstanceOf(Error);
    expect(
      socket().sent.map((frame) => JSON.parse(frame as string).type),
    ).toEqual([
      'runtime.authenticate',
      'client.recovery.get',
      'client.recovery.get',
      'client.recovery.get',
    ]);
  });
  test.each([
    {
      label: 'ASCII controls and quoting',
      identity: 'a"\\\b\f\n\r\t',
      ascii: '"a\\"\\\\\\b\\f\\n\\r\\t"',
    },
    {
      label: 'DEL and non-ASCII units',
      identity: '~\u007f\u0080é雪',
      ascii: '"~\\u007f\\u0080\\u00e9\\u96ea"',
    },
    {
      label: 'paired and lone surrogates',
      identity: '😀\ud800X\udfff',
      ascii: '"\\ud83d\\ude00\\ud800X\\udfff"',
    },
    {
      label: 'literal percent sequences and query delimiters',
      identity: ' %2F%252F+&=?#%22 ',
      ascii: '" %2F%252F+&=?#%22 "',
    },
    {
      label: 'retained whitespace',
      identity: ' \tname\r\n ',
      ascii: '" \\tname\\r\\n "',
    },
    {
      label: 'decomposed Unicode without normalization',
      identity: 'e\u0301',
      ascii: '"e\\u0301"',
    },
  ])(
    'preserves $label using one URL decode and one JSON parse for both routing identities',
    async ({ identity, ascii }) => {
      const connector = create({
        projectId: identity,
        sessionId: identity,
        sessionToken: { ...token(), sessionId: identity },
      });
      const pending = connector.connect(SessionId(identity));
      const query = new URL(socket().url).searchParams;
      expect([...query.keys()]).toEqual(['projectId', 'sessionId']);
      for (const key of ['projectId', 'sessionId']) {
        expect(query.getAll(key)).toEqual([ascii]);
        expect(JSON.parse(query.get(key)!)).toBe(identity);
      }
      socket().emitOpen();
      await waitForSent(socket());
      expect(JSON.parse(socket().sent[0] as string).sessionId).toBe(identity);
      await emitReadyAfterAuthentication(
        socket(),
        ready({ projectId: identity, sessionId: identity }),
      );
      await pending;
    },
  );

  test('counts non-ASCII routing expansion at the inclusive target budget without changing the independent bootstrap budget', async () => {
    const sessionId = '雪'.repeat(1018) + 'x'.repeat(5);
    const connector = create({
      projectId: 'p',
      sessionId,
      sessionToken: { ...token(), sessionId },
    });
    const pending = connector.connect(SessionId(sessionId));
    const url = new URL(socket().url);
    expect(new TextEncoder().encode(url.pathname + url.search).byteLength).toBe(
      8192,
    );
    socket().emitOpen();
    await waitForSent(socket());
    expect(
      new TextEncoder().encode(socket().sent[0] as string).byteLength,
    ).toBeLessThanOrEqual(16_384);
    await emitReadyAfterAuthentication(
      socket(),
      ready({ projectId: 'p', sessionId }),
    );
    await pending;
    expect(() =>
      create({
        projectId: 'p',
        sessionId: sessionId + 'x',
        sessionToken: { ...token(), sessionId: sessionId + 'x' },
      }),
    ).toThrow('Invalid session admission.');
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  test.each(['', ' ', '\n', 'p'.repeat(257), null, 7, {}])(
    'rejects invalid project configuration before dialing without exposing input',
    (projectId) => {
      let error: unknown;
      try {
        create({ projectId: projectId as string });
      } catch (caught) {
        error = caught;
      }
      expect(error).toMatchObject({
        code: 'invalid_request',
        message: 'Invalid session admission.',
        retryable: false,
      });
      expect((error as Error).cause).toBeUndefined();
      expect(FakeWebSocket.instances).toHaveLength(0);
    },
  );

  test.each([
    '?projectId=%22p%22&sessionId=%22thread-1%22',
    '?projectId=%22p%22&projectId=%22q%22&sessionId=%22thread-1%22',
    '?unknown=value',
    '?%70rojectId=%22p%22&sessionId=%22thread-1%22',
    '?projectId=%2522p%2522&sessionId=%2522thread-1%2522',
    '?projectId=%22p%22%26sessionId%3D%22other%22',
    '?token=raw-secret',
  ])(
    'rejects caller query rather than decoding or merging it before dial',
    (query) => {
      expect(() =>
        create({
          url: 'wss://runtime.example/connect' + query,
          projectId: 'project-1',
        }),
      ).toThrow('Invalid session admission.');
      expect(FakeWebSocket.instances).toHaveLength(0);
    },
  );

  test('sanitizes routing encoding failure before dialing', () => {
    const encode = spyOn(
      URLSearchParams.prototype,
      'toString',
    ).mockImplementation(() => {
      throw new Error('raw-routing-secret');
    });
    try {
      let error: unknown;
      try {
        create({ projectId: 'project-1' });
      } catch (caught) {
        error = caught;
      }
      expect(error).toMatchObject({
        code: 'invalid_request',
        message: 'Invalid session admission.',
        retryable: false,
      });
      expect((error as Error).cause).toBeUndefined();
      expect(FakeWebSocket.instances).toHaveLength(0);
    } finally {
      encode.mockRestore();
    }
  });

  test('sanitizes a throwing project getter before dialing', () => {
    let error: unknown;
    try {
      new CloudConnector({
        url: 'wss://runtime.example/connect',
        sessionId: 'thread-1',
        sessionToken: token(),
        sessionHolder,
        get projectId(): string {
          throw new Error('raw-project-secret');
        },
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({
      code: 'invalid_request',
      message: 'Invalid session admission.',
      retryable: false,
    });
    expect((error as Error).cause).toBeUndefined();
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  test('accepts the existing 256-unit project limit without extending it to session identity', async () => {
    const projectId = 'p'.repeat(256);
    const sessionId = 's'.repeat(257);
    const connector = create({
      projectId,
      sessionId,
      sessionToken: { ...token(), sessionId },
    });
    const pending = connector.connect(SessionId(sessionId));
    socket().emitOpen();
    await emitReadyAfterAuthentication(
      socket(),
      ready({ projectId, sessionId }),
    );
    await pending;
    expect(connector.ready?.projectId).toBe(projectId);
    expect(connector.ready?.sessionId).toBe(sessionId);
  });

  test('snapshots public project configuration and its encoded target independently of mutable options', async () => {
    const options = {
      url: 'wss://runtime.example/connect',
      projectId: ' project-1 ',
      sessionId: 'thread-1',
      sessionToken: token(),
      sessionHolder,
    };
    const connector = new CloudConnector(options);
    connectors.push(connector);
    options.projectId = 'different-project';
    options.url = 'wss://other.example/connect';
    const pending = connector.connect(SessionId('thread-1'));
    expect(socket().url).toBe(
      'wss://runtime.example/connect?projectId=%22+project-1+%22&sessionId=%22thread-1%22',
    );
    socket().emitOpen();
    await emitReadyAfterAuthentication(
      socket(),
      ready({ projectId: ' project-1 ' }),
    );
    await pending;
    expect(connector.ready?.projectId).toBe(' project-1 ');
  });

  test('preserves query-free compatibility when project configuration is omitted or explicitly undefined', async () => {
    for (const options of [{}, { projectId: undefined }]) {
      const connector = create(options);
      const pending = connector.connect(SessionId('thread-1'));
      expect(socket().url).toBe('wss://runtime.example/connect');
      socket().emitOpen();
      await emitReadyAfterAuthentication(
        socket(),
        ready({ projectId: 'server-assigned-project' }),
      );
      await pending;
      await connector.disconnect();
    }
  });

  test('rejects ready from a project other than the configured routing scope', async () => {
    const connector = create({ projectId: 'project-1' });
    const pending = connector
      .connect(SessionId('thread-1'))
      .catch((error: unknown) => error);
    socket().emitOpen();
    await emitReadyAfterAuthentication(
      socket(),
      ready({ projectId: 'different-project' }),
    );
    expect(await pending).toMatchObject({
      code: 'invalid_request',
      retryable: false,
    });
    expect(connector.ready).toBeNull();
    expect(socket().sent).toHaveLength(1);
  });

  test('accepts an 8192-byte encoded request target and rejects 8193 before dialing', async () => {
    const sessionId = 'x'.repeat(8149);
    const connector = create({
      projectId: 'p',
      sessionId,
      sessionToken: { ...token(), sessionId },
    });
    const pending = connector
      .connect(SessionId(sessionId))
      .catch((error: unknown) => error);
    const url = new URL(socket().url);
    expect(new TextEncoder().encode(url.pathname + url.search).byteLength).toBe(
      8192,
    );
    await connector.disconnect();
    await pending;
    const tooLong = sessionId + 'x';
    let error: unknown;
    try {
      create({
        projectId: 'p',
        sessionId: tooLong,
        sessionToken: { ...token(), sessionId: tooLong },
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({
      code: 'invalid_request',
      retryable: false,
      message: 'Invalid session admission.',
    });
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  test('generates exact canonical project/session routing without moving bearer authority out of the first frame', async () => {
    const sessionId = ' café\ud800 %2F+ ';
    const connector = create({
      projectId: 'project-1',
      sessionId,
      sessionToken: { ...token(), sessionId },
    });
    const pending = connector.connect(SessionId(sessionId));
    expect(socket().url).toBe(
      'wss://runtime.example/connect?projectId=%22project-1%22&sessionId=%22+caf%5Cu00e9%5Cud800+%252F%2B+%22',
    );
    expect(socket().url).not.toContain(token().token);
    socket().emitOpen();
    await waitForSent(socket());
    expect(JSON.parse(socket().sent[0] as string)).toMatchObject({
      type: 'runtime.authenticate',
      protocol: 'session-jwt-v2',
      sessionId,
      token: token().token,
    });
    await emitReadyAfterAuthentication(socket(), ready({ sessionId }));
    await pending;
    expect(connector.ready?.sessionId).toBe(sessionId);
  });
});

describe('CloudConnector authorization gate', () => {
  test.each(['authority_stale', 'authority_unavailable'] as const)(
    'pauses protected use/delivery for %s while retaining the admitted socket',
    async (reason) => {
      const connector = await admit();
      const ws = socket();
      const received = mock(() => {});
      connector.onEvent(received);
      const pending = connector
        .process(request('paused-work'))
        .catch((error: unknown) => error);
      ws.emitJson(authorization('paused', reason));
      expect(connector.authorization).toEqual({ state: 'paused', reason });
      expect(connector.ready?.connectionId).toBe('connection-1');
      expect(ws.closeCodes).toEqual([]);
      const sent = ws.sent.length;
      await expect(connector.process(request())).rejects.toThrow(
        'Session authority paused.',
      );
      await expect(connector.getHistory(SessionId('thread-1'))).rejects.toThrow(
        'Session authority paused.',
      );
      await expect(
        connector.addAssistantMessage({
          id: MessageId('legacy'),
          message: 'hello',
        }),
      ).rejects.toThrow('Session authority paused.');
      await expect(
        connector.addAssistantMessageAcknowledged({
          id: MessageId('ack'),
          message: 'hello',
        }),
      ).rejects.toThrow('Session authority paused.');
      await expect(connector.sendInput(input())).rejects.toThrow(
        'Session authority paused.',
      );
      emit(agentFrame());
      expect(received).not.toHaveBeenCalled();
      emit(
        MaelstromResponseMessage({
          requestId: MessageId('paused-work'),
          response: response('paused-work'),
        }),
      );
      expect(await pending).toMatchObject({
        kind: 'transport',
        message: 'Session authority paused.',
      });
      expect(ws.sent).toHaveLength(sent);
      ws.emitJson(authorization('active', 'valid'));
      expect(connector.authorization).toEqual({
        state: 'active',
        reason: 'valid',
      });
      expect(ws.sent).toHaveLength(sent);
      const fresh = connector.process(request('new-explicit-work'));
      emit(
        MaelstromResponseMessage({
          requestId: MessageId('new-explicit-work'),
          response: response('new-explicit-work'),
        }),
      );
      expect(await fresh).toEqual(response('new-explicit-work'));
    },
  );

  test.each(['denied', 'expired'] as const)(
    'latches current %s authority against later active controls',
    async (reason) => {
      const connector = await admit();
      const ws = socket();
      ws.emitJson(
        authorization(reason === 'denied' ? 'denied' : 'paused', reason),
      );
      ws.emitJson(authorization('active', 'valid'));
      expect(connector.authorization).toEqual(
        reason === 'denied'
          ? { state: 'denied', reason: 'denied' }
          : { state: 'paused', reason: 'expired' },
      );
      const message =
        reason === 'denied'
          ? 'Session access denied.'
          : 'Session authority expired.';
      await expect(connector.sendInput(input())).rejects.toThrow(message);
      expect(ws.closeCodes).toEqual([]);
      const events = mock(() => {});
      connector.subscribe(events);
      ws.emitClose(1013, 'raw-secret');
      expect(events).toHaveBeenCalledWith({
        error: expect.any(Error),
        type: 'disconnected',
        clean: false,
        retryable: false,
        message,
      });
      await expect(connector.connect(SessionId('thread-1'))).rejects.toThrow(
        message,
      );
      expect(FakeWebSocket.instances).toHaveLength(1);
    },
  );

  test('local expiry pauses without closing, rejects pending work and remains sticky after clock rollback', async () => {
    const connector = await admit(create({ timeout: 400_000 }));
    const ws = socket();
    let failure: unknown;
    const pending = connector.process(request()).catch((error: unknown) => {
      failure = error;
      return error;
    });
    await clock.tickAsync(300_000);
    expect(connector.authorization).toEqual({
      state: 'paused',
      reason: 'expired',
    });
    expect(connector.ready?.expiresAt).toBe(310_000);
    expect(ws.closeCodes).toEqual([]);
    expect(failure).toMatchObject({
      kind: 'transport',
      retryable: false,
      message: 'Session authority expired.',
    });
    await pending;
    clock.setSystemTime(10_000);
    ws.emitJson(authorization('active', 'valid'));
    await expect(connector.sendInput(input())).rejects.toThrow(
      'Session authority expired.',
    );
    ws.emitClose(1006, 'raw-secret');
    await expect(
      connector.connect(SessionId('thread-1')),
    ).rejects.toMatchObject({
      retryable: false,
      message: 'Session authority expired.',
    });
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  test('ignores old-connection authorization and replacement controls', async () => {
    const connector = await admit();
    socket().emitJson(authorization('denied', 'denied', 'old-connection'));
    socket().emitJson({
      type: 'runtime.token.replaced',
      connectionId: 'old-connection',
      token: 'raw-secret',
    });
    expect(connector.authorization).toEqual({
      state: 'active',
      reason: 'valid',
    });
    await connector.sendInput(input());
    expect(socket().sent).toHaveLength(2);
  });

  test.each([
    authorization('active', 'denied'),
    authorization('paused', 'valid'),
    authorization('denied', 'expired'),
    { ...authorization('active', 'valid'), extra: true },
    { ...authorization('active', 'valid'), protocol: 'wrong' },
    {
      type: 'runtime.token.replaced',
      connectionId: 'connection-1',
      token: 'raw-secret',
    },
    {
      type: 'runtime.token.replacement-rejected',
      connectionId: 'connection-1',
    },
  ])(
    'fails closed on malformed current authority or unsupported replacement controls',
    async (control) => {
      const connector = await admit();
      const events = mock(() => {});
      connector.subscribe(events);
      socket().emitJson(control);
      expect(connector.ready).toBeNull();
      expect(events).toHaveBeenCalledWith({
        error: expect.any(Error),
        type: 'disconnected',
        clean: false,
        retryable: false,
        message: 'Invalid session admission.',
      });
      await expect(
        connector.connect(SessionId('thread-1')),
      ).rejects.toMatchObject({ code: 'invalid_request' });
    },
  );
});

describe('CloudConnector protected protocol', () => {
  test('a foreign-session chart response cannot settle the bound request even with mismatched nested identity', async () => {
    const connector = await admit();
    let settled = false;
    const pending = connector.process(request('bound-chart')).then(
      (value) => {
        settled = true;
        return value;
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );
    for (const innerId of ['bound-chart', 'foreign-chart']) {
      const frame = MaelstromResponseMessage({
        requestId: MessageId('bound-chart'),
        sessionId: SessionId('foreign'),
        response: response(innerId),
      });
      expect(isErr(decodeServerEnvelope(encodeEnvelope(frame)))).toBe(false);
      emit(frame);
      await clock.tickAsync(1);
      expect(settled).toBe(false);
    }
    emit(
      MaelstromResponseMessage({
        requestId: MessageId('bound-chart'),
        response: response('bound-chart'),
      }),
    );
    expect(await pending).toEqual(response('bound-chart'));
  });

  test.each([undefined, 'thread-1'])(
    'rejects a chart response with mismatched nested request identity and session %s',
    async (sessionId) => {
      const connector = await admit();
      const pending = connector
        .process(request('outer-chart'))
        .catch((error: unknown) => error);
      const frame = MaelstromResponseMessage({
        requestId: MessageId('outer-chart'),
        ...(sessionId === undefined ? {} : { sessionId: SessionId(sessionId) }),
        response: response('different-chart'),
      });
      expect(isErr(decodeServerEnvelope(encodeEnvelope(frame)))).toBe(false);
      emit(frame);
      expect(await pending).toMatchObject({
        kind: 'invalid_response',
        message: 'Invalid Cloud response.',
      });
    },
  );

  test.each([undefined, 'thread-1'])(
    'accepts a chart response with matching request identity and session %s',
    async (sessionId) => {
      const connector = await admit();
      const pending = connector.process(request('matching-chart'));
      emit(
        MaelstromResponseMessage({
          requestId: MessageId('matching-chart'),
          ...(sessionId === undefined
            ? {}
            : { sessionId: SessionId(sessionId) }),
          response: response('matching-chart'),
        }),
      );
      expect(await pending).toEqual(response('matching-chart'));
    },
  );

  test('a foreign-session Engine error cannot settle the bound session request', async () => {
    const connector = await admit();
    let failed = false;
    const pending = connector
      .process(request('bound'))
      .catch((error: unknown) => {
        failed = true;
        return error;
      });
    emit(
      EngineErrorMessage({
        requestId: MessageId('bound'),
        sessionId: SessionId('foreign'),
        error: 'Foreign failure',
      }),
    );
    await clock.tickAsync(1);
    expect(failed).toBe(false);
    emit(
      MaelstromResponseMessage({
        requestId: MessageId('bound'),
        response: response('bound'),
      }),
    );
    expect(await pending).toEqual(response('bound'));
  });

  test.each(['engine.error', 'engine.assistant_message.result'] as const)(
    'a malformed foreign-session %s cannot settle any bound correlation',
    async (type) => {
      const connector = await admit();
      const history = connector.getHistory(SessionId('thread-1'));
      const id = JSON.parse(socket().sent.at(-1) as string).id as string;
      const chart = connector.process(request(id));
      const assistant = connector.addAssistantMessageAcknowledged({
        id: MessageId(id),
        message: 'hello',
      });
      const settled = mock(() => {});
      const pending = [history, chart, assistant].map((operation) =>
        operation.then(
          (value) => {
            settled();
            return value;
          },
          (error: unknown) => {
            settled();
            return error;
          },
        ),
      );
      const frame =
        type === 'engine.error'
          ? EngineErrorMessage({
              requestId: MessageId(id),
              sessionId: SessionId('foreign'),
              error: 'Foreign failure',
            })
          : AssistantMessageResultMessage({
              requestId: MessageId(id),
              sessionId: SessionId('foreign'),
              outcome: 'inserted',
            });
      expect(isErr(decodeServerEnvelope(encodeEnvelope(frame)))).toBe(false);
      const malformed =
        frame.type === 'engine.error'
          ? { ...frame, error: 123 }
          : { ...frame, outcome: 123 };
      expect(isErr(decodeServerEnvelope(JSON.stringify(malformed)))).toBe(true);
      socket().emitJson(malformed);
      await clock.tickAsync(1);
      expect(settled).not.toHaveBeenCalled();
      emit(HistoryResponseMessage({ requestId: MessageId(id), entries: [] }));
      emit(
        MaelstromResponseMessage({
          requestId: MessageId(id),
          response: response(id),
        }),
      );
      emit(
        AssistantMessageResultMessage({
          requestId: MessageId(id),
          sessionId: SessionId('thread-1'),
          outcome: 'inserted',
        }),
      );
      expect(await Promise.all(pending)).toEqual([
        [],
        response(id),
        'inserted',
      ]);
    },
  );

  test.each([undefined, 'thread-1'])(
    'rejects a malformed correlated Engine error with session %s',
    async (sessionId) => {
      const connector = await admit();
      const pending = connector
        .process(request('malformed-bound-error'))
        .catch((error: unknown) => error);
      const frame = EngineErrorMessage({
        requestId: MessageId('malformed-bound-error'),
        ...(sessionId === undefined ? {} : { sessionId: SessionId(sessionId) }),
        error: 'Planner failed',
      });
      expect(isErr(decodeServerEnvelope(encodeEnvelope(frame)))).toBe(false);
      socket().emitJson({ ...frame, error: 123 });
      expect(await pending).toMatchObject({
        kind: 'invalid_response',
        message: 'Invalid Cloud response.',
      });
    },
  );

  test('rejects a malformed bound-session assistant result', async () => {
    const connector = await admit();
    const pending = connector
      .addAssistantMessageAcknowledged({
        id: MessageId('malformed-bound-assistant'),
        message: 'hello',
      })
      .catch((error: unknown) => error);
    const frame = AssistantMessageResultMessage({
      requestId: MessageId('malformed-bound-assistant'),
      sessionId: SessionId('thread-1'),
      outcome: 'inserted',
    });
    expect(isErr(decodeServerEnvelope(encodeEnvelope(frame)))).toBe(false);
    socket().emitJson({ ...frame, outcome: 123 });
    expect(await pending).toMatchObject({
      kind: 'invalid_response',
      message: 'Invalid Cloud response.',
    });
  });

  test('preserves validated Engine errors and rejects malformed correlated responses without raw diagnostics', async () => {
    const connector = await admit();
    const chart = connector
      .process(request('error'))
      .catch((error: unknown) => error);
    const assistant = connector
      .addAssistantMessageAcknowledged({
        id: MessageId('error'),
        message: 'hello',
      })
      .catch((error: unknown) => error);
    emit(
      EngineErrorMessage({
        requestId: MessageId('error'),
        sessionId: SessionId('thread-1'),
        error: 'Planner failed',
        code: 'planner_failed',
      }),
    );
    expect(await chart).toMatchObject({
      name: 'WireEngineError',
      message: 'Planner failed',
      code: 'planner_failed',
    });
    expect(await assistant).toMatchObject({
      name: 'WireEngineError',
      message: 'Planner failed',
      code: 'planner_failed',
    });
    const history = connector
      .getHistory(SessionId('thread-1'))
      .catch((error: unknown) => error);
    const id = JSON.parse(socket().sent.at(-1) as string).id as string;
    socket().emitJson({
      type: 'engine.history.response',
      requestId: id,
      entries: 'raw-secret',
    });
    expect(await history).toMatchObject({
      kind: 'invalid_response',
      message: 'Invalid Cloud response.',
    });
  });

  test('close rejects every correlation class and never resends work on explicit transport reconnection', async () => {
    const connector = await admit();
    const chart = connector.process(request()).catch((error: unknown) => error);
    const history = connector
      .getHistory(SessionId('thread-1'))
      .catch((error: unknown) => error);
    const assistant = connector
      .addAssistantMessageAcknowledged({
        id: MessageId('ack'),
        message: 'hello',
      })
      .catch((error: unknown) => error);
    socket().emitClose(1006, 'raw-secret');
    for (const result of await Promise.all([chart, history, assistant]))
      expect(result).toMatchObject({
        kind: 'transport',
        message: 'Cloud connection closed.',
      });
    const reconnect = connector.connect(SessionId('thread-1'));
    socket().emitOpen();
    await emitReadyAfterAuthentication(
      socket(),
      ready({ connectionId: 'connection-2' }),
    );
    await reconnect;
    expect(socket().sent).toHaveLength(1);
  });

  test('isolates throwing/rejecting observers without raw-error logging or delivery after retirement', async () => {
    const connector = await admit();
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    const error = spyOn(console, 'error').mockImplementation(() => {});
    try {
      connector.subscribeAuthorization(() => {
        throw new Error('raw-secret');
      });
      connector.subscribeAuthorization(async () => {
        throw new Error('raw-secret');
      });
      const auth = mock(() => {});
      connector.subscribeAuthorization(auth);
      socket().emitJson(authorization('paused', 'authority_stale'));
      socket().emitJson(authorization('active', 'valid'));
      expect(auth).toHaveBeenCalledTimes(2);
      connector.onEvent(() => {
        throw new Error('raw-secret');
      });
      connector.onEvent(async () => {
        throw new Error('raw-secret');
      });
      const received = mock(() => {});
      connector.onEvent(received);
      emit(agentFrame());
      await clock.tickAsync(1);
      expect(received).toHaveBeenCalledTimes(1);
      connector.onEvent(() => {
        void connector.disconnect();
      });
      const retired = mock(() => {});
      connector.onEvent(retired);
      emit(agentFrame());
      expect(retired).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });

  test('rejects all protected methods before readiness without queueing frames', async () => {
    const connector = create();
    const pending = connector
      .connect(SessionId('thread-1'))
      .catch(() => undefined);
    socket().emitOpen();
    await waitForSent(socket());
    await expect(connector.process(request())).rejects.toThrow(
      'Cloud connection is not ready.',
    );
    await expect(connector.getHistory(SessionId('thread-1'))).rejects.toThrow(
      'Cloud connection is not ready.',
    );
    await expect(
      connector.addAssistantMessage({
        id: MessageId('legacy'),
        message: 'hello',
      }),
    ).rejects.toThrow('Cloud connection is not ready.');
    await expect(
      connector.addAssistantMessageAcknowledged({
        id: MessageId('ack'),
        message: 'hello',
      }),
    ).rejects.toThrow('Cloud connection is not ready.');
    await expect(connector.sendInput(input())).rejects.toThrow(
      'Cloud connection is not ready.',
    );
    expect(socket().sent).toHaveLength(1);
    await emitReadyAfterAuthentication(socket(), ready());
    await pending;
    expect(socket().sent).toHaveLength(1);
  });

  test('correlates chart, history and acknowledged assistant independently behind readiness', async () => {
    const connector = await admit();
    const chart = connector.process(request('shared'));
    const history = connector.getHistory(SessionId('thread-1'));
    const historyId = JSON.parse(socket().sent.at(-1) as string).id as string;
    const assistant = connector.addAssistantMessageAcknowledged({
      id: MessageId('shared'),
      message: 'hello',
    });
    emit(
      HistoryResponseMessage({ requestId: MessageId(historyId), entries: [] }),
    );
    expect(await history).toEqual([]);
    emit(
      AssistantMessageResultMessage({
        requestId: MessageId('shared'),
        sessionId: SessionId('thread-1'),
        outcome: 'inserted',
      }),
    );
    expect(await assistant).toBe('inserted');
    emit(
      MaelstromResponseMessage({
        requestId: MessageId('shared'),
        response: response('shared'),
      }),
    );
    expect(await chart).toEqual(response('shared'));
    await connector.addAssistantMessage({
      id: MessageId('legacy'),
      message: 'hello',
    });
    expect(JSON.parse(socket().sent.at(-1) as string).type).toBe(
      'assistant_message',
    );
  });

  test('sends Agent input once and delivers validated current-session events without replay', async () => {
    const connector = await admit();
    const observed = mock(() => {});
    connector.onEvent(observed);
    await connector.sendInput(input());
    expect(JSON.parse(socket().sent.at(-1) as string).type).toBe(
      'client.agent.input',
    );
    const event = {
      type: 'message' as const,
      version: AGENT_WIRE_VERSION,
      runId: RunId('run-1'),
      turnId: 'turn-1',
      delta: 'hi',
    };
    emit(AgentEventMessage({ sessionId: SessionId('other'), event }));
    expect(observed).not.toHaveBeenCalled();
    emit(AgentEventMessage({ sessionId: SessionId('thread-1'), event }));
    expect(observed).toHaveBeenCalledWith(event);
    const outstanding = connector
      .process(request())
      .catch((error: unknown) => error);
    const old = socket();
    old.emitClose(1006, 'raw-secret');
    expect(await outstanding).toMatchObject({
      kind: 'transport',
      message: 'Cloud connection closed.',
    });
    const reconnect = connector.connect(SessionId('thread-1'));
    socket().emitOpen();
    await emitReadyAfterAuthentication(
      socket(),
      ready({ connectionId: 'connection-2' }),
    );
    await reconnect;
    expect(socket().sent).toHaveLength(1);
    emit(AgentEventMessage({ sessionId: SessionId('thread-1'), event }), old);
    expect(observed).toHaveBeenCalledTimes(1);
  });
});

describe('CloudConnector recovery and ownership', () => {
  test('observed pre-ready expiry settles the original admission even if timers have not run', async () => {
    const connector = create();
    let originalFailure: unknown;
    const original = connector
      .connect(SessionId('thread-1'))
      .catch((error: unknown) => {
        originalFailure = error;
      });
    socket().emitOpen();
    clock.setSystemTime(310_000);
    await expect(connector.connect(SessionId('thread-1'))).rejects.toThrow(
      'Session authority expired.',
    );
    await Promise.resolve();
    expect(originalFailure).toMatchObject({
      kind: 'transport',
      retryable: false,
      message: 'Session authority expired.',
    });
    await original;
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(socket().closeCodes).toEqual([1000]);
  });

  test.each(['temporary_failure', 'bootstrap_timeout'] as const)(
    'manager retries %s with identical retained authority and no lifecycle callback',
    async (code) => {
      const callback = mock(async () => token());
      const retained = await prepareSessionToken(
        { sessionId: 'thread-1', operation: 'create' },
        callback,
      );
      const connector = create({
        projectId: 'project-1',
        sessionToken: retained,
      });
      const manager = new ConnectionManager(connector, {
        sessionId: SessionId('thread-1'),
        maxRetries: 3,
        initialDelayMs: 10,
        maxDelayMs: 10,
      });
      try {
        const connecting = manager.connect();
        await clock.tickAsync(1);
        const first = socket();
        first.emitOpen();
        await waitForSent(first);
        if (code === 'temporary_failure') first.emitClose(1013, 'raw-secret');
        else await clock.tickAsync(15_000);
        await clock.tickAsync(20);
        const next = socket();
        expect(next).not.toBe(first);
        expect(next.url).toBe(first.url);
        expect(new URL(next.url).searchParams.get('projectId')).toBe(
          '"project-1"',
        );
        next.emitOpen();
        await waitForSent(next);
        const firstAuth = JSON.parse(first.sent[0] as string);
        const nextAuth = JSON.parse(next.sent[0] as string);
        expect(nextAuth).toMatchObject({
          protocol: 'session-jwt-v2',
          sessionId: firstAuth.sessionId,
          token: firstAuth.token,
        });
        expect(nextAuth.proof).not.toBe(firstAuth.proof);
        await emitReadyAfterAuthentication(
          next,
          ready({ connectionId: 'connection-2' }),
        );
        await connecting;
        expect(callback).toHaveBeenCalledTimes(1);
        expect(manager.store.state.connectionStatus).toBe('connected');
      } finally {
        await manager.dispose();
      }
    },
  );

  test.each(['backoff', 'half-open'] as const)(
    'expiry during %s stops before a new native dial without falsely reporting denial',
    async (path) => {
      const callback = mock(async () => ({ ...token(), expiresAt: 10_005 }));
      const retained = await prepareSessionToken(
        { sessionId: 'thread-1', operation: 'reopen' },
        callback,
      );
      const connector = create({ sessionToken: retained });
      const manager = new ConnectionManager(connector, {
        sessionId: SessionId('thread-1'),
        maxRetries: path === 'half-open' ? 1 : 3,
        initialDelayMs: 20,
        maxDelayMs: 20,
        circuitBreakerTimeoutMs: 30,
      });
      try {
        const connecting = manager.connect().catch(() => undefined);
        await clock.tickAsync(1);
        socket().emitClose(1013, 'raw-secret');
        await clock.tickAsync(200);
        await connecting;
        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(callback).toHaveBeenCalledTimes(1);
        expect(connector.authorization).toEqual({
          state: 'paused',
          reason: 'expired',
        });
        expect(manager.store.state.connectionError).toMatchObject({
          kind: 'transport',
          retryable: false,
          message: 'Session authority expired.',
        });
        expect(manager.store.state.circuitBreakerStatus).toBe('open');
        await clock.tickAsync(200);
        expect(FakeWebSocket.instances).toHaveLength(1);
      } finally {
        await manager.dispose();
      }
    },
  );

  test.each(
    (['initial', 'reconnect', 'half-open'] as const).flatMap((path) =>
      (
        ['denied', 'session_occupied', 'not_found', 'invalid_request'] as const
      ).map((code) => [path, code] as const),
    ),
  )(
    'actual terminal %s/%s rejection cannot redial after breaker reset',
    async (path, code) => {
      const connector = create();
      const manager = new ConnectionManager(connector, {
        sessionId: SessionId('thread-1'),
        maxRetries: 1,
        initialDelayMs: 10,
        maxDelayMs: 10,
        circuitBreakerTimeoutMs: 20,
      });
      try {
        const connecting = manager.connect().catch(() => undefined);
        await clock.tickAsync(1);
        if (path === 'reconnect') {
          socket().emitOpen();
          await waitForSent(socket());
          await emitReadyAfterAuthentication(socket(), ready());
          await connecting;
          socket().emitClose(1006);
          await clock.tickAsync(11);
        }
        if (path === 'half-open') {
          socket().emitClose(1013);
          await clock.tickAsync(21);
        }
        socket().emitOpen();
        await waitForSent(socket());
        socket().emitJson({
          type: 'runtime.admission.rejected',
          protocol: 'session-jwt-v2',
          code,
        });
        await clock.tickAsync(200);
        await connecting;
        expect(manager.store.state.connectionError).toMatchObject({
          code,
          retryable: false,
        });
        expect(manager.store.state.circuitBreakerStatus).toBe('open');
        expect(FakeWebSocket.instances).toHaveLength(
          path === 'initial' ? 1 : 2,
        );
      } finally {
        await manager.dispose();
      }
    },
  );

  test('ready then close in the actual promise/subscription gap cannot publish manager success', async () => {
    const connector = create();
    const manager = new ConnectionManager(connector, {
      sessionId: SessionId('thread-1'),
      circuitBreakerTimeoutMs: 10,
    });
    try {
      const closed = mock(() => {});
      manager.events.on('circuit_closed', closed);
      const pending = manager.connect().then(
        () => 'success',
        () => 'failure',
      );
      await clock.tickAsync(1);
      socket().emitOpen();
      await emitReadyAfterAuthentication(socket(), ready());
      socket().emitClose(4409, 'raw-secret');
      expect(await pending).toBe('failure');
      await clock.tickAsync(100);
      expect(closed).not.toHaveBeenCalled();
      expect(manager.store.state.circuitBreakerStatus).toBe('open');
      expect(FakeWebSocket.instances).toHaveLength(1);
    } finally {
      await manager.dispose();
    }
  });

  test('an explicit new owner/connector can retry occupied with the same token without claiming server vacancy', async () => {
    const callback = mock(async () => token());
    const retained = await prepareSessionToken(
      { sessionId: 'thread-1', operation: 'create' },
      callback,
    );
    const first = create({ sessionToken: retained });
    const manager = new ConnectionManager(first, {
      sessionId: SessionId('thread-1'),
      maxRetries: 1,
    });
    const failed = manager.connect().catch(() => undefined);
    await clock.tickAsync(1);
    socket().emitClose(4409);
    await failed;
    const replacement = create({ sessionToken: retained });
    manager.setConnector(replacement);
    await expect(manager.connect()).rejects.toThrow('Circuit breaker is open');
    expect(FakeWebSocket.instances).toHaveLength(1);
    await manager.dispose();
    const next = new ConnectionManager(replacement, {
      sessionId: SessionId('thread-1'),
      maxRetries: 1,
    });
    try {
      const connecting = next.connect();
      await clock.tickAsync(1);
      socket().emitOpen();
      await emitReadyAfterAuthentication(socket(), ready());
      await connecting;
      expect(callback).toHaveBeenCalledTimes(1);
    } finally {
      await next.dispose();
    }
  });

  test.each([
    { projectId: 'other' },
    { lifecycleGeneration: 2 },
    { tokenGeneration: 2 },
  ])(
    'cannot adopt a conflicting binding for the same immutable token',
    async (fields) => {
      const connector = await admit();
      socket().emitClose(1006);
      const pending = connector.connect(SessionId('thread-1'));
      socket().emitOpen();
      await emitReadyAfterAuthentication(
        socket(),
        ready({ connectionId: 'connection-2', ...fields }),
      );
      await expect(pending).rejects.toMatchObject({
        code: 'invalid_request',
        retryable: false,
      });
      expect(connector.ready).toBeNull();
    },
  );

  test('retired events and bootstrap timers cannot affect a replacement admission', async () => {
    const connector = create();
    const oldPending = connector
      .connect(SessionId('thread-1'))
      .catch(() => undefined);
    const old = socket();
    await clock.tickAsync(1_000);
    await connector.disconnect();
    await oldPending;
    const pending = connector.connect(SessionId('thread-1'));
    const current = socket();
    old.emitOpen();
    old.emitJson(ready());
    old.onerror?.();
    old.emitClose(4403, 'raw-secret');
    current.emitOpen();
    await clock.tickAsync(4_001);
    expect(connector.ready).toBeNull();
    await emitReadyAfterAuthentication(
      current,
      ready({ connectionId: 'connection-2' }),
    );
    await pending;
    expect(old.sent).toEqual([]);
    expect(current.sent).toHaveLength(1);
    expect(connector.authorization).toEqual({
      state: 'active',
      reason: 'valid',
    });
  });

  test('wrong session calls do not disrupt the valid pending or admitted connection', async () => {
    const connector = create();
    const pending = connector.connect(SessionId('thread-1'));
    await expect(connector.connect(SessionId('wrong'))).rejects.toMatchObject({
      code: 'invalid_request',
    });
    socket().emitOpen();
    await emitReadyAfterAuthentication(socket(), ready());
    await pending;
    await expect(
      connector.process({ ...request(), sessionId: SessionId('wrong') }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(
      connector.getHistory(SessionId('wrong')),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(socket().sent).toHaveLength(1);
    expect(connector.ready?.sessionId).toBe('thread-1');
  });
});

describe('CloudConnector admission', () => {
  test('expiry observed after a failed native dial is local nonretryable expiry, not reusable transport authority', async () => {
    const previous = globalThis.WebSocket;
    const connector = create();
    try {
      globalThis.WebSocket = class extends FakeWebSocket {
        constructor(url: string) {
          super(url);
          clock.setSystemTime(310_000);
          throw new Error('raw-secret');
        }
      } as unknown as typeof WebSocket;
      await expect(
        connector.connect(SessionId('thread-1')),
      ).rejects.toMatchObject({
        kind: 'transport',
        retryable: false,
        message: 'Session authority expired.',
      });
      expect(connector.authorization).toEqual({
        state: 'paused',
        reason: 'expired',
      });
    } finally {
      globalThis.WebSocket = previous;
    }
  });

  test('a native authentication send failure is sanitized transport evidence, not a permanent protocol rejection', async () => {
    const connector = create();
    const pending = connector.connect(SessionId('thread-1'));
    socket().send = () => {
      throw new Error('raw-secret');
    };
    socket().emitOpen();
    await expect(pending).rejects.toMatchObject({
      kind: 'transport',
      retryable: true,
      message: 'Cloud send failed.',
    });
    const retry = connector.connect(SessionId('thread-1'));
    socket().emitOpen();
    await emitReadyAfterAuthentication(socket(), ready());
    await retry;
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  test('ready parsing cannot overrun the complete-bootstrap deadline even when the timer is stalled', async () => {
    const monotonic = spyOn(performance, 'now').mockReturnValue(0);
    const connector = create();
    const pending = connector.connect(SessionId('thread-1'));
    socket().emitOpen();
    await waitForSent(socket());
    const original = JSON.parse;
    const parse = spyOn(JSON, 'parse').mockImplementation((raw: string) => {
      const value: unknown = original(raw);
      monotonic.mockReturnValue(15_001);
      return value;
    });
    try {
      await emitReadyAfterAuthentication(socket(), ready());
      await expect(pending).rejects.toMatchObject({
        code: 'bootstrap_timeout',
      });
    } finally {
      parse.mockRestore();
      monotonic.mockRestore();
    }
    expect(connector.ready).toBeNull();
  });

  test('snapshots mutable options/authority and never reads browser persistence', async () => {
    const forbidden = mock(() => {
      throw new Error('raw-secret');
    });
    const descriptors = new Map<string, PropertyDescriptor | undefined>();
    try {
      for (const name of ['localStorage', 'sessionStorage', 'indexedDB']) {
        descriptors.set(
          name,
          Object.getOwnPropertyDescriptor(globalThis, name),
        );
        Object.defineProperty(globalThis, name, {
          configurable: true,
          get: forbidden,
        });
      }
      const original = token();
      const options = {
        url: 'wss://runtime.example/connect',
        sessionId: 'thread-1',
        sessionToken: original,
        sessionHolder,
      };
      const connector = new CloudConnector(options);
      connectors.push(connector);
      options.url = 'wss://other.example/connect';
      options.sessionId = 'wrong';
      original.sessionId = 'wrong';
      original.token = 'B'.repeat(43);
      original.expiresAt = 1;
      const pending = connector.connect(SessionId('thread-1'));
      socket().emitOpen();
      await waitForSent(socket());
      expect(socket().url).toBe('wss://runtime.example/connect');
      expect(JSON.parse(socket().sent[0] as string)).toMatchObject({
        sessionId: 'thread-1',
        token: testGrant('initial-grant'),
      });
      await emitReadyAfterAuthentication(socket(), ready());
      await pending;
      expect(forbidden).not.toHaveBeenCalled();
    } finally {
      for (const [name, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    }
  });

  test('enforces the complete session-JWT frame budget through the actual socket', async () => {
    const id = 'é'.repeat(7_000);
    const connector = create({
      sessionId: id,
      sessionToken: { ...token(), sessionId: id },
    });
    const pending = connector.connect(SessionId(id));
    socket().emitOpen();
    await waitForSent(socket());
    const raw = socket().sent[0] as string;
    expect(new TextEncoder().encode(raw).byteLength).toBeLessThanOrEqual(
      16_384,
    );
    expect(JSON.parse(raw).sessionId).toBe(id);
    await emitReadyAfterAuthentication(socket(), ready({ sessionId: id }));
    await pending;

    const oversizedId = 'x'.repeat(16_384);
    const oversized = create({
      sessionId: oversizedId,
      sessionToken: { ...token(), sessionId: oversizedId },
    });
    const rejected = oversized.connect(SessionId(oversizedId));
    socket().emitOpen();
    await expect(rejected).rejects.toMatchObject({
      code: 'invalid_request',
      retryable: false,
    });
    expect(socket().sent).toEqual([]);
  });

  test.each([
    'ws://remote.example/connect',
    'wss://user:secret@runtime.example/connect',
    'wss://runtime.example/connect?token=secret',
    'wss://runtime.example/connect?',
    'wss://runtime.example/connect#secret',
    'wss://runtime.example/other',
    'ws://localhost/connect',
    'ws://127.0.0.1:8787/connect',
    'ws://[::1]/connect',
    '/connect',
    'https://runtime.example/connect',
    'ws://localhost.attacker/connect',
    'ws://localhost./connect',
  ])('rejects an unsafe URL without exposing its contents', (url) => {
    expect(() => create({ url })).toThrow('Invalid session admission.');
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  test('allows canonical WSS without any cleartext loopback authentication bypass', async () => {
    const connector = create({ url: 'wss://runtime.example/connect' });
    const pending = connector
      .connect(SessionId('thread-1'))
      .catch(() => undefined);
    expect(socket().url).toBe('wss://runtime.example/connect');
    await connector.disconnect();
    await pending;
  });

  test.each([
    { sessionId: 'wrong' },
    { protocol: 'wrong' },
    { expiresAt: 310_001 },
    { expiresAt: 9_999 },
    { projectId: '' },
    { projectId: 'x'.repeat(257) },
    { connectionId: ' ' },
    { connectionId: 'x'.repeat(257) },
    { lifecycleGeneration: 0 },
    { tokenGeneration: -1 },
    { bindingRevision: Number.MAX_SAFE_INTEGER + 1 },
    { resume: 'true' },
    { extra: true },
    { type: 'engine.history.response' },
    { type: 'heartbeat.pong' },
  ])('fails closed on a noncanonical or mismatched ready', async (fields) => {
    const connector = create();
    let failure: unknown;
    const pending = connector
      .connect(SessionId('thread-1'))
      .catch((error: unknown) => {
        failure = error;
      });
    socket().emitOpen();
    await waitForSent(socket());
    await emitReadyAfterAuthentication(socket(), ready(fields));
    await clock.tickAsync(1);
    expect(failure).toBeInstanceOf(CloudAdmissionError);
    expect(failure).toMatchObject({
      code: 'invalid_request',
      kind: 'invalid_response',
      retryable: false,
      message: 'Invalid session admission.',
    });
    expect(connector.ready).toBeNull();
    await pending;
  });

  test.each(['binary', 'malformed'] as const)(
    'rejects %s bootstrap data without raw error leakage',
    async (kind) => {
      const connector = create();
      let failure: unknown;
      const pending = connector
        .connect(SessionId('thread-1'))
        .catch((error: unknown) => {
          failure = error;
        });
      socket().emitOpen();
      if (kind === 'binary') socket().emitBinary(new ArrayBuffer(8));
      else socket().onmessage?.({ data: 'raw-secret-not-json' });
      await clock.tickAsync(1);
      expect(failure).toMatchObject({
        code: 'invalid_request',
        message: 'Invalid session admission.',
      });
      expect((failure as Error).cause).toBeUndefined();
      await pending;
    },
  );

  test.each(['never-open', 'late-open'] as const)(
    'keeps the absolute 5000ms authentication-send deadline for %s',
    async (mode) => {
      const connector = create();
      let failure: unknown;
      const pending = connector
        .connect(SessionId('thread-1'))
        .catch((error: unknown) => {
          failure = error;
        });
      await clock.tickAsync(5_000);
      if (mode === 'late-open') socket().emitOpen();
      expect(failure).toMatchObject({
        code: 'bootstrap_timeout',
        kind: 'timeout',
        retryable: true,
      });
      expect(socket().sent).toHaveLength(0);
      await pending;
    },
  );

  test('does not send authentication when final serialization crosses the absolute five-second deadline', async () => {
    const connector = create();
    const original = JSON.stringify;
    const monotonic = spyOn(performance, 'now').mockReturnValue(0);
    const stringify = spyOn(JSON, 'stringify').mockImplementation((value) => {
      const raw = original(value);
      if (
        value &&
        typeof value === 'object' &&
        'type' in value &&
        value.type === 'runtime.authenticate'
      )
        monotonic.mockReturnValue(5_001);
      return raw;
    });
    const pending = connector.connect(SessionId('thread-1'));
    const ws = socket();
    try {
      ws.emitOpen();
      await expect(pending).rejects.toMatchObject({
        code: 'bootstrap_timeout',
        retryable: true,
      });
      expect(ws.sent).toHaveLength(0);
    } finally {
      stringify.mockRestore();
      monotonic.mockRestore();
    }
  });

  test('sends authentication before the admission timer is armed, even when signing is asynchronous', async () => {
    const connector = create();
    const monotonic = spyOn(performance, 'now').mockReturnValue(0);
    const pending = connector.connect(SessionId('thread-1'));
    const ws = socket();
    let sent = false;
    const nativeSend = ws.send.bind(ws);
    ws.send = (raw) => {
      sent = true;
      nativeSend(raw);
    };
    try {
      ws.emitOpen();
      await waitForSent(ws);
      expect(sent).toBe(true);
      expect(ws.sent).toHaveLength(1);
    } finally {
      monotonic.mockRestore();
      await connector.disconnect();
      await expect(pending).rejects.toBeDefined();
    }
  });

  test.each(['ready', 'retirement'] as const)(
    'does not rearm the admission timer after synchronous %s during authentication send',
    async (outcome) => {
      const connector = create();
      const pending = connector.connect(SessionId('thread-1'));
      const ws = socket();
      const nativeSend = ws.send.bind(ws);
      ws.send = (raw) => {
        nativeSend(raw);
        if (outcome === 'ready') ws.emitJson(ready());
        else ws.emitClose(1006);
      };
      const timer = spyOn(globalThis, 'setTimeout');
      try {
        ws.emitOpen();
        if (outcome === 'ready') await pending;
        else await expect(pending).rejects.toBeDefined();
        expect(timer).not.toHaveBeenCalled();
      } finally {
        timer.mockRestore();
      }
    },
  );

  test('allows validated readiness after five seconds within the original 15-second dial budget', async () => {
    const connector = create();
    const pending = connector.connect(SessionId('thread-1'));
    await clock.tickAsync(4_000);
    socket().emitOpen();
    await waitForSent(socket());
    await clock.tickAsync(2_000);
    expect(connector.ready).toBeNull();
    await emitReadyAfterAuthentication(socket(), ready());
    await pending;
    expect(connector.ready?.connectionId).toBe('connection-1');
  });

  test('keeps the 15-second ready deadline absolute from dial rather than resetting it at authentication', async () => {
    const connector = create();
    let failure: unknown;
    const pending = connector
      .connect(SessionId('thread-1'))
      .catch((error: unknown) => {
        failure = error;
      });
    await clock.tickAsync(4_000);
    socket().emitOpen();
    await waitForSent(socket());
    await clock.tickAsync(10_999);
    expect(failure).toBeUndefined();
    await clock.tickAsync(1);
    expect(failure).toMatchObject({ code: 'bootstrap_timeout' });
    await emitReadyAfterAuthentication(socket(), ready());
    expect(connector.ready).toBeNull();
    await pending;
  });

  test('no ready frame times out at the 15-second admission deadline', async () => {
    const connector = create();
    let failure: unknown;
    const pending = connector
      .connect(SessionId('thread-1'))
      .catch((error: unknown) => {
        failure = error;
      });
    socket().emitOpen();
    await waitForSent(socket());
    await clock.tickAsync(14_999);
    expect(failure).toBeUndefined();
    await clock.tickAsync(1);
    expect(failure).toMatchObject({ code: 'bootstrap_timeout' });
    await pending;
  });

  test('rejects a late ready even while the timeout callback is stalled', async () => {
    const connector = create();
    let failure: unknown;
    const pending = connector
      .connect(SessionId('thread-1'))
      .catch((error: unknown) => {
        failure = error;
      });
    socket().emitOpen();
    await waitForSent(socket());
    const monotonic = spyOn(performance, 'now').mockReturnValue(15_001);
    try {
      await emitReadyAfterAuthentication(socket(), ready());
    } finally {
      monotonic.mockRestore();
    }
    await clock.tickAsync(1);
    expect(failure).toMatchObject({ code: 'bootstrap_timeout' });
    expect(connector.ready).toBeNull();
    await pending;
  });

  test('rejects locally expired authority as paused/expired before dialing', async () => {
    const connector = create({
      sessionToken: { ...token(), expiresAt: 9_999 },
    });
    let failure: unknown;
    const pending = connector
      .connect(SessionId('thread-1'))
      .catch((error: unknown) => {
        failure = error;
      });
    await clock.tickAsync(1);
    expect(failure).toMatchObject({
      kind: 'transport',
      retryable: false,
      message: 'Session authority expired.',
    });
    expect(failure).not.toBeInstanceOf(CloudAdmissionError);
    expect(connector.authorization).toEqual({
      state: 'paused',
      reason: 'expired',
    });
    expect(FakeWebSocket.instances).toHaveLength(0);
    await pending;
  });

  test.each([
    ['denied', 4403],
    ['session_occupied', 4409],
    ['not_found', 4404],
    ['invalid_request', 4400],
    ['temporary_failure', 1013],
    ['bootstrap_timeout', 4408],
  ] as const)(
    'classifies %s close fallback without raw close reasons',
    async (code, close) => {
      const connector = create();
      let failure: unknown;
      const pending = connector
        .connect(SessionId('thread-1'))
        .catch((error: unknown) => {
          failure = error;
        });
      socket().emitClose(close, 'raw-secret');
      await clock.tickAsync(1);
      expect(failure).toBeInstanceOf(CloudAdmissionError);
      expect((failure as CloudAdmissionError).code).toBe(code);
      expect((failure as Error).message).not.toContain('raw-secret');
      await pending;
    },
  );

  test('a validated rejection wins over its later close and cannot be retried on the same connector', async () => {
    const connector = create();
    let failure: unknown;
    const pending = connector
      .connect(SessionId('thread-1'))
      .catch((error: unknown) => {
        failure = error;
      });
    socket().emitOpen();
    await waitForSent(socket());
    socket().emitJson({
      type: 'runtime.admission.rejected',
      protocol: 'session-jwt-v2',
      code: 'session_occupied',
    });
    socket().emitClose(1013, 'raw-secret');
    await clock.tickAsync(1);
    expect(failure).toMatchObject({
      code: 'session_occupied',
      retryable: false,
    });
    await expect(
      connector.connect(SessionId('thread-1')),
    ).rejects.toMatchObject({ code: 'session_occupied' });
    expect(FakeWebSocket.instances).toHaveLength(1);
    await pending;
  });

  test('OPEN sends only authentication and stays pending until strict matching ready', async () => {
    const connector = create();
    const first = connector.connect(SessionId('thread-1'));
    expect(connector.connect(SessionId('thread-1'))).toBe(first);
    let settled = false;
    void first.then(() => {
      settled = true;
    });
    socket().emitOpen();
    await waitForSent(socket());
    await clock.tickAsync(100);
    expect(settled).toBe(false);
    expect(connector.ready).toBeNull();
    expect(socket().sent).toHaveLength(1);
    expect(JSON.parse(socket().sent[0] as string)).toMatchObject({
      type: 'runtime.authenticate',
      protocol: 'session-jwt-v2',
      sessionId: 'thread-1',
      token: testGrant('initial-grant'),
      proof: expect.any(String),
    });
    await emitReadyAfterAuthentication(socket(), ready());
    await first;
    expect(connector.ready).toEqual(ready());
    expect(Object.isFrozen(connector.ready)).toBe(true);
    expect(connector.authorization).toEqual({
      state: 'active',
      reason: 'valid',
    });
    expect(await connector.connect(SessionId('thread-1'))).toBeUndefined();
    expect(FakeWebSocket.instances).toHaveLength(1);
  });
});

describe('CloudConnector admission review regressions', () => {
  test.each([2_147_483_648, Number.MAX_SAFE_INTEGER])(
    'rejects overflowing response timeout %s before dialing',
    (timeout) => {
      expect(() => create({ timeout })).toThrow(
        new CloudAdmissionError('invalid_request'),
      );
      expect(FakeWebSocket.instances).toHaveLength(0);
    },
  );

  test('accepts the maximum supported response timeout', () => {
    expect(create({ timeout: 2_147_483_647 }).ready).toBeNull();
  });

  test('a malformed assistant receipt cannot reject a chart sharing its ID', async () => {
    const connector = await admit();
    const chart = connector.process(request('shared-malformed'));
    const assistant = connector
      .addAssistantMessageAcknowledged({
        id: MessageId('shared-malformed'),
        message: 'hello',
      })
      .catch((error: unknown) => error);
    socket().emitJson({
      type: 'engine.assistant_message.result',
      requestId: 'shared-malformed',
      sessionId: 'thread-1',
      outcome: 'invalid',
    });
    expect(await assistant).toMatchObject({ kind: 'invalid_response' });
    emit(
      MaelstromResponseMessage({
        requestId: MessageId('shared-malformed'),
        response: response('shared-malformed'),
      }),
    );
    expect(await chart).toEqual(response('shared-malformed'));
  });

  test.each(['thread-1', 'foreign-session'])(
    'history entries must belong to the admitted session: %s',
    async (sessionId) => {
      const connector = await admit();
      const pending = connector
        .getHistory(SessionId('thread-1'))
        .catch((error: unknown) => error);
      const id = JSON.parse(socket().sent.at(-1) as string).id as string;
      const entries = [
        {
          kind: 'turn' as const,
          id: MessageId('turn-1'),
          sessionId: SessionId(sessionId),
          timestamp: 10_000,
          userIntent: 'hello',
          assistantMessage: 'hi',
        },
      ];
      emit(HistoryResponseMessage({ requestId: MessageId(id), entries }));
      if (sessionId === 'thread-1') expect(await pending).toEqual(entries);
      else expect(await pending).toMatchObject({ kind: 'invalid_response' });
    },
  );

  test('a rejection parsed after the deadline is retryable rather than latched occupancy', async () => {
    const monotonic = spyOn(performance, 'now').mockReturnValue(0);
    const connector = create();
    const pending = connector.connect(SessionId('thread-1'));
    socket().emitOpen();
    await waitForSent(socket());
    const original = JSON.parse;
    const parse = spyOn(JSON, 'parse').mockImplementation((raw: string) => {
      const value: unknown = original(raw);
      monotonic.mockReturnValue(15_001);
      return value;
    });
    try {
      socket().emitJson({
        type: 'runtime.admission.rejected',
        protocol: 'session-jwt-v2',
        code: 'session_occupied',
      });
    } finally {
      parse.mockRestore();
      monotonic.mockRestore();
    }
    await expect(pending).rejects.toMatchObject({
      code: 'bootstrap_timeout',
      retryable: true,
    });
    await admit(connector);
  });

  test('initial active observers can use admitted history even when they run beyond bootstrap deadline', async () => {
    const connector = create();
    let history: Promise<unknown> | undefined;
    const monotonic = spyOn(performance, 'now').mockReturnValue(0);
    connector.subscribeAuthorization((state) => {
      if (state.state !== 'active') return;
      expect(connector.ready?.connectionId).toBe('connection-1');
      history = connector.getHistory(SessionId('thread-1'));
      monotonic.mockReturnValue(15_001);
    });
    try {
      await admit(connector);
      expect(history).toBeDefined();
      const id = JSON.parse(socket().sent.at(-1) as string).id as string;
      emit(HistoryResponseMessage({ requestId: MessageId(id), entries: [] }));
      expect(await history).toEqual([]);
    } finally {
      monotonic.mockRestore();
    }
  });
});

test('drops pushed history with a foreign inner session only', async () => {
  const connector = await admit();
  const events: unknown[] = [];
  connector.onEvent((event) => events.push(event));
  for (const [outer, session] of [
    ['thread-1', 'foreign'],
    ['foreign', 'thread-1'],
    ['thread-1', 'thread-1'],
  ] as const) {
    emit(
      AgentEventMessage({
        sessionId: SessionId(outer),
        event: {
          type: 'history',
          version: AGENT_WIRE_VERSION,
          entry: {
            kind: 'turn',
            id: MessageId(session),
            sessionId: SessionId(session),
            timestamp: 1,
            userIntent: 'hello',
          },
        },
      }),
    );
  }
  emit(
    AgentEventMessage({
      sessionId: SessionId('thread-1'),
      event: {
        type: 'message',
        version: AGENT_WIRE_VERSION,
        runId: RunId('run'),
        turnId: 'turn',
        delta: 'matched',
      },
    }),
  );
  expect(events).toMatchObject([
    { type: 'history', entry: { sessionId: 'thread-1' } },
    { type: 'message', delta: 'matched' },
  ]);
});

test('retirement delivers old registrations once despite redial, excludes new and removed registrations', async () => {
  const connector = await admit();
  const delivered: string[] = [];
  let next: Promise<void> | undefined;
  let remove = () => {};
  const removed = () => delivered.push('removed');
  connector.subscribe(() => {
    delivered.push('first');
    next = connector.connect(SessionId('thread-1'));
    remove();
    connector.subscribe(removed);
    connector.subscribe(() => delivered.push('new'));
  });
  connector.subscribe(() => delivered.push('second'));
  remove = connector.subscribe(removed);
  socket().emitClose(1006);
  expect(delivered).toEqual(['first', 'second']);
  socket().emitOpen();
  await emitReadyAfterAuthentication(
    socket(),
    ready({ connectionId: 'connection-2' }),
  );
  await next;
  expect(connector.ready?.connectionId).toBe('connection-2');
});

test('active observer retirement rejects A while B remains pending', async () => {
  const connector = create();
  let next: Promise<void> | undefined;
  let once = false;
  connector.subscribeAuthorization((state) => {
    if (state.state !== 'active' || once) return;
    once = true;
    void connector.disconnect();
    next = connector.connect(SessionId('thread-1'));
  });
  const manager = new ConnectionManager(connector, {
    sessionId: SessionId('thread-1'),
    maxRetries: 1,
  });
  const first = manager.connect().catch((error: unknown) => error);
  socket().emitOpen();
  await emitReadyAfterAuthentication(socket(), ready());
  expect(await first).toMatchObject({
    message: 'Cloud connection disconnected.',
  });
  expect(manager.store.state.connectionStatus).not.toBe('connected');
  expect(connector.ready).toBeNull();
  let nextSettled = false;
  void next?.then(() => {
    nextSettled = true;
  });
  await Promise.resolve();
  expect(nextSettled).toBe(false);
  socket().emitOpen();
  await emitReadyAfterAuthentication(
    socket(),
    ready({ connectionId: 'connection-2' }),
  );
  await next;
  expect(nextSettled).toBe(true);
  await manager.dispose();
});

test.each([
  [1, false],
  [2, false],
  [1, true],
  [2, true],
] as const)(
  'queued retirement across %s manager awaits with B admitted=%s retains A ownership',
  async (depth, admitted) => {
    const connector = create();
    const id = SessionId('thread-1');
    let next: Promise<void> | undefined;
    let once = false;
    connector.subscribeAuthorization((state) => {
      if (state.state !== 'active' || once) return;
      once = true;
      const retire = () => {
        void connector.disconnect();
        next = connector.connect(id);
        if (admitted) {
          socket().emitOpen();
          void emitReadyAfterAuthentication(
            socket(),
            ready({ connectionId: 'connection-2' }),
          );
        }
      };
      void Promise.resolve().then(() => {
        if (depth === 1) retire();
        else void Promise.resolve().then(retire);
      });
    });
    const manager = new ConnectionManager(connector, {
      sessionId: id,
      maxRetries: 1,
    });
    const statuses: string[] = [];
    manager.events.on('connection_status_changed', ({ status }) =>
      statuses.push(status),
    );
    const first = manager.connect().catch((error: unknown) => error);
    socket().emitOpen();
    await emitReadyAfterAuthentication(socket(), ready());
    try {
      expect(await first).toMatchObject({
        message: 'Cloud connection disconnected.',
      });
      expect(statuses).not.toContain('connected');
      if (admitted) {
        for (
          let attempt = 0;
          attempt < 1_000 && connector.ready?.connectionId !== 'connection-2';
          attempt++
        )
          await Bun.sleep(1);
        await next;
      }
      expect(connector.ready?.connectionId ?? null).toBe(
        admitted ? 'connection-2' : null,
      );
      if (admitted) {
        await manager.connect();
        expect(manager.store.state.connectionStatus).toBe('connected');
      }
    } finally {
      socket().emitOpen();
      await emitReadyAfterAuthentication(
        socket(),
        ready({ connectionId: 'connection-2' }),
      );
      await next;
      await manager.dispose();
    }
  },
);

test.each(
  (['replacement', 'reconnect', 'half-open'] as const).flatMap((path) =>
    ([0, 1, 2] as const).flatMap((depth) =>
      [false, true].map((admitted) => ({ path, depth, admitted })),
    ),
  ),
)(
  '$path handoff observes retirement at depth $depth without disconnecting B (admitted=$admitted)',
  async ({ path, depth, admitted }) => {
    let connector = create();
    const id = SessionId('thread-1');
    const manager = new ConnectionManager(connector, {
      sessionId: id,
      maxRetries: 1,
      initialDelayMs: 10,
      maxDelayMs: 10,
      circuitBreakerTimeoutMs: 20,
    });
    let next: Promise<void> | undefined;
    try {
      const initial = manager.connect().catch((error: unknown) => error);
      if (path === 'half-open') {
        socket().emitClose(1013);
        await initial;
        await clock.tickAsync(21);
      } else {
        socket().emitOpen();
        await emitReadyAfterAuthentication(socket(), ready());
        await initial;
        if (path === 'replacement') {
          connector = create();
          manager.setConnector(connector);
          await clock.tickAsync(0);
        } else {
          socket().emitJson(authorization('paused', 'authority_stale'));
          socket().emitClose(1006);
          await clock.tickAsync(11);
        }
      }
      const statuses: string[] = [];
      manager.events.on('connection_status_changed', ({ status }) =>
        statuses.push(status),
      );
      let once = false;
      connector.subscribeAuthorization((state) => {
        if (state.state !== 'active' || once) return;
        once = true;
        const retire = () => {
          void connector.disconnect();
          next = connector.connect(id);
          if (admitted) {
            socket().emitOpen();
            void emitReadyAfterAuthentication(
              socket(),
              ready({ connectionId: 'connection-2' }),
            );
          }
        };
        if (depth === 0) retire();
        else
          void Promise.resolve().then(() => {
            if (depth === 1) retire();
            else void Promise.resolve().then(retire);
          });
      });
      socket().emitOpen();
      await emitReadyAfterAuthentication(socket(), ready());
      await clock.tickAsync(0);
      expect(statuses).not.toContain('connected');
      expect(manager.store.state.connectionStatus).not.toBe('connected');
      if (admitted) {
        for (
          let attempt = 0;
          attempt < 1_000 && connector.ready?.connectionId !== 'connection-2';
          attempt++
        )
          await Bun.sleep(1);
        await next;
      }
      expect(connector.ready?.connectionId ?? null).toBe(
        admitted ? 'connection-2' : null,
      );
      if (!admitted) {
        let settled = false;
        void next?.then(() => {
          settled = true;
        });
        await Promise.resolve();
        expect(settled).toBe(false);
        socket().emitOpen();
        await emitReadyAfterAuthentication(
          socket(),
          ready({ connectionId: 'connection-2' }),
        );
      }
      await next;
      expect(connector.ready?.connectionId).toBe('connection-2');
    } finally {
      await manager.dispose();
    }
  },
);

test('B pre-admission failure reaches only its handle and surviving live registrations once', async () => {
  const connector = await admit();
  const a = connector[connectorAttempt](SessionId('thread-1'));
  await connector.disconnect();
  const b = connector[connectorAttempt](SessionId('thread-1'));
  const outcome = b.ready.catch((error: unknown) => error);
  let settled = false;
  void outcome.then(() => {
    settled = true;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  const retiredA: unknown[] = [];
  a.subscribe((event) => retiredA.push(event));
  const events: unknown[] = [];
  const live: unknown[] = [];
  b.subscribe((event) => events.push(event));
  connector.subscribe((event) => live.push(event));
  expect(events).toHaveLength(0);
  expect(live).toHaveLength(0);
  socket().emitClose(1013);
  expect(await outcome).toBeInstanceOf(CloudAdmissionError);
  expect(events).toMatchObject([
    { type: 'disconnected', error: { code: 'temporary_failure' } },
  ]);
  expect(live).toEqual(events);
  expect(retiredA).toMatchObject([
    { type: 'disconnected', message: 'Cloud connection disconnected.' },
  ]);
  const c = connector[connectorAttempt](SessionId('thread-1'));
  let readyC = false;
  void c.ready.then(() => {
    readyC = true;
  });
  await Promise.resolve();
  expect(readyC).toBe(false);
  socket().emitOpen();
  await emitReadyAfterAuthentication(
    socket(),
    ready({ connectionId: 'connection-3' }),
  );
  await c.ready;
  expect(readyC).toBe(true);
  expect(events).toHaveLength(1);
});

test('attempt retirement preserves joined handles and removed registration identities', async () => {
  const connector = await admit();
  const a = connector[connectorAttempt](SessionId('thread-1'));
  const join = connector[connectorAttempt](SessionId('thread-1'));
  expect(a.ready).toBe(join.ready);
  const delivered: string[] = [];
  let remove = () => {};
  const removed = () => delivered.push('removed');
  a.subscribe(() => {
    delivered.push('first');
    remove();
  });
  remove = join.subscribe(removed);
  join.subscribe(() => delivered.push('second'));
  await connector.disconnect();
  expect(delivered).toEqual(['first', 'second']);
  const b = connector[connectorAttempt](SessionId('thread-1'));
  const late: unknown[] = [];
  a.subscribe((event) => late.push(event));
  b.subscribe(() => delivered.push('B'));
  expect(late).toHaveLength(1);
  socket().emitOpen();
  await emitReadyAfterAuthentication(
    socket(),
    ready({ connectionId: 'connection-2' }),
  );
  await b.ready;
  await connector.disconnect();
  expect(delivered).toEqual(['first', 'second', 'B']);
  expect(late).toHaveLength(1);
});
