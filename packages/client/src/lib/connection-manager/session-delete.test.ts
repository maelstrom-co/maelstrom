import { expect, test, mock, spyOn } from 'bun:test';

import { SessionId } from '@maelstrom-co/protocol';

import {
  CloudConnector,
  Orchestrator,
  createSessionDeleteOwner,
} from '../../index.js';
import {
  testGrant,
  testHolderShape,
} from './connectors/__tests__/session-jwt-test-helpers.js';

const binding = {
  projectId: 'project',
  sessionId: 'session',
  operationId: '00000000-0000-4000-8000-000000000001',
  operation: 'delete' as const,
  expectedLifecycleGeneration: 1,
};
const deleted = {
  ...binding,
  resultLifecycleGeneration: 2,
  state: 'completed' as const,
  effects: {
    lifecycle: 'confirmed' as const,
    token: 'not_applicable' as const,
    accessFence: 'confirmed' as const,
    history: 'deleted' as const,
  },
};
function local() {
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: 'https://app.example' },
  });
  const connector = new CloudConnector({
    url: 'wss://runtime.example/connect',
    sessionId: 'session',
    sessionHolder: testHolderShape(),
    sessionToken: {
      sessionId: 'session',
      token: testGrant('session-grant'),
      expiresAt: Date.now() + 300000,
    },
  });
  const orchestrator = new Orchestrator(connector, {
    sessionId: SessionId('session'),
  });
  return { connector, orchestrator };
}
test('explicit delete retires work, output and renewal before exactly one callback', async () => {
  const installation = local();
  const callback = mock(async () => {
    await expect(
      installation.orchestrator.processIntent('late'),
    ).rejects.toThrow('disposed');
    await expect(
      installation.connector.connect(SessionId('session')),
    ).rejects.toThrow();
    return deleted;
  });
  const owner = createSessionDeleteOwner(binding, installation, callback);
  expect(callback).not.toHaveBeenCalled();
  const outcome = owner.delete();
  expect(owner.delete()).toBe(outcome);
  expect(await outcome).toEqual(deleted);
  expect(await owner.delete()).toEqual(deleted);
  expect(callback).toHaveBeenCalledTimes(1);
});
const canonicalUnknown = {
  ...binding,
  resultLifecycleGeneration: null,
  state: 'unknown' as const,
  effects: {
    lifecycle: 'unknown' as const,
    token: 'not_applicable' as const,
    accessFence: 'unknown' as const,
    history: 'unknown' as const,
  },
};
const malformedEnums = (
  ['state', 'lifecycle', 'token', 'accessFence', 'history'] as const
).flatMap((field) =>
  (['array', 'object', 'null'] as const).map((form) => [field, form] as const),
);
test.each(malformedEnums)(
  'rejects non-primitive %s enum (%s) as canonical unknown without replay',
  async (field, form) => {
    const installation = local();
    const value = structuredClone(canonicalUnknown);
    Object.assign(value, { state: 'pending' });
    if (field === 'lifecycle')
      Object.assign(value.effects, { accessFence: 'not_applicable' });
    if (field === 'accessFence')
      Object.assign(value, {
        resultLifecycleGeneration: 2,
        effects: {
          ...value.effects,
          lifecycle: 'confirmed',
          history: 'deleted',
        },
      });
    const primitive =
      field === 'state'
        ? 'completed'
        : field === 'token'
          ? 'not_applicable'
          : 'unknown';
    const malformed =
      form === 'array'
        ? [primitive]
        : form === 'object'
          ? { toString: () => primitive }
          : null;
    if (field === 'state') Object.assign(value, { state: malformed });
    else Object.assign(value.effects, { [field]: malformed });
    const callback = mock(async () => {
      await expect(
        installation.orchestrator.processIntent('late'),
      ).rejects.toThrow('disposed');
      await expect(
        installation.connector.connect(SessionId('session')),
      ).rejects.toThrow();
      return value;
    });
    const owner = createSessionDeleteOwner(binding, installation, callback);
    const outcome = owner.delete();
    expect(owner.delete()).toBe(outcome);
    expect(await outcome).toEqual(canonicalUnknown);
    expect(await owner.delete()).toBe(await outcome);
    expect(callback).toHaveBeenCalledTimes(1);
  },
);

