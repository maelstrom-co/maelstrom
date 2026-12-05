import { describe, expect, test } from 'bun:test';

import {
  type GetSessionToken,
  SessionTokenError as PublicSessionTokenError,
  type SessionTokenErrorCode,
  type SessionTokenRequest,
  type SessionTokenResult,
} from '../../index.js';
import {
  serializeSessionAuthentication,
  SessionTokenError,
} from './session-token.js';

describe('serializeSessionAuthentication', () => {
  test('prepares exactly the four-field authentication frame without sending it', () => {
    const raw = serializeSessionAuthentication(
      'thread-1',
      {
        sessionId: 'thread-1',
        token: 'A'.repeat(43),
        expiresAt: 2_000,
      },
      1_000,
    );
    expect(raw).toBe(
      '{"type":"runtime.authenticate","protocol":"session-token-v1","sessionId":"thread-1","token":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}',
    );
  });
});

describe('session authentication wire budget', () => {
  test.each([
    'x'.repeat(3_966),
    'é'.repeat(1_983),
    `x${'\n'.repeat(1_982)}y`,
    '\ud800'.repeat(661),
  ])(
    'accepts 4096 serialized UTF-8 bytes and rejects the next byte',
    (sessionId) => {
      const result = { sessionId, token: 'A'.repeat(43), expiresAt: 2_000 };
      const raw = serializeSessionAuthentication(sessionId, result, 1_000);
      expect(new TextEncoder().encode(raw).byteLength).toBe(4_096);
      expect(() =>
        serializeSessionAuthentication(
          `${sessionId}x`,
          { ...result, sessionId: `${sessionId}x` },
          1_000,
        ),
      ).toThrow('Session access denied.');
    },
  );

  test.each([' é/e\u0301 😀 ', 'a\ud800b\udfffc', 'a"\\\n\u0000b'])(
    'preserves exact UTF-16 identity through JSON escaping',
    (sessionId) => {
      const raw = serializeSessionAuthentication(
        sessionId,
        {
          sessionId,
          token: 'A'.repeat(43),
          expiresAt: 2_000,
        },
        1_000,
      );
      expect(JSON.parse(raw)).toEqual({
        type: 'runtime.authenticate',
        protocol: 'session-token-v1',
        sessionId,
        token: 'A'.repeat(43),
      });
    },
  );
});

describe('session token attachment validation', () => {
  const valid = {
    sessionId: 'thread-1',
    token: 'A'.repeat(43),
    expiresAt: 2_000,
  };

  test('accepts an exact plain projection independently of field order', () => {
    expect(() =>
      serializeSessionAuthentication(
        'thread-1',
        {
          expiresAt: valid.expiresAt,
          token: valid.token,
          sessionId: valid.sessionId,
        },
        1_000,
      ),
    ).not.toThrow();
  });

  test.each([
    ['missing identity', { ...valid, sessionId: undefined }],
    ['blank identity', { ...valid, sessionId: ' \t' }],
    ['different identity', { ...valid, sessionId: 'thread-2' }],
    ['short token', { ...valid, token: 'A'.repeat(42) }],
    ['padded token', { ...valid, token: `${'A'.repeat(43)}=` }],
    [
      'noncanonical token padding bits',
      { ...valid, token: `${'A'.repeat(42)}B` },
    ],
    ['invalid token alphabet', { ...valid, token: `${'A'.repeat(42)}+` }],
    ['expired token', { ...valid, expiresAt: 1_000 }],
    ['fractional expiry', { ...valid, expiresAt: 2_000.5 }],
    ['unsafe expiry', { ...valid, expiresAt: Number.MAX_SAFE_INTEGER + 1 }],
    ['nonfinite expiry', { ...valid, expiresAt: Infinity }],
    ['missing expiry', { sessionId: 'thread-1', token: valid.token }],
    ['extra result field', { ...valid, projectKey: 'raw-secret' }],
    ['extra backend metadata', { ...valid, tokenType: 'Bearer' }],
    [
      'metadata replacing an enumerable required field',
      Object.defineProperty(
        { sessionId: valid.sessionId, token: valid.token, tokenType: 'Bearer' },
        'expiresAt',
        { value: valid.expiresAt, enumerable: false },
      ),
    ],
    ['inherited result fields', Object.create(valid)],
    ['non-object result', null],
    [
      'throwing result getter',
      {
        ...valid,
        get token() {
          throw new Error('raw-secret');
        },
      },
    ],
    [
      'throwing result proxy',
      new Proxy(valid, {
        ownKeys() {
          throw 'raw-secret';
        },
      }),
    ],
  ])('rejects %s with a sanitized integration failure', (_label, value) => {
    try {
      serializeSessionAuthentication(
        'thread-1',
        value as SessionTokenResult,
        1_000,
      );
      throw new Error('Unexpected attachment');
    } catch (error) {
      expect(error).toBeInstanceOf(SessionTokenError);
      expect((error as SessionTokenError).code).toBe('denied');
      expect((error as Error).message).toBe('Session access denied.');
      expect((error as Error).cause).toBeUndefined();
    }
  });
});

describe('SessionTokenError', () => {
  test('exposes the callback contract and error from the client entrypoint', async () => {
    const request: SessionTokenRequest = {
      operation: 'renew',
      sessionId: 'thread-1',
    };
    const callback: GetSessionToken = async ({ sessionId }) => ({
      sessionId,
      token: 'A'.repeat(43),
      expiresAt: 2_000,
    });
    const result: SessionTokenResult = await callback(request);
    const code: SessionTokenErrorCode = 'denied';
    expect(PublicSessionTokenError).toBe(SessionTokenError);
    expect(result.sessionId).toBe(request.sessionId);
    expect(new PublicSessionTokenError(code).code).toBe('denied');
  });

  test.each(['session_occupied', '__proto__', 'toString', '', undefined])(
    'rejects codes outside the five callback outcomes',
    (code) => {
      expect(() => new SessionTokenError(code as never)).toThrow(
        'Invalid session token error code.',
      );
    },
  );

  test.each([
    ['denied', 'Session access denied.'],
    ['not_found', 'Session not found.'],
    ['create_conflict', 'Session ID is unavailable.'],
    ['temporary_failure', 'Session authority temporarily unavailable.'],
    ['outcome_unknown', 'Session operation outcome unknown.'],
  ] as const)('uses the fixed message for %s', (code, message) => {
    const error = new SessionTokenError(code);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('SessionTokenError');
    expect(error.code).toBe(code);
    expect(error.message).toBe(message);
    expect(error.cause).toBeUndefined();
  });
});
