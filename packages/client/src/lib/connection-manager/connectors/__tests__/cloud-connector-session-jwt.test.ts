import { afterEach, expect, mock, spyOn, test } from 'bun:test';

import { SessionId } from '@maelstrom-co/protocol';
import FakeTimers from '@sinonjs/fake-timers';

import { CloudConnector } from '../../../../index.js';
import type { CloudAdmissionError } from '../../../../index.js';
import { FakeWebSocket, installFakeWebSocket } from './fake-websocket.js';
import { createSessionHolder, testGrant } from './session-jwt-test-helpers.js';

let restoreSocket: (() => void) | undefined;
let originalLocation: PropertyDescriptor | undefined;
let clock: ReturnType<typeof FakeTimers.install> | undefined;
async function waitForSent(socket: FakeWebSocket, count = 1): Promise<void> {
  for (let attempt = 0; attempt < 1_000; attempt++) {
    if (socket.sent.length >= count) return;
    await Bun.sleep(1);
  }
  throw new Error('Timed out waiting for a WebSocket transmission.');
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
afterEach(async () => {
  for (const socket of FakeWebSocket.instances.splice(0)) socket.close();
  mock.restore();
  clock?.uninstall();
  clock = undefined;
  restoreSocket?.();
  restoreSocket = undefined;
  if (originalLocation)
    Object.defineProperty(globalThis, 'location', originalLocation);
  else Reflect.deleteProperty(globalThis, 'location');
  originalLocation = undefined;
});

test('CloudConnector authenticates with a fresh P-256 PoP and treats Runtime supersession as terminal', async () => {
  restoreSocket = installFakeWebSocket();
  originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: 'https://app.example' },
  });
  const sessionHolder = await createSessionHolder();
  const token = testGrant('initial-grant');
  const expiresAt = Date.now() + 300_000;
  const connector = new CloudConnector({
    url: 'wss://runtime.example/connect',
    sessionId: 'session-1',
    sessionToken: { sessionId: 'session-1', token, expiresAt },
    sessionHolder,
  });
  const connection = connector.connect(SessionId('session-1'));
  const socket = FakeWebSocket.instances.at(-1)!;
  socket.emitOpen();
  for (let i = 0; i < 100 && socket.sent.length === 0; i++) await Bun.sleep(1);
  expect(socket.sent).toHaveLength(1);
  const frame = JSON.parse(socket.sent[0] as string);
  expect(frame).toMatchObject({
    type: 'runtime.authenticate',
    protocol: 'session-jwt-v2',
    sessionId: 'session-1',
    token,
  });
  const payload = frame.proof.split('.')[1]!;
  const claims = JSON.parse(
    atob(
      payload.replace(/-/g, '+').replace(/_/g, '/') +
        '='.repeat((4 - (payload.length % 4)) % 4),
    ),
  );
  expect(claims).toMatchObject({
    aud: 'wss://runtime.example/connect',
    origin: 'https://app.example',
    purpose: 'connect',
    ath: expect.any(String),
  });
  expect(claims.jti).toEqual(expect.any(String));
  expect(claims.exp - claims.iat).toBeLessThanOrEqual(30);
  socket.emitJson({
    type: 'runtime.ready',
    protocol: 'session-jwt-v2',
    projectId: 'project-1',
    sessionId: 'session-1',
    lifecycleGeneration: 1,
    connectionId: 'connection-1',
    bindingRevision: 1,
    tokenGeneration: 1,
    expiresAt,
    resume: false,
  });
  await connection;
  socket.emitClose(4410);
  await expect(connector.connect(SessionId('session-1'))).rejects.toMatchObject(
    {
      code: 'superseded',
      retryable: false,
    } satisfies Partial<CloudAdmissionError>,
  );
});