test.each(['pending', 'unknown'] as const)(
  'preserves independent %s facts, without replay or remount reset',
  async (state) => {
    const callback = mock(async () => ({
      ...deleted,
      state,
      effects: { ...deleted.effects, accessFence: 'unknown' as const },
    }));
    const owner = createSessionDeleteOwner(binding, local(), callback);
    expect(await owner.delete()).toMatchObject({
      state,
      effects: { history: 'deleted', accessFence: 'unknown' },
    });
    await owner.delete();
    expect(callback).toHaveBeenCalledTimes(1);
  },
);
test.each([
  'foreign',
  'generation',
  'retained',
  'token',
  'incomplete',
  'not-started-deleted',
  'lost',
  'getter',
] as const)('rejects %s completion without replay', async (fault) => {
  const value = structuredClone(deleted);
  const callback = mock(async () => {
    if (fault === 'lost') throw Error('lost');
    if (fault === 'getter')
      Object.defineProperty(value, 'effects', {
        get() {
          throw Error('getter');
        },
      });
    if (fault === 'foreign')
      value.operationId = '00000000-0000-4000-8000-000000000002';
    if (fault === 'generation') value.resultLifecycleGeneration = 1;
    if (fault === 'retained')
      Object.assign(value.effects, { history: 'retained' });
    if (fault === 'token') Object.assign(value.effects, { token: 'issued' });
    if (fault === 'incomplete')
      Object.assign(value.effects, { accessFence: 'pending' });
    if (fault === 'not-started-deleted')
      Object.assign(value, {
        resultLifecycleGeneration: null,
        state: 'rejected',
        effects: {
          lifecycle: 'not_started',
          accessFence: 'not_applicable',
          history: 'deleted',
          token: 'not_applicable',
        },
      });
    return value;
  });
  const owner = createSessionDeleteOwner(binding, local(), callback);
  expect((await owner.delete()).state).toBe('unknown');
  await owner.delete();
  expect(callback).toHaveBeenCalledTimes(1);
});

test('captured delete survives connector replacement without retiring the replacement', async () => {
  const a = local();
  const b = local();
  const callback = mock(async () => deleted);
  const owner = createSessionDeleteOwner(binding, a, callback);
  a.orchestrator.setConnector(b.connector);
  const dispose = spyOn(a.orchestrator, 'dispose');
  const disconnectB = spyOn(b.connector, 'disconnect');
  const result = owner.delete();
  expect(await result).toEqual(deleted);
  expect(owner.delete()).toBe(result);
  expect(callback).toHaveBeenCalledTimes(1);
  expect(callback).toHaveBeenCalledWith(binding);
  await expect(a.connector.connect(SessionId('session'))).rejects.toThrow();
  expect(dispose).not.toHaveBeenCalled();
  expect(disconnectB).not.toHaveBeenCalled();
  await a.orchestrator.dispose();
  await b.orchestrator.dispose();
});

test('restoring the captured connector before delete retires the current runtime', async () => {
  const a = local();
  const b = local();
  const callback = mock(async () => deleted);
  const owner = createSessionDeleteOwner(binding, a, callback);
  a.orchestrator.setConnector(b.connector);
  a.orchestrator.setConnector(a.connector);
  expect(await owner.delete()).toEqual(deleted);
  await expect(a.orchestrator.processIntent('late')).rejects.toThrow(
    'disposed',
  );
  expect(callback).toHaveBeenCalledTimes(1);
  await b.orchestrator.dispose();
});

