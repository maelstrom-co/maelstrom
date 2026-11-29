import { expect, test, mock } from 'bun:test';

import { SessionId } from '@maelstrom-co/protocol';

import {
  CloudConnector,
  Orchestrator,
  createSessionCloseOwner,
} from '../../index.js';

const binding = {
  projectId: 'project',
  sessionId: 'session',
  operationId: '00000000-0000-4000-8000-000000000001',
  operation: 'close' as const,
  expectedLifecycleGeneration: 1,
};
const closed = {
  ...binding,
  resultLifecycleGeneration: 2,
  state: 'completed' as const,
  effects: {
    lifecycle: 'confirmed' as const,
    token: 'not_applicable' as const,
    accessFence: 'confirmed' as const,
    history: 'retained' as const,
  },
};
function local() {
  const connector = new CloudConnector({
    url: 'wss://runtime.example/connect',
    sessionId: 'session',
    sessionToken: {
      sessionId: 'session',
      token: 'A'.repeat(43),
      expiresAt: Date.now() + 300000,
    },
  });
  const orchestrator = new Orchestrator(connector, {
    sessionId: SessionId('session'),
  });
  return { connector, orchestrator };
}
test('explicit close synchronously retires local work before one remote callback and retains its receipt', async () => {
  const owner = local();
  let release!: (value: typeof closed) => void;
  const callback = mock(
    () =>
      new Promise<typeof closed>((resolve) => {
        release = resolve;
      }),
  );
  const close = createSessionCloseOwner(binding, owner, callback);
  expect(callback).not.toHaveBeenCalled();
  const result = close.close();
  await expect(owner.orchestrator.processIntent('late')).rejects.toThrow(
    'disposed',
  );
  await expect(owner.connector.connect(SessionId('session'))).rejects.toThrow();
  expect(close.close()).toBe(result);
  await Promise.resolve();
  expect(callback).toHaveBeenCalledTimes(1);
  release(closed);
  expect(await result).toEqual(closed);
  expect(await close.close()).toEqual(closed);
});
test.each(['pending', 'unknown'] as const)(
  'preserves remote %s distinctly from irreversible local retirement',
  async (state) => {
    const owner = local();
    const close = createSessionCloseOwner(binding, owner, async () => ({
      ...closed,
      state,
    }));
    expect((await close.close()).state).toBe(state);
    await expect(owner.orchestrator.processIntent('late')).rejects.toThrow(
      'disposed',
    );
  },
);
test.each([
  'foreign-id',
  'foreign-generation',
  'token-purpose',
  'incomplete-completion',
] as const)('never trusts %s as a close receipt', async (fault) => {
  const owner = local();
  const value = structuredClone(closed);
  if (fault === 'foreign-id')
    value.operationId = '00000000-0000-4000-8000-000000000002';
  if (fault === 'foreign-generation') value.resultLifecycleGeneration = 9;
  if (fault === 'token-purpose')
    Object.assign(value.effects, { token: 'issued' });
  if (fault === 'incomplete-completion')
    Object.assign(value.effects, { accessFence: 'pending' });
  const callback = mock(async () => value);
  const close = createSessionCloseOwner(binding, owner, callback);
  expect((await close.close()).state).toBe('unknown');
  await close.close();
  expect(callback).toHaveBeenCalledTimes(1);
});
test('lost callback stays unknown, is not replayed and never restores local authority', async () => {
  const owner = local();
  const callback = mock(async () => {
    throw Error('lost');
  });
  const close = createSessionCloseOwner(binding, owner, callback);
  expect(await close.close()).toMatchObject({
    state: 'unknown',
    effects: {
      lifecycle: 'unknown',
      token: 'not_applicable',
      accessFence: 'unknown',
      history: 'unknown',
    },
  });
  await close.close();
  expect(callback).toHaveBeenCalledTimes(1);
  await expect(owner.connector.connect(SessionId('session'))).rejects.toThrow();
});