test('CloudConnector renewal signs each replacement and notifies cache only after its exact ACK', async () => {
  restoreSocket = installFakeWebSocket();
  originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: 'https://app.example' },
  });
  clock = FakeTimers.install({ now: 10_000 });
  const sessionHolder = await createSessionHolder();
  const incumbentGrantId = '123e4567-e89b-42d3-a456-426614174000';
  const currentToken = testGrant(incumbentGrantId);
  const expiresAt = 70_000;
  const replacement = {
    sessionId: 'session-2',
    token: testGrant('replacement'),
    expiresAt: 70_000,
  };
  const nextReplacement = {
    sessionId: 'session-2',
    token: testGrant('replacement-next'),
    expiresAt: 900_000,
  };
  const notify = mock(async () => {
    throw new Error('redacted observer failure');
  });
  const connector = new CloudConnector({
    url: 'wss://runtime.example/connect',
    sessionId: 'session-2',
    sessionToken: { sessionId: 'session-2', token: currentToken, expiresAt },
    sessionHolder,
    onSessionTokenReplaced: notify,
  });
  const getSessionToken = mock(async () =>
    getSessionToken.mock.calls.length === 1 ? replacement : nextReplacement,
  );
  const renewal = connector.startRenewal(getSessionToken);
  const connection = connector.connect(SessionId('session-2'));
  const socket = FakeWebSocket.instances.at(-1)!;
  socket.emitOpen();
  for (let i = 0; i < 100 && socket.sent.length === 0; i++) await Bun.sleep(1);
  socket.emitJson({
    type: 'runtime.ready',
    protocol: 'session-jwt-v2',
    projectId: 'project-1',
    sessionId: 'session-2',
    lifecycleGeneration: 1,
    connectionId: 'connection-2',
    bindingRevision: 1,
    tokenGeneration: 1,
    expiresAt,
    resume: false,
  });
  await connection;
  await clock.tickAsync(0);
  for (let i = 0; i < 100 && socket.sent.length < 2; i++) await Bun.sleep(1);
  expect(getSessionToken).toHaveBeenCalledTimes(1);
  expect(renewal.status.state).toBe('pending');
  expect(notify).not.toHaveBeenCalled();
  const frame = JSON.parse(socket.sent[1] as string);
  expect(frame).toMatchObject({
    type: 'runtime.token.replace',
    protocol: 'session-jwt-v2',
    sessionId: 'session-2',
    connectionId: 'connection-2',
    token: replacement.token,
  });
  const proofPayload = frame.proof.split('.')[1]!;
  const proofClaims = JSON.parse(
    atob(
      proofPayload.replace(/-/g, '+').replace(/_/g, '/') +
        '='.repeat((4 - (proofPayload.length % 4)) % 4),
    ),
  );
  expect(proofClaims).toMatchObject({
    purpose: 'replace',
    previousGrantId: incumbentGrantId,
    bindingRevision: 1,
    replacementId: frame.replacementId,
    exchangeId: frame.exchangeId,
  });
  expect(renewal.status.state).toBe('pending');
  socket.emitJson({
    type: 'runtime.token.replaced',
    protocol: 'session-jwt-v2',
    projectId: 'project-1',
    sessionId: 'session-2',
    lifecycleGeneration: 1,
    connectionId: 'connection-2',
    exchangeId: frame.exchangeId,
    replacementId: frame.replacementId,
    bindingRevision: 2,
    tokenGeneration: 2,
    expiresAt: replacement.expiresAt,
  });
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledWith(replacement);
  expect(connector.ready?.tokenGeneration).toBe(2);
  for (let i = 0; i < 100 && socket.sent.length < 3; i++) await Bun.sleep(1);
  expect(getSessionToken).toHaveBeenCalledTimes(2);
  const nextFrame = JSON.parse(socket.sent[2] as string);
  const nextPayload = nextFrame.proof.split('.')[1]!;
  const nextClaims = JSON.parse(
    atob(
      nextPayload.replace(/-/g, '+').replace(/_/g, '/') +
        '='.repeat((4 - (nextPayload.length % 4)) % 4),
    ),
  );
  expect(nextClaims).toMatchObject({
    previousGrantId: JSON.parse(
      atob(
        replacement.token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/') +
          '='.repeat((4 - (replacement.token.split('.')[1]!.length % 4)) % 4),
      ),
    ).jti,
    bindingRevision: 2,
    exchangeId: '2',
  });
  await connector.disconnect();
  renewal.stop();
});

