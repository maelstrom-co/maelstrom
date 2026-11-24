import { createSessionTokenIntent } from './session-token-intent.js';
import type {
  GetSessionToken,
  SessionTokenRequest,
  SessionTokenResult,
} from './session-token.js';

/**
 * Starts one explicit application-authorized token intent, not a transport retry.
 * Each call is a new intent. Retain and share its promise/result above consumers;
 * reconstructing a transport never requires repeating create or reopen.
 * @throws If caller identity or the explicit operation is invalid, before callback work.
 */
export function prepareSessionToken(
  request: SessionTokenRequest,
  getSessionToken: GetSessionToken,
): Promise<Readonly<SessionTokenResult>> {
  return createSessionTokenIntent(request)(getSessionToken);
}
