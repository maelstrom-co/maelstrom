import { describe, expect, mock, spyOn, test } from 'bun:test';

import { createSessionTokenIntent } from './session-token-intent.js';
import {
  type GetSessionToken,
  serializeSessionAuthentication,
  SessionTokenError,
  type SessionTokenRequest,
  type SessionTokenResult,
} from './session-token.js';

describe('createSessionTokenIntent', () => {
  test.each([
    ['missing request', undefined],
    ['missing identity', { operation: 'create' }],
    ['blank identity', { operation: 'create', sessionId: ' \t\n' }],
    ['missing operation', { sessionId: 'thread-1' }],
    ['invalid operation', { sessionId: 'thread-1', operation: 'close' }],
    [
      'extra request field',
      { sessionId: 'thread-1', operation: 'create', projectKey: 'raw-secret' },
    ],
    [
      'throwing request field',
      {
        operation: 'create',
        get sessionId() {
          throw new Error('raw-secret');
        },
      },
    ],
  ])('rejects %s before callback work', (_label, request) => {
    const callback = mock<GetSessionToken>(async () => {
      throw new Error('must not run');
    });
    expect(() =>
      createSessionTokenIntent(request as SessionTokenRequest)(callback),
    ).toThrow(new SessionTokenError('denied'));
    expect(callback).toHaveBeenCalledTimes(0);
  });

  test.each([
    ['create', 'outcome_unknown', 'Session operation outcome unknown.'],
    ['reopen', 'outcome_unknown', 'Session operation outcome unknown.'],
    [
      'renew',
      'temporary_failure',
      'Session authority temporarily unavailable.',
    ],
  ] as const)(
    'retains an unknown %s settlement without replay or raw failure',
    async (operation, code, message) => {
      const prepare = createSessionTokenIntent({
        sessionId: 'thread-1',
        operation,
      });
      const raw = {
        get code() {
          throw new Error('raw-secret');
        },
        body: 'raw-secret',
      };
      const callback = mock<GetSessionToken>(() => {
        throw raw;
      });
      const replacement = mock<GetSessionToken>(async () => {
        throw new Error('must not replay');
      });
      const first = prepare(callback);
      const error = await first.catch((failure: unknown) => failure);
      expect(error).toBeInstanceOf(SessionTokenError);
      expect(error).toMatchObject({ code, message });
      expect((error as Error).cause).toBeUndefined();
      expect(prepare(replacement)).toBe(first);
      expect(
        await prepare(replacement).catch((failure: unknown) => failure),
      ).toBe(error);
      expect(callback).toHaveBeenCalledTimes(1);
      expect(replacement).toHaveBeenCalledTimes(0);
    },
  );

  test.each([
    ['denied', 'Session access denied.'],
    ['not_found', 'Session not found.'],
    ['create_conflict', 'Session ID is unavailable.'],
    ['temporary_failure', 'Session authority temporarily unavailable.'],
    ['outcome_unknown', 'Session operation outcome unknown.'],
  ] as const)(
    'preserves known callback code %s without reading raw messages or causes',
    async (code, message) => {
      const prepare = createSessionTokenIntent({
        sessionId: 'thread-1',
        operation: 'create',
      });
      const raw = new SessionTokenError(code);
      Object.defineProperties(raw, {
        message: {
          get() {
            throw new Error('raw-secret');
          },
        },
        cause: {
          get() {
            throw new Error('raw-secret');
          },
        },
      });
      const error = await prepare(async () => {
        throw raw;
      }).catch((failure: unknown) => failure);
      expect(error).not.toBe(raw);
      expect(error).toMatchObject({ code, message });
      expect((error as Error).cause).toBeUndefined();
    },
  );

  test.each(['create', 'reopen', 'renew'] as const)(
    'rejects an unattachable %s result without acquiring another token',
    async (operation) => {
      for (const invalid of [
        {
          sessionId: 'different',
          token: 'A'.repeat(43),
          expiresAt: Date.now() + 60_000,
        },
        {
          sessionId: 'thread-1',
          token: 'A'.repeat(42),
          expiresAt: Date.now() + 60_000,
        },
        {
          sessionId: 'thread-1',
          token: 'A'.repeat(43),
          expiresAt: Date.now() - 1,
        },
        {
          sessionId: 'thread-1',
          get token(): string {
            throw new Error('raw-secret');
          },
          expiresAt: Date.now() + 60_000,
        },
      ]) {
        const prepare = createSessionTokenIntent({
          sessionId: 'thread-1',
          operation,
        });
        const callback = mock<GetSessionToken>(async () => invalid);
        const first = prepare(callback);
        const error = await first.catch((failure: unknown) => failure);
        expect(error).toBeInstanceOf(SessionTokenError);
        expect((error as SessionTokenError).code).toBe(
          operation === 'renew' ? 'temporary_failure' : 'outcome_unknown',
        );
        expect(prepare(callback)).toBe(first);
        expect(callback).toHaveBeenCalledTimes(1);
      }
    },
  );

  test('rejects expired retained authority without repeating a settled create', async () => {
    const clock = spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      const prepare = createSessionTokenIntent({
        sessionId: 'thread-1',
        operation: 'create',
      });
      const callback = mock<GetSessionToken>(async () => ({
        sessionId: 'thread-1',
        token: 'A'.repeat(43),
        expiresAt: 2_000,
      }));
      await prepare(callback);
      clock.mockReturnValue(2_000);
      const expired = prepare(callback);
      await expect(expired).rejects.toMatchObject({
        code: 'denied',
        message: 'Session access denied.',
      });
      expect(prepare(callback)).toBe(expired);
      expect(callback).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  test('retains an immutable validated snapshot, not mutable callback-owned getters', async () => {
    const prepare = createSessionTokenIntent({
      sessionId: 'thread-1',
      operation: 'create',
    });
    let tokenReads = 0;
    const raw = {
      sessionId: 'thread-1',
      get token() {
        tokenReads++;
        return tokenReads === 1 ? 'A'.repeat(43) : 'B'.repeat(43);
      },
      expiresAt: Date.now() + 60_000,
    };
    const callback = mock<GetSessionToken>(async () => raw);
    const result = await prepare(callback);
    raw.sessionId = 'mutated';
    raw.expiresAt = 1;
    expect(result).not.toBe(raw);
    expect(result.sessionId).toBe('thread-1');
    expect(result.token).toBe('A'.repeat(43));
    expect(Object.isFrozen(result)).toBe(true);
    expect(await prepare(callback)).toBe(result);
    expect(tokenReads).toBe(1);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  test('prepares data without browser persistence or socket creation', async () => {
    const forbidden = mock(() => {
      throw new Error('Browser side effect');
    });
    const descriptors = new Map<string, PropertyDescriptor | undefined>();
    try {
      for (const name of [
        'localStorage',
        'sessionStorage',
        'indexedDB',
        'WebSocket',
      ]) {
        descriptors.set(
          name,
          Object.getOwnPropertyDescriptor(globalThis, name),
        );
        Object.defineProperty(globalThis, name, {
          configurable: true,
          get: forbidden,
        });
      }
      const prepare = createSessionTokenIntent({
        sessionId: 'thread-1',
        operation: 'renew',
      });
      const result = await prepare(async () => ({
        sessionId: 'thread-1',
        token: 'A'.repeat(43),
        expiresAt: Date.now() + 60_000,
      }));
      expect(
        JSON.parse(
          serializeSessionAuthentication('thread-1', result, Date.now()),
        ).type,
      ).toBe('runtime.authenticate');
      expect(forbidden).toHaveBeenCalledTimes(0);
    } finally {
      for (const [name, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    }
  });

  test('captures explicit identity and operation, sharing one promise across concurrent and reentrant consumers', async () => {
    const request: SessionTokenRequest = {
      sessionId: ' exact/é\ud800 ',
      operation: 'create',
    };
    const prepare = createSessionTokenIntent(request);
    const result = {
      sessionId: request.sessionId,
      token: 'A'.repeat(43),
      expiresAt: Date.now() + 60_000,
    };
    let reentrant: Promise<Readonly<SessionTokenResult>> | undefined;
    const replacement = mock<GetSessionToken>(async () => result);
    const callback = mock<GetSessionToken>(async (captured) => {
      expect(captured).toEqual({
        sessionId: ' exact/é\ud800 ',
        operation: 'create',
      });
      reentrant = prepare(replacement);
      return result;
    });
    request.sessionId = 'changed-before-async';
    request.operation = 'renew';
    expect(callback).toHaveBeenCalledTimes(0);
    const first = prepare(callback);
    const concurrent = prepare(replacement);
    const received = await first;
    expect(concurrent).toBe(first);
    expect(reentrant).toBe(first);
    expect(prepare(replacement)).toBe(first);
    expect(await concurrent).toBe(received);
    expect(received).toEqual(result);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(replacement).toHaveBeenCalledTimes(0);
  });
});

test.each(['create', 'reopen', 'renew'] as const)(
  'checks expiry after callback getters for %s without replay',
  async (operation) => {
    const now = spyOn(Date, 'now').mockReturnValue(10_000);
    const callback = mock(async () => ({
      sessionId: 'thread-1',
      get token() {
        now.mockReturnValue(20_000);
        return 'A'.repeat(43);
      },
      expiresAt: 20_000,
    }));
    try {
      const intent = createSessionTokenIntent({
        operation,
        sessionId: 'thread-1',
      });
      await expect(intent(callback)).rejects.toMatchObject({
        code: operation === 'renew' ? 'temporary_failure' : 'outcome_unknown',
      });
      await expect(intent(callback)).rejects.toBeInstanceOf(SessionTokenError);
      expect(callback).toHaveBeenCalledTimes(1);
    } finally {
      now.mockRestore();
    }
  },
);