test('unknown renewal issuance is latched and never automatically reissued on timer or resume', async () => {
  restoreSocket = installFakeWebSocket();
  originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: 'https://app.example' },
  });
  clock = FakeTimers.install({ now: 10_000 });
  const sessionHolder = await createSessionHolder();
  const expiresAt = 70_000;
  const connector = new CloudConnector({
    url: 'wss://runtime.example/connect',
    sessionId: 'session-3',
    sessionToken: {
      sessionId: 'session-3',
      token: testGrant('unknown-incumbent'),
      expiresAt,
    },
    sessionHolder,
  });
  const callback = mock(async () => {
    throw new TypeError('fetch lost after issuance');
  });
  const renewal = connector.startRenewal(callback);
  const connection = connector.connect(SessionId('session-3'));
  const socket = FakeWebSocket.instances.at(-1)!;
  socket.emitOpen();
  for (let i = 0; i < 100 && socket.sent.length === 0; i++) await Bun.sleep(1);
  socket.emitJson({
    type: 'runtime.ready',
    protocol: 'session-jwt-v2',
    projectId: 'project-1',
    sessionId: 'session-3',
    lifecycleGeneration: 1,
    connectionId: 'connection-3',
    bindingRevision: 1,
    tokenGeneration: 1,
    expiresAt,
    resume: false,
  });
  await connection;
  await clock.tickAsync(0);
  for (let i = 0; i < 100 && callback.mock.calls.length === 0; i++)
    await Bun.sleep(1);
  expect(callback).toHaveBeenCalledTimes(1);
  expect(renewal.status).toEqual({ state: 'denied', error: 'outcome_unknown' });
  await clock.tickAsync(50_000);
  renewal.resume();
  expect(callback).toHaveBeenCalledTimes(1);
  expect(FakeWebSocket.instances).toHaveLength(1);
  await connector.disconnect();
});

test('ACK during replacement signing releases the old worker without cancelling newer renewal work', async () => {
  restoreSocket = installFakeWebSocket();
  originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: 'https://app.example' },
  });
  clock = FakeTimers.install({ now: 10_000 });
  const sessionHolder = await createSessionHolder();
  const incumbentGrantId = '123e4567-e89b-42d3-a456-426614174001';
  const firstReplacement = {
    sessionId: 'session-4',
    token: testGrant('first-replacement'),
    expiresAt: 70_000,
  };
  const nextReplacement = {
    sessionId: 'session-4',
    token: testGrant('next-replacement'),
    expiresAt: 900_000,
  };
  const callback = mock(async () =>
    callback.mock.calls.length === 1 ? firstReplacement : nextReplacement,
  );
  const connector = new CloudConnector({
    url: 'wss://runtime.example/connect',
    sessionId: 'session-4',
    sessionToken: {
      sessionId: 'session-4',
      token: testGrant(incumbentGrantId),
      expiresAt: 70_000,
    },
    sessionHolder,
  });
  connector.startRenewal(callback);
  const connection = connector.connect(SessionId('session-4'));
  const socket = FakeWebSocket.instances.at(-1)!;
  socket.emitOpen();
  for (let i = 0; i < 100 && socket.sent.length === 0; i++) await Bun.sleep(1);
  socket.emitJson({
    type: 'runtime.ready',
    protocol: 'session-jwt-v2',
    projectId: 'project-1',
    sessionId: 'session-4',
    lifecycleGeneration: 1,
    connectionId: 'connection-4',
    bindingRevision: 1,
    tokenGeneration: 1,
    expiresAt: 70_000,
    resume: false,
  });
  await connection;
  await clock.tickAsync(0);
  for (let i = 0; i < 100 && socket.sent.length < 2; i++) await Bun.sleep(1);
  const sentReplacement = JSON.parse(socket.sent[1] as string);
  const entered = deferred<void>();
  const release = deferred<void>();
  const nativeSign = crypto.subtle.sign.bind(crypto.subtle);
  let delayed = false;
  const signSpy = spyOn(crypto.subtle, 'sign').mockImplementation(
    async (algorithm, key, data) => {
      if (!delayed) {
        delayed = true;
        entered.resolve();
        await release.promise;
      }
      return nativeSign(algorithm, key, data);
    },
  );
  await clock.tickAsync(6_000);
  await entered.promise;
  socket.emitJson({
    type: 'runtime.token.replaced',
    protocol: 'session-jwt-v2',
    projectId: 'project-1',
    sessionId: 'session-4',
    lifecycleGeneration: 1,
    connectionId: 'connection-4',
    exchangeId: sentReplacement.exchangeId,
    replacementId: sentReplacement.replacementId,
    bindingRevision: 2,
    tokenGeneration: 2,
    expiresAt: firstReplacement.expiresAt,
  });
  for (let i = 0; i < 100 && callback.mock.calls.length < 2; i++)
    await Bun.sleep(1);
  expect(callback).toHaveBeenCalledTimes(2);
  release.resolve();
  for (let i = 0; i < 100 && socket.sent.length < 3; i++) await Bun.sleep(1);
  signSpy.mockRestore();
  expect(socket.sent).toHaveLength(3);
  const currentReplacement = JSON.parse(socket.sent[2] as string);
  expect(currentReplacement).toMatchObject({
    exchangeId: '2',
    token: nextReplacement.token,
  });
  await connector.disconnect();
});