test('replacement and reentrant delete during captured connector retirement preserve B', async () => {
  const a = local();
  const b = local();
  const callback = mock(async () => {
    expect(owner.delete()).toBe(result);
    return deleted;
  });
  const owner = createSessionDeleteOwner(binding, a, callback);
  const retire = a.connector.retireSession.bind(a.connector);
  let reentrant: ReturnType<typeof owner.delete> | undefined;
  spyOn(a.connector, 'retireSession').mockImplementation((sessionId) => {
    retire(sessionId);
    a.orchestrator.setConnector(b.connector);
    reentrant = owner.delete();
  });
  const dispose = spyOn(a.orchestrator, 'dispose');
  const disconnectB = spyOn(b.connector, 'disconnect');
  const result = owner.delete();
  expect(reentrant).toBe(result);
  expect(await result).toEqual(deleted);
  expect(callback).toHaveBeenCalledTimes(1);
  expect(dispose).not.toHaveBeenCalled();
  expect(disconnectB).not.toHaveBeenCalled();
  await a.orchestrator.dispose();
  await b.orchestrator.dispose();
});

test('invalid initial installation rejects capture without a backend callback', async () => {
  const a = local();
  const b = local();
  const callback = mock(async () => deleted);
  const retireA = spyOn(a.connector, 'retireSession');
  const retireB = spyOn(b.connector, 'retireSession');
  const retireRuntime = spyOn(b.orchestrator, 'retireSession');
  const disposeA = spyOn(a.orchestrator, 'dispose');
  const disposeB = spyOn(b.orchestrator, 'dispose');
  expect(() =>
    createSessionDeleteOwner(
      binding,
      {
        connector: a.connector,
        orchestrator: b.orchestrator,
      },
      callback,
    ),
  ).toThrow('Session installation mismatch');
  expect(retireA).not.toHaveBeenCalled();
  expect(retireB).not.toHaveBeenCalled();
  expect(retireRuntime).not.toHaveBeenCalled();
  expect(disposeA).not.toHaveBeenCalled();
  expect(disposeB).not.toHaveBeenCalled();
  expect(callback).not.toHaveBeenCalled();
  await a.orchestrator.dispose();
  await b.orchestrator.dispose();
});

test('invalid captured session rejects delete without a backend callback', async () => {
  const a = local();
  const callback = mock(async () => deleted);
  const owner = createSessionDeleteOwner(
    { ...binding, sessionId: 'other' },
    a,
    callback,
  );
  const result = owner.delete();
  await expect(result).rejects.toThrow();
  expect(owner.delete()).toBe(result);
  expect(callback).not.toHaveBeenCalled();
  await a.orchestrator.dispose();
});

test.each([
  'pending',
  'unknown',
  'stale-generation',
  'malformed',
  'lost',
  'throw',
] as const)(
  'replacement retains %s outcome without refreshing or replaying delete',
  async (kind) => {
    const a = local();
    const b = local();
    const rejected = {
      ...binding,
      resultLifecycleGeneration: null,
      state: 'rejected' as const,
      effects: {
        lifecycle: 'not_started' as const,
        token: 'not_applicable' as const,
        accessFence: 'not_applicable' as const,
        history: 'unknown' as const,
      },
    };
    const callback = mock(() => {
      if (kind === 'throw') throw Error('synchronous failure');
      if (kind === 'lost') return Promise.reject(Error('lost'));
      if (kind === 'stale-generation') return Promise.resolve(rejected);
      if (kind === 'malformed')
        return Promise.resolve({ ...deleted, operationId: 'foreign' });
      return Promise.resolve({ ...deleted, state: kind });
    });
    const input = { ...binding };
    const owner = createSessionDeleteOwner(input, a, callback);
    input.expectedLifecycleGeneration = 99;
    a.orchestrator.setConnector(b.connector);
    const result = owner.delete();
    expect(await result).toEqual(
      kind === 'stale-generation'
        ? rejected
        : kind === 'pending' || kind === 'unknown'
          ? { ...deleted, state: kind }
          : canonicalUnknown,
    );
    expect(owner.delete()).toBe(result);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(binding);
    await a.orchestrator.dispose();
    await b.orchestrator.dispose();
  },
);
