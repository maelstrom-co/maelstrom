import {
  type GetSessionToken,
  readSessionTokenResult,
  sanitizeSessionTokenError,
  SessionTokenError,
  type SessionTokenRequest,
  type SessionTokenResult,
} from './session-token.js';

/** @internal One explicitly captured intent, independent of callback or transport identity. */
export function createSessionTokenIntent(
  request: SessionTokenRequest,
): (getSessionToken: GetSessionToken) => Promise<Readonly<SessionTokenResult>> {
  const captured = captureRequest(request);
  let settlement: Promise<Readonly<SessionTokenResult>> | undefined;
  let validated: Readonly<SessionTokenResult> | undefined;
  return (getSessionToken) => {
    if (validated && validated.expiresAt <= Date.now()) {
      validated = undefined;
      settlement = Promise.reject(new SessionTokenError('denied'));
    }
    settlement ??= Promise.resolve()
      .then(() => getSessionToken(captured))
      .then((value) => {
        const result = readSessionTokenResult(
          value,
          captured.sessionId,
          Date.now(),
        );
        if (!result)
          throw sanitizeSessionTokenError(undefined, captured.operation);
        validated = result;
        return result;
      })
      .catch((error: unknown) => {
        throw sanitizeSessionTokenError(error, captured.operation);
      });
    return settlement;
  };
}

function captureRequest(
  request: SessionTokenRequest,
): Readonly<SessionTokenRequest> {
  try {
    if (
      !request ||
      typeof request !== 'object' ||
      Array.isArray(request) ||
      Object.keys(request).length !== 2 ||
      !Object.hasOwn(request, 'sessionId') ||
      !Object.hasOwn(request, 'operation')
    )
      throw new SessionTokenError('denied');
    const { sessionId, operation } = request;
    if (
      typeof sessionId !== 'string' ||
      sessionId.trim().length === 0 ||
      !['create', 'reopen', 'renew'].includes(operation)
    )
      throw new SessionTokenError('denied');
    return Object.freeze({ sessionId, operation });
  } catch {
    throw new SessionTokenError('denied');
  }
}