test('proof expiration during suspension regenerates with unchanged replacement correlation before transmission', async () => {
  restoreSocket = installFakeWebSocket();
  originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: 'https://app.example' },
  });
  clock = FakeTimers.install({ now: 10_000 });
  const sessionHolder = await createSessionHolder();
  const candidate = {
    sessionId: 'session-5',
    token: testGrant('candidate-stale-proof'),
    expiresAt: 900_000,
  };
  const connector = new CloudConnector({
    url: 'wss://runtime.example/connect',
    sessionId: 'session-5',
    sessionToken: {
      sessionId: 'session-5',
      token: testGrant('stale-proof-incumbent'),
      expiresAt: 70_000,
    },
    sessionHolder,
  });
  connector.startRenewal(async () => candidate);
  const connection = connector.connect(SessionId('session-5'));
  const socket = FakeWebSocket.instances.at(-1)!;
  socket.emitOpen();
  for (let i = 0; i < 100 && socket.sent.length === 0; i++) await Bun.sleep(1);
  socket.emitJson({
    type: 'runtime.ready',
    protocol: 'session-jwt-v2',
    projectId: 'project-1',
    sessionId: 'session-5',
    lifecycleGeneration: 1,
    connectionId: 'connection-5',
    bindingRevision: 1,
    tokenGeneration: 1,
    expiresAt: 70_000,
    resume: false,
  });
  await connection;
  const entered = deferred<void>();
  const release = deferred<void>();
  const nativeSign = crypto.subtle.sign.bind(crypto.subtle);
  const signingInputs: string[] = [];
  let first = true;
  const signSpy = spyOn(crypto.subtle, 'sign').mockImplementation(
    async (algorithm, key, data) => {
      signingInputs.push(new TextDecoder().decode(data as Uint8Array));
      if (first) {
        first = false;
        entered.resolve();
        await release.promise;
      }
      return nativeSign(algorithm, key, data);
    },
  );
  await clock.tickAsync(0);
  await entered.promise;
  await clock.tickAsync(31_000);
  release.resolve();
  for (let i = 0; i < 100 && socket.sent.length < 2; i++) await Bun.sleep(1);
  signSpy.mockRestore();
  expect(socket.sent).toHaveLength(2);
  expect(signingInputs).toHaveLength(2);
  const readClaims = (input: string) => {
    const encoded = input.split('.')[1]!;
    return JSON.parse(
      atob(
        encoded.replace(/-/g, '+').replace(/_/g, '/') +
          '='.repeat((4 - (encoded.length % 4)) % 4),
      ),
    );
  };
  const stale = readClaims(signingInputs[0]!);
  const frame = JSON.parse(socket.sent[1] as string);
  const fresh = JSON.parse(
    atob(
      frame.proof.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/') +
        '='.repeat((4 - (frame.proof.split('.')[1]!.length % 4)) % 4),
    ),
  );
  expect(fresh.iat).toBe(41);
  expect(fresh.exp).toBeGreaterThan(41);
  expect(fresh).toMatchObject({
    exchangeId: stale.exchangeId,
    replacementId: stale.replacementId,
  });
  expect(fresh.jti).not.toBe(stale.jti);
  await connector.disconnect();
});

