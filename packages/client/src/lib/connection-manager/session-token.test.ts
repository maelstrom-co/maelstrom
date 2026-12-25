import { describe, expect, test } from 'bun:test';

import {
  type GetSessionToken,
  SessionTokenError as PublicSessionTokenError,
  type SessionTokenErrorCode,
  type SessionTokenRequest,
  type SessionTokenResult,
} from '../../index.js';
import { readSessionTokenResult, SessionTokenError } from './session-token.js';

describe('session token attachment validation', () => {
  const valid = {
    sessionId: 'thread-1',
    token: 'a.eyJqdGkiOiJncmFudC0xIn0.c',
    expiresAt: 2_000,
  };

  test('accepts an exact plain projection independently of field order', () => {
    expect(
      readSessionTokenResult(
        {
          expiresAt: valid.expiresAt,
          token: valid.token,
          sessionId: valid.sessionId,
        },
        'thread-1',
        1_000,
      ),
    ).toEqual(valid);
  });

  test.each([
    ['missing identity', { ...valid, sessionId: undefined }],
    ['blank identity', { ...valid, sessionId: ' \t' }],
    ['different identity', { ...valid, sessionId: 'thread-2' }],
    ['old opaque token format', { ...valid, token: 'A'.repeat(43) }],
    ['malformed JWT', { ...valid, token: 'a.b' }],
    ['expired token', { ...valid, expiresAt: 1_000 }],
    ['fractional expiry', { ...valid, expiresAt: 2_000.5 }],
    ['unsafe expiry', { ...valid, expiresAt: Number.MAX_SAFE_INTEGER + 1 }],
    ['nonfinite expiry', { ...valid, expiresAt: Infinity }],
    ['missing expiry', { sessionId: 'thread-1', token: valid.token }],
    ['extra result field', { ...valid, projectKey: 'raw-secret' }],
    [
      'non-enumerable required field',
      Object.defineProperty(
        { token: valid.token, expiresAt: valid.expiresAt },
        'sessionId',
        {
          value: valid.sessionId,
          enumerable: false,
        },
      ),
    ],
    [
      'throwing required getter',
      Object.defineProperty({ ...valid }, 'token', {
        get() {
          throw new Error('raw-secret');
        },
      }),
    ],
    [
      'throwing proxy ownKeys',
      new Proxy(valid, {
        ownKeys() {
          throw new Error('raw-secret');
        },
      }),
    ],
    ['inherited result fields', Object.create(valid)],
    ['non-object result', null],
  ])('rejects %s with a null projection', (_label, value) => {
    expect(readSessionTokenResult(value, 'thread-1', 1_000)).toBeNull();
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
      token: 'a.eyJqdGkiOiJncmFudC0xIn0.c',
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
