export type ElevenLabsFrame =
  | {
      /** Conversation metadata discriminator. */
      readonly type: 'metadata';
      /** Negotiated input audio format identifier. */
      readonly user_input_audio_format: unknown;
      /** Negotiated output audio format identifier. */
      readonly agent_output_audio_format: unknown;
    }
  | {
      /** Provider keepalive discriminator. */
      readonly type: 'ping';
      /** Provider ping identity to echo in a pong. */
      readonly event_id: number;
    }
  | {
      /** Playback-interruption discriminator. */
      readonly type: 'interruption';
      /** Boundary after which output audio remains current. */
      readonly event_id: number;
    }
  | {
      /** Output-audio discriminator. */
      readonly type: 'audio';
      /** Provider event identity, when supplied. */
      readonly event_id?: number;
      /** Base64-encoded audio samples. */
      readonly audio_base_64: string;
    }
  | {
      /** Native client-tool call discriminator. */
      readonly type: 'client_tool_call';
      /** Provider-owned identifier used for the matching result. */
      readonly tool_call_id: string;
      /** Configured native tool name. */
      readonly tool_name: string;
      /** Parsed structured tool arguments. */
      readonly parameters: unknown;
    }
  | {
      /** Final user transcription discriminator. */
      readonly type: 'user_transcription';
      /** Provider event identity. */
      readonly event_id: number;
      /** Recognized user text. */
      readonly text: string;
    }
  | {
      /** Final assistant response discriminator. */
      readonly type: 'agent_response';
      /** Provider event identity. */
      readonly event_id: number;
      /** Provider response identity, when supplied. */
      readonly response_id?: string;
      /** Assistant response text. */
      readonly text: string;
    }
  | {
      /** Correction to an earlier assistant response. */
      readonly type: 'agent_response_correction';
      /** Correction event identity. */
      readonly event_id: number;
      /** Provider response identity, when supplied. */
      readonly response_id?: string;
      /** Original response text used only for legacy correlation. */
      readonly original_agent_response: string;
      /** Corrected assistant response text. */
      readonly text: string;
    }
  | {
      /** Safe provider error discriminator; no raw provider details are kept. */
      readonly type: 'error';
    };

/** Parses supported ElevenAgents messages and never retains raw payloads. */
export function parseFrame(value: string): ElevenLabsFrame | undefined {
  if (value.length > 1_000_000) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || typeof parsed.type !== 'string') return undefined;
  const initiation = isRecord(parsed.conversation_initiation_metadata_event)
    ? parsed.conversation_initiation_metadata_event
    : parsed;
  const nested = isRecord(parsed.audio_event) ? parsed.audio_event : parsed;
  switch (parsed.type) {
    case 'conversation_initiation_metadata':
      return {
        type: 'metadata',
        user_input_audio_format: initiation.user_input_audio_format,
        agent_output_audio_format: initiation.agent_output_audio_format,
      };
    case 'ping':
      return isRecord(parsed.ping_event) &&
        isEventId(parsed.ping_event.event_id)
        ? { type: 'ping', event_id: Number(parsed.ping_event.event_id) }
        : undefined;
    case 'interruption':
      return isRecord(parsed.interruption_event) &&
        isEventId(parsed.interruption_event.event_id)
        ? {
            type: 'interruption',
            event_id: Number(parsed.interruption_event.event_id),
          }
        : undefined;
    case 'audio':
      if ('event_id' in nested && !isEventId(nested.event_id)) return undefined;
      return typeof nested.audio_base_64 === 'string' &&
        nested.audio_base_64.length > 0 &&
        nested.audio_base_64.length < 1_000_000 &&
        /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
          nested.audio_base_64,
        )
        ? {
            type: 'audio',
            ...(isEventId(nested.event_id)
              ? { event_id: nested.event_id }
              : {}),
            audio_base_64: nested.audio_base_64,
          }
        : undefined;
    case 'client_tool_call': {
      const call = parsed.client_tool_call;
      return isRecord(call) &&
        typeof call.tool_call_id === 'string' &&
        call.tool_call_id.length > 0 &&
        call.tool_call_id.length <= 256 &&
        typeof call.tool_name === 'string' &&
        isRecord(call.parameters) &&
        hasSafeToolParameters(call.parameters)
        ? {
            type: 'client_tool_call',
            tool_call_id: call.tool_call_id,
            tool_name: call.tool_name,
            parameters: call.parameters,
          }
        : undefined;
    }
    case 'user_transcript':
      return isRecord(parsed.user_transcription_event) &&
        typeof parsed.user_transcription_event.user_transcript === 'string' &&
        isEventId(parsed.user_transcription_event.event_id)
        ? {
            type: 'user_transcription',
            event_id: Number(parsed.user_transcription_event.event_id),
            text: parsed.user_transcription_event.user_transcript,
          }
        : undefined;
    case 'agent_response':
      return isRecord(parsed.agent_response_event) &&
        typeof parsed.agent_response_event.agent_response === 'string' &&
        isEventId(parsed.agent_response_event.event_id) &&
        (parsed.agent_response_event.response_id === undefined ||
          isResponseId(parsed.agent_response_event.response_id))
        ? {
            type: 'agent_response',
            event_id: Number(parsed.agent_response_event.event_id),
            ...(isResponseId(parsed.agent_response_event.response_id)
              ? { response_id: parsed.agent_response_event.response_id }
              : {}),
            text: parsed.agent_response_event.agent_response,
          }
        : undefined;
    case 'agent_response_correction':
      return isRecord(parsed.agent_response_correction_event) &&
        typeof parsed.agent_response_correction_event
          .corrected_agent_response === 'string' &&
        isEventId(parsed.agent_response_correction_event.event_id) &&
        typeof parsed.agent_response_correction_event
          .original_agent_response === 'string' &&
        (parsed.agent_response_correction_event.response_id === undefined ||
          isResponseId(parsed.agent_response_correction_event.response_id))
        ? {
            type: 'agent_response_correction',
            event_id: Number(parsed.agent_response_correction_event.event_id),
            ...(isResponseId(parsed.agent_response_correction_event.response_id)
              ? {
                  response_id:
                    parsed.agent_response_correction_event.response_id,
                }
              : {}),
            original_agent_response:
              parsed.agent_response_correction_event.original_agent_response,
            text: parsed.agent_response_correction_event
              .corrected_agent_response,
          }
        : undefined;
    case 'error':
    case 'client_error':
      return { type: 'error' };
    default:
      return undefined;
  }
}

function hasSafeToolParameters(parameters: Record<string, unknown>): boolean {
  const pending: Array<{ value: unknown; depth: number }> = [
    { value: parameters, depth: 0 },
  ];
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) continue;
    if (current.depth > 100) return false;
    if (Array.isArray(current.value)) {
      for (const value of current.value)
        pending.push({ value, depth: current.depth + 1 });
    } else if (isRecord(current.value)) {
      for (const value of Object.values(current.value))
        pending.push({ value, depth: current.depth + 1 });
    }
  }
  try {
    return JSON.stringify(parameters).length <= 64_000;
  } catch {
    return false;
  }
}

/** Validates the signed URL's destination without exposing its bearer query. */
export function validateConversationUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('invalid-url');
  }
  if (
    url.protocol !== 'wss:' ||
    url.hostname !== 'api.elevenlabs.io' ||
    url.port ||
    url.username ||
    url.password ||
    url.pathname !== '/v1/convai/conversation' ||
    url.hash
  )
    throw new Error('invalid-url');
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isResponseId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}
function isEventId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