test('initial authentication regenerates a proof after wall-clock suspension with a frozen monotonic clock', async () => {
  restoreSocket = installFakeWebSocket();
  originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: 'https://app.example' },
  });
  clock = FakeTimers.install({ now: 10_000 });
  const sessionHolder = await createSessionHolder();
  const expiresAt = 70_000;
  const connector = new CloudConnector({
    url: 'wss://runtime.example/connect',
    sessionId: 'session-6',
    sessionToken: {
      sessionId: 'session-6',
      token: testGrant('initial-suspension'),
      expiresAt,
    },
    sessionHolder,
  });
  const monotonic = spyOn(performance, 'now').mockReturnValue(0);
  const entered = deferred<void>();
  const release = deferred<void>();
  const nativeSign = crypto.subtle.sign.bind(crypto.subtle);
  let first = true;
  const signSpy = spyOn(crypto.subtle, 'sign').mockImplementation(
    async (algorithm, key, data) => {
      if (first) {
        first = false;
        entered.resolve();
        await release.promise;
      }
      return nativeSign(algorithm, key, data);
    },
  );
  const connection = connector.connect(SessionId('session-6'));
  const socket = FakeWebSocket.instances.at(-1)!;
  socket.emitOpen();
  await entered.promise;
  clock.setSystemTime(50_000);
  release.resolve();
  for (let i = 0; i < 1_000 && socket.sent.length === 0; i++)
    await Bun.sleep(1);
  const frame = JSON.parse(socket.sent[0] as string);
  const encoded = frame.proof.split('.')[1]!;
  const claims = JSON.parse(
    atob(
      encoded.replace(/-/g, '+').replace(/_/g, '/') +
        '='.repeat((4 - (encoded.length % 4)) % 4),
    ),
  );
  expect(claims.iat).toBe(50);
  expect(claims.exp).toBeGreaterThan(50);
  socket.emitJson({
    type: 'runtime.ready',
    protocol: 'session-jwt-v2',
    projectId: 'project-1',
    sessionId: 'session-6',
    lifecycleGeneration: 1,
    connectionId: 'connection-6',
    bindingRevision: 1,
    tokenGeneration: 1,
    expiresAt,
    resume: false,
  });
  await connection;
  signSpy.mockRestore();
  monotonic.mockRestore();
  await connector.disconnect();
});

test('initial authentication never sends after wall-clock grant expiration during signing', async () => {
  restoreSocket = installFakeWebSocket();
  originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: 'https://app.example' },
  });
  clock = FakeTimers.install({ now: 10_000 });
  const sessionHolder = await createSessionHolder();
  const expiresAt = 70_000;
  const connector = new CloudConnector({
    url: 'wss://runtime.example/connect',
    sessionId: 'session-7',
    sessionToken: {
      sessionId: 'session-7',
      token: testGrant('expired-during-signing'),
      expiresAt,
    },
    sessionHolder,
  });
  const monotonic = spyOn(performance, 'now').mockReturnValue(0);
  const entered = deferred<void>();
  const release = deferred<void>();
  const nativeSign = crypto.subtle.sign.bind(crypto.subtle);
  const signSpy = spyOn(crypto.subtle, 'sign').mockImplementation(
    async (algorithm, key, data) => {
      entered.resolve();
      await release.promise;
      return nativeSign(algorithm, key, data);
    },
  );
  const connection = connector.connect(SessionId('session-7'));
  const socket = FakeWebSocket.instances.at(-1)!;
  socket.emitOpen();
  await entered.promise;
  clock.setSystemTime(expiresAt + 1);
  release.resolve();
  await expect(connection).rejects.toThrow('Session authority expired.');
  signSpy.mockRestore();
  monotonic.mockRestore();
  expect(socket.sent).toEqual([]);
});

test('authentication checks the monotonic deadline again after final frame serialization', async () => {
  restoreSocket = installFakeWebSocket();
  originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: 'https://app.example' },
  });
  const sessionHolder = await createSessionHolder();
  const expiresAt = Date.now() + 300_000;
  const connector = new CloudConnector({
    url: 'wss://runtime.example/connect',
    sessionId: 'session-8',
    sessionToken: {
      sessionId: 'session-8',
      token: testGrant('deadline-after-serialization'),
      expiresAt,
    },
    sessionHolder,
  });
  const monotonic = spyOn(performance, 'now').mockReturnValue(0);
  const originalStringify = JSON.stringify;
  const stringify = spyOn(JSON, 'stringify').mockImplementation((value) => {
    const raw = originalStringify(value);
    if (
      value &&
      typeof value === 'object' &&
      'type' in value &&
      value.type === 'runtime.authenticate'
    )
      monotonic.mockReturnValue(5_001);
    return raw;
  });
  const connection = connector.connect(SessionId('session-8'));
  const socket = FakeWebSocket.instances.at(-1)!;
  socket.emitOpen();
  await expect(connection).rejects.toMatchObject({
    code: 'bootstrap_timeout',
    retryable: true,
  });
  stringify.mockRestore();
  monotonic.mockRestore();
  expect(socket.sent).toEqual([]);
});

