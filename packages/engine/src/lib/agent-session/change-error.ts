import {
  AGENT_WIRE_VERSION,
  type AgentErrorEvent,
  type ChangeId,
} from '@maelstrom-co/protocol';

/** Builds the agent `error` event that refuses a `ui_applied` input. */
export function changeError(
  changeId: ChangeId,
  code: string,
  error: string,
): AgentErrorEvent {
  return { type: 'error', version: AGENT_WIRE_VERSION, changeId, code, error };
}
