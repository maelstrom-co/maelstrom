import {
  type AgentConnection,
  type AgentConnectionEnvelope,
  type Engine,
  handleAgentConnectionEnvelope,
  handleEnvelope,
} from '@maelstrom-co/engine';
import {
  AgentEventMessage,
  EngineErrorMessage,
  encodeEnvelope,
  type MessageId,
  type SessionId,
} from '@maelstrom-co/protocol';

export interface AgentTransport {
  readonly sessionId: SessionId;
  readonly connection: AgentConnection;
}

export function openAgentTransport(
  engine: Engine,
  sessionId: SessionId,
  send: (wire: string) => void,
): AgentTransport {
  const connection = engine.openConnection({
    sessionId,
    user: null,
    capabilities: [],
  });
  connection.subscribe((event) => {
    send(encodeEnvelope(AgentEventMessage({ sessionId, event })));
  });
  return { sessionId, connection };
}

export function encodeSessionMismatch(envelope: {
  readonly id: MessageId;
  readonly sessionId: SessionId;
}): string {
  return encodeEnvelope(
    EngineErrorMessage({
      sessionId: envelope.sessionId,
      requestId: envelope.id,
      code: 'session_mismatch',
      error: 'The input belongs to a different session.',
    }),
  );
}

export async function answerAgentConnectionEnvelope(
  engine: Engine,
  connection: AgentConnection,
  envelope: AgentConnectionEnvelope,
  frame: unknown,
): Promise<string | null> {
  const reply = await handleAgentConnectionEnvelope(connection, envelope);
  // A chart_request still plans from the Engine history store, so an
  // injection the transcript accepted is mirrored there too. The store's
  // own outcome never reaches the client.
  if (envelope.type !== 'client.history.get' && reply?.type !== 'engine.error')
    await handleEnvelope(engine, frame);
  return reply ? encodeEnvelope(reply) : null;
}