test('cache-notification resume cannot bypass the newly committed renewal due time', async () => {
  restoreSocket = installFakeWebSocket();
  originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: 'https://app.example' },
  });
  clock = FakeTimers.install({ now: 10_000 });
  const sessionHolder = await createSessionHolder();
  let renewal: ReturnType<CloudConnector['startRenewal']>;
  const candidate = {
    sessionId: 'session-9',
    token: testGrant('reentrant-cache-renewal'),
    expiresAt: 900_000,
  };
  const getSessionToken = mock(async () => candidate);
  const notify = mock(() => {
    renewal.resume();
  });
  const connector = new CloudConnector({
    url: 'wss://runtime.example/connect',
    sessionId: 'session-9',
    sessionToken: {
      sessionId: 'session-9',
      token: testGrant('reentrant-cache-incumbent'),
      expiresAt: 70_000,
    },
    sessionHolder,
    onSessionTokenReplaced: notify,
  });
  renewal = connector.startRenewal(getSessionToken);
  const connection = connector.connect(SessionId('session-9'));
  const socket = FakeWebSocket.instances.at(-1)!;
  socket.emitOpen();
  for (let i = 0; i < 100 && socket.sent.length === 0; i++) await Bun.sleep(1);
  socket.emitJson({
    type: 'runtime.ready',
    protocol: 'session-jwt-v2',
    projectId: 'project-1',
    sessionId: 'session-9',
    lifecycleGeneration: 1,
    connectionId: 'connection-9',
    bindingRevision: 1,
    tokenGeneration: 1,
    expiresAt: 70_000,
    resume: false,
  });
  await connection;
  await clock.tickAsync(0);
  await waitForSent(socket, 2);
  const replacement = JSON.parse(socket.sent[1] as string);
  socket.emitJson({
    type: 'runtime.token.replaced',
    protocol: 'session-jwt-v2',
    projectId: 'project-1',
    sessionId: 'session-9',
    lifecycleGeneration: 1,
    connectionId: 'connection-9',
    exchangeId: replacement.exchangeId,
    replacementId: replacement.replacementId,
    bindingRevision: 2,
    tokenGeneration: 2,
    expiresAt: candidate.expiresAt,
  });
  expect(notify).toHaveBeenCalledTimes(1);
  expect(getSessionToken).toHaveBeenCalledTimes(1);
  expect(renewal.status.state).toBe('scheduled');
  expect(clock.countTimers()).toBeGreaterThan(0);
  await connector.disconnect();
});

