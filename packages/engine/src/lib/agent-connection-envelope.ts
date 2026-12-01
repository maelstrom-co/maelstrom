import type {
  AcknowledgedAssistantMessage,
  ClientEnvelope,
  HistoryGetMessage,
  ServerEnvelope,
} from '@maelstrom-co/protocol';
import {
  AssistantInjectionMessage,
  AssistantMessageResultMessage,
  EngineErrorMessage,
  HistoryResponseMessage,
} from '@maelstrom-co/protocol';

import type { AgentConnection } from './agent-session/connection.js';
import { assertNever } from './assert-never.js';

/**
 * A client Envelope that {@link handleAgentConnectionEnvelope} answers from an
 * open {@link AgentConnection}: a history read, an acknowledged assistant
 * injection, or a legacy fire-and-forget assistant injection.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export type AgentConnectionEnvelope =
  | HistoryGetMessage
  | AcknowledgedAssistantMessage
  | AssistantInjectionMessage;

/**
 * Whether a decoded client Envelope is one that
 * {@link handleAgentConnectionEnvelope} answers from an open
 * {@link AgentConnection}. Hosts use it to route a frame to the connection
 * when one is open and to {@link import('./envelope-handler.js').handleEnvelope}
 * otherwise.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export function isAgentConnectionEnvelope(
  envelope: ClientEnvelope,
): envelope is AgentConnectionEnvelope {
  return (
    envelope.type === 'client.history.get' ||
    envelope.type === 'client.assistant_message.acknowledged' ||
    envelope.type === 'assistant_message'
  );
}

/**
 * Answers a history or assistant injection Envelope from an open
 * {@link AgentConnection}, the counterpart of
 * {@link import('./envelope-handler.js').handleEnvelope} for connections with
 * an Agent Session. The mapping, by frame type:
 *
 * - **`client.history.get`** → {@link AgentConnection.getHistory}, answered
 *   with a correlated `engine.history.response`.
 * - **`client.assistant_message.acknowledged`** →
 *   {@link AgentConnection.addAssistantMessage}. An accepted message answers a
 *   correlated `engine.assistant_message.result` with outcome `inserted` or
 *   `deduped`. A refusal answers a correlated `engine.error` carrying the
 *   refusal `code` and its user-safe text.
 * - **`assistant_message`** → {@link AgentConnection.addAssistantMessage},
 *   then always `null`. This legacy arm stays fire-and-forget.
 *
 * Never rejects. On the history and acknowledged arms, a thrown failure
 * answers a correlated `engine.error` with a fixed message, never the thrown
 * error's own text. The legacy arm answers `null` even when recording is
 * refused or throws.
 *
 * The caller must first confirm that `envelope.sessionId` is the
 * connection's session. A history read answers for the connection's own
 * session whatever the envelope says.
 *
 * @example
 * ```ts
 * // Per browser connection bound to `sessionId`: an open Agent Session
 * // answers history and injections from its transcript, otherwise the
 * // Engine's history store does.
 * const decoded = decodeClientEnvelope(raw);
 * const frame = isErr(decoded) ? null : decoded.value;
 * let reply: ServerEnvelope | null = null;
 * if (agentConnection && frame && isAgentConnectionEnvelope(frame)) {
 *   if (frame.sessionId === sessionId)
 *     reply = await handleAgentConnectionEnvelope(agentConnection, frame);
 *   // A legacy assistant_message stays fire-and-forget, even on a mismatch.
 *   else if (frame.type !== 'assistant_message')
 *     reply = EngineErrorMessage({
 *       requestId: frame.id,
 *       sessionId: frame.sessionId,
 *       code: 'session_mismatch',
 *       error: 'The frame belongs to a different session.',
 *     });
 * } else {
 *   reply = await handleEnvelope(engine, raw);
 * }
 * if (reply) ws.send(encodeEnvelope(reply));
 * ```
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export async function handleAgentConnectionEnvelope(
  connection: AgentConnection,
  envelope: AgentConnectionEnvelope,
): Promise<ServerEnvelope | null> {
  try {
    switch (envelope.type) {
      case 'client.history.get':
        return HistoryResponseMessage({
          requestId: envelope.id,
          entries: await connection.getHistory(),
        });

      case 'client.assistant_message.acknowledged': {
        const outcome = await connection.addAssistantMessage(
          AssistantInjectionMessage({
            sessionId: envelope.sessionId,
            id: envelope.id,
            timestamp: envelope.timestamp,
            content: envelope.content,
          }),
        );
        return outcome.ok
          ? AssistantMessageResultMessage({
              requestId: envelope.id,
              sessionId: envelope.sessionId,
              outcome: outcome.outcome,
            })
          : EngineErrorMessage({
              requestId: envelope.id,
              sessionId: envelope.sessionId,
              error: outcome.error,
              code: outcome.code,
            });
      }

      case 'assistant_message':
        try {
          await connection.addAssistantMessage(envelope);
        } catch {
          // Legacy injections are fire-and-forget even when recording fails.
        }
        return null;

      default:
        return assertNever(envelope, 'handleAgentConnectionEnvelope');
    }
  } catch {
    return EngineErrorMessage({
      requestId: envelope.id,
      sessionId: envelope.sessionId,
      error: FAILURE_MESSAGE,
    });
  }
}

const FAILURE_MESSAGE = 'The conversation could not be read or updated.';
