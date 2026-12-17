/** Explicit authorization request for an exact caller-owned session ID. */
export interface SessionTokenRequest {
  /** Operation for the customer's backend to authorize; never inferred from transport state. */
  operation: 'create' | 'reopen' | 'renew';
  /** Opaque caller identity, preserved without trimming or normalization. */
  sessionId: string;
}

/**
 * Ephemeral session authority with exactly three own enumerable fields:
 * `sessionId`, `token`, and `expiresAt`. Extra fields are rejected at runtime;
 * backend adapters must project these fields rather than return a larger response.
 */
export interface SessionTokenResult {
  /** Exact identity supplied in the corresponding request. */
  sessionId: string;
  /** Canonical unpadded base64url encoding of a 32-byte bearer secret; memory only. */
  token: string;
  /** Expiry as Unix epoch milliseconds; receipt never extends this deadline. */
  expiresAt: number;
}

/**
 * Customer backend boundary for operation-specific authorization and token acquisition.
 * Return only the exact three-field {@link SessionTokenResult} shape.
 */
export type GetSessionToken = (
  request: SessionTokenRequest,
) => Promise<SessionTokenResult>;

/** @internal Snapshot each untrusted field once before any authority can be attached. */
export function readSessionTokenResult(
  value: unknown,
  expectedSessionId: string,
  now: number,
): Readonly<SessionTokenResult> | null {
  try {
    if (
      typeof expectedSessionId !== 'string' ||
      expectedSessionId.trim().length === 0 ||
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value)
    )
      return null;
    const keys = Object.keys(value);
    if (
      keys.length !== 3 ||
      !['sessionId', 'token', 'expiresAt'].every((key) => keys.includes(key))
    )
      return null;
    const { sessionId, token, expiresAt } = value as SessionTokenResult;
    if (
      sessionId !== expectedSessionId ||
      typeof token !== 'string' ||
      !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(token) ||
      typeof expiresAt !== 'number' ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= 0 ||
      expiresAt <= now
    )
      return null;
    return Object.freeze({ sessionId, token, expiresAt });
  } catch {
    return null;
  }
}

/** @internal Prepares text only; transport readiness is a separate admission boundary. */
export function serializeSessionAuthentication(
  sessionId: string,
  result: SessionTokenResult,
  now: number,
): string {
  const snapshot = readSessionTokenResult(result, sessionId, now);
  if (!snapshot) throw new SessionTokenError('denied');
  const raw = JSON.stringify({
    type: 'runtime.authenticate',
    protocol: 'session-token-v1',
    sessionId: snapshot.sessionId,
    token: snapshot.token,
  });
  if (new TextEncoder().encode(raw).byteLength > 4_096) {
    throw new SessionTokenError('denied');
  }
  return raw;
}

const sessionTokenErrorMessages = {
  denied: 'Session access denied.',
  not_found: 'Session not found.',
  create_conflict: 'Session ID is unavailable.',
  temporary_failure: 'Session authority temporarily unavailable.',
  outcome_unknown: 'Session operation outcome unknown.',
} as const;

/** Sanitized callback outcomes; transport occupancy is not a callback error code. */
export type SessionTokenErrorCode = keyof typeof sessionTokenErrorMessages;

/** @internal Unknown lifecycle dispatch is not proof that no side effect occurred. */
export function sanitizeSessionTokenError(
  error: unknown,
  operation: SessionTokenRequest['operation'],
): SessionTokenError {
  try {
    if (error && typeof error === 'object') {
      const code = (error as { code?: unknown }).code;
      if (
        typeof code === 'string' &&
        Object.hasOwn(sessionTokenErrorMessages, code)
      ) {
        return new SessionTokenError(code as SessionTokenErrorCode);
      }
    }
  } catch {
    // Untrusted getters cannot supply evidence about operation effects.
  }
  return new SessionTokenError(
    operation === 'renew' ? 'temporary_failure' : 'outcome_unknown',
  );
}

/** Fixed-message callback failure without a raw response, bearer token or cause. */
export class SessionTokenError extends Error {
  /**
   * Creates a failure using only the canonical message for its code.
   * @throws If the code is not one of the five callback outcomes.
   */
  constructor(
    /** Bounded operation outcome, not an arbitrary backend error code. */
    readonly code: SessionTokenErrorCode,
  ) {
    if (
      typeof code !== 'string' ||
      !Object.hasOwn(sessionTokenErrorMessages, code)
    ) {
      throw new Error('Invalid session token error code.');
    }
    super(sessionTokenErrorMessages[code]);
    this.name = 'SessionTokenError';
  }
}