test('a retry signing across wall-clock rollback preserves candidate and waits until its due time', async () => {
  restoreSocket = installFakeWebSocket();
  originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: 'https://app.example' },
  });
  clock = FakeTimers.install({ now: 10_000 });
  const sessionHolder = await createSessionHolder();
  const candidate = {
    sessionId: 'session-10',
    token: testGrant('rollback-candidate'),
    expiresAt: 900_000,
  };
  const getSessionToken = mock(async () => candidate);
  const connector = new CloudConnector({
    url: 'wss://runtime.example/connect',
    sessionId: 'session-10',
    sessionToken: {
      sessionId: 'session-10',
      token: testGrant('rollback-incumbent'),
      expiresAt: 70_000,
    },
    sessionHolder,
  });
  connector.startRenewal(getSessionToken);
  const connection = connector.connect(SessionId('session-10'));
  const socket = FakeWebSocket.instances.at(-1)!;
  socket.emitOpen();
  for (let i = 0; i < 100 && socket.sent.length === 0; i++) await Bun.sleep(1);
  socket.emitJson({
    type: 'runtime.ready',
    protocol: 'session-jwt-v2',
    projectId: 'project-1',
    sessionId: 'session-10',
    lifecycleGeneration: 1,
    connectionId: 'connection-10',
    bindingRevision: 1,
    tokenGeneration: 1,
    expiresAt: 70_000,
    resume: false,
  });
  await connection;
  await clock.tickAsync(0);
  await waitForSent(socket, 2);
  const firstReplacement = JSON.parse(socket.sent[1] as string);
  const entered = deferred<void>();
  const release = deferred<void>();
  const nativeSign = crypto.subtle.sign.bind(crypto.subtle);
  let delayed = false;
  const signSpy = spyOn(crypto.subtle, 'sign').mockImplementation(
    async (algorithm, key, data) => {
      if (!delayed) {
        delayed = true;
        entered.resolve();
        await release.promise;
      }
      return nativeSign(algorithm, key, data);
    },
  );
  await clock.tickAsync(6_000);
  await entered.promise;
  clock.setSystemTime(14_000);
  release.resolve();
  await Bun.sleep(5);
  expect(socket.sent).toHaveLength(2);
  await clock.tickAsync(1_999);
  expect(socket.sent).toHaveLength(2);
  await clock.tickAsync(1);
  await waitForSent(socket, 3);
  signSpy.mockRestore();
  const retry = JSON.parse(socket.sent[2] as string);
  expect(retry).toMatchObject({
    exchangeId: firstReplacement.exchangeId,
    replacementId: firstReplacement.replacementId,
    token: firstReplacement.token,
  });
  expect(retry.proof).not.toBe(firstReplacement.proof);
  expect(getSessionToken).toHaveBeenCalledTimes(1);
  await connector.disconnect();
});

test('late replacement ACK commits active authority before reentrant cache connect/disconnect and leaves no stale expiry timer', async () => {
  restoreSocket = installFakeWebSocket();
  originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: 'https://app.example' },
  });
  clock = FakeTimers.install({ now: 10_000 });
  const sessionHolder = await createSessionHolder();
  const initialExpiresAt = 15_000;
  const candidate = {
    sessionId: 'session-11',
    token: testGrant('late-ack-replacement'),
    expiresAt: 900_000,
  };
  let connector!: CloudConnector;
  let reentrantConnect: Promise<void> | undefined;
  const notify = mock(() => {
    reentrantConnect = connector.connect(SessionId('session-11'));
    void connector.disconnect();
  });
  connector = new CloudConnector({
    url: 'wss://runtime.example/connect',
    sessionId: 'session-11',
    sessionToken: {
      sessionId: 'session-11',
      token: testGrant('late-ack-incumbent'),
      expiresAt: initialExpiresAt,
    },
    sessionHolder,
    onSessionTokenReplaced: notify,
  });
  connector.startRenewal(async () => candidate);
  const connection = connector.connect(SessionId('session-11'));
  const socket = FakeWebSocket.instances.at(-1)!;
  socket.emitOpen();
  await waitForSent(socket);
  socket.emitJson({
    type: 'runtime.ready',
    protocol: 'session-jwt-v2',
    projectId: 'project-1',
    sessionId: 'session-11',
    lifecycleGeneration: 1,
    connectionId: 'connection-11',
    bindingRevision: 1,
    tokenGeneration: 1,
    expiresAt: initialExpiresAt,
    resume: false,
  });
  await connection;
  await clock.tickAsync(0);
  await waitForSent(socket, 2);
  const replacement = JSON.parse(socket.sent[1] as string);
  await clock.tickAsync(5_001);
  expect(connector.authorization?.reason).toBe('expired');
  socket.emitJson({
    type: 'runtime.token.replaced',
    protocol: 'session-jwt-v2',
    projectId: 'project-1',
    sessionId: 'session-11',
    lifecycleGeneration: 1,
    connectionId: 'connection-11',
    exchangeId: replacement.exchangeId,
    replacementId: replacement.replacementId,
    bindingRevision: 2,
    tokenGeneration: 2,
    expiresAt: candidate.expiresAt,
  });
  expect(notify).toHaveBeenCalledTimes(1);
  await expect(reentrantConnect).resolves.toBeUndefined();
  expect(connector.ready).toBeNull();
  expect(clock.countTimers()).toBe(0);
});
