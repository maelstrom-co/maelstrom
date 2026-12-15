import { describe, expect, test } from 'bun:test';

import { parseFrame, validateConversationUrl } from './elevenlabs-protocol.js';

describe('ElevenAgents WebSocket protocol parsing', () => {
  test('validates signed URLs without changing bearer query material', () => {
    const url = 'wss://api.elevenlabs.io/v1/convai/conversation?token=secret';
    expect(validateConversationUrl(url)).toBe(url);
    for (const invalid of [
      'https://api.elevenlabs.io/v1/convai/conversation?token=secret',
      'wss://evil.example/v1/convai/conversation?token=secret',
      'wss://api.elevenlabs.io.evil/v1/convai/conversation',
      'wss://api.elevenlabs.io/v1/convai/conversation#fragment',
      'wss://user@api.elevenlabs.io/v1/convai/conversation',
    ])
      expect(() => validateConversationUrl(invalid)).toThrow();
  });

  test('parses official nested metadata, ping, audio, interruption, tool and caption envelopes', () => {
    expect(parseFrame('{')).toBeUndefined();
    expect(
      parseFrame(
        JSON.stringify({
          type: 'conversation_initiation_metadata',
          conversation_initiation_metadata_event: {
            user_input_audio_format: 'pcm_16000',
            agent_output_audio_format: 'ulaw_8000',
          },
        }),
      ),
    ).toEqual({
      type: 'metadata',
      user_input_audio_format: 'pcm_16000',
      agent_output_audio_format: 'ulaw_8000',
    });
    expect(
      parseFrame(
        JSON.stringify({
          type: 'ping',
          ping_event: { event_id: 17, ping_ms: 50 },
        }),
      ),
    ).toEqual({ type: 'ping', event_id: 17 });
    expect(
      parseFrame(
        JSON.stringify({
          type: 'interruption',
          interruption_event: { event_id: 18 },
        }),
      ),
    ).toEqual({ type: 'interruption', event_id: 18 });
    expect(
      parseFrame(
        JSON.stringify({
          type: 'audio',
          audio_event: { event_id: 19, audio_base_64: 'AQID' },
        }),
      ),
    ).toEqual({ type: 'audio', event_id: 19, audio_base_64: 'AQID' });
    expect(
      parseFrame(
        JSON.stringify({
          type: 'client_tool_call',
          client_tool_call: {
            tool_call_id: 'call-7',
            tool_name: 'submit_intent',
            parameters: { intent: 'open' },
            event_id: 20,
          },
        }),
      ),
    ).toEqual({
      type: 'client_tool_call',
      tool_call_id: 'call-7',
      tool_name: 'submit_intent',
      parameters: { intent: 'open' },
    });
    expect(
      parseFrame(
        JSON.stringify({
          type: 'user_transcript',
          user_transcription_event: {
            user_transcript: 'open calendar',
            event_id: 21,
          },
        }),
      ),
    ).toEqual({
      type: 'user_transcription',
      event_id: 21,
      text: 'open calendar',
    });
    expect(
      parseFrame(
        JSON.stringify({
          type: 'agent_response',
          agent_response_event: {
            agent_response: 'Calendar opened',
            event_id: 22,
            response_id: 'response-22',
          },
        }),
      ),
    ).toEqual({
      type: 'agent_response',
      event_id: 22,
      response_id: 'response-22',
      text: 'Calendar opened',
    });
    expect(
      parseFrame(
        JSON.stringify({
          type: 'agent_response_correction',
          agent_response_correction_event: {
            original_agent_response: 'old',
            corrected_agent_response: 'new',
            event_id: 23,
            response_id: 'response-22',
          },
        }),
      ),
    ).toEqual({
      type: 'agent_response_correction',
      event_id: 23,
      response_id: 'response-22',
      original_agent_response: 'old',
      text: 'new',
    });
  });

  test('rejects malformed audio IDs and sanitizes documented client errors', () => {
    expect(
      parseFrame(
        JSON.stringify({
          type: 'audio',
          audio_event: { event_id: 'invalid', audio_base_64: 'AQID' },
        }),
      ),
    ).toBeUndefined();
    expect(
      parseFrame(
        JSON.stringify({
          type: 'audio',
          audio_event: { audio_base_64: 'AQID' },
        }),
      ),
    ).toEqual({ type: 'audio', audio_base_64: 'AQID' });
    expect(
      parseFrame(
        JSON.stringify({
          type: 'client_error',
          error_event: { code: 1008, message: 'vendor-secret' },
        }),
      ),
    ).toEqual({ type: 'error' });
  });

  test('rejects malformed or legacy-flat tool, timing and audio data', () => {
    expect(
      parseFrame(
        JSON.stringify({
          type: 'client_tool_call',
          tool_call_id: 'call-7',
          tool_name: 'submit_intent',
          parameters: {},
        }),
      ),
    ).toBeUndefined();
    expect(
      parseFrame(
        JSON.stringify({
          type: 'client_tool_call',
          client_tool_call: {
            tool_call_id: '',
            tool_name: 'submit_intent',
            parameters: {},
          },
        }),
      ),
    ).toBeUndefined();
    expect(
      parseFrame(JSON.stringify({ type: 'ping', event_id: 1 })),
    ).toBeUndefined();
    expect(
      parseFrame(
        JSON.stringify({
          type: 'audio',
          audio_event: { event_id: 1, audio_base_64: 'not-base64!' },
        }),
      ),
    ).toBeUndefined();
  });

  test('rejects deeply nested tool arguments instead of throwing', () => {
    const nested = `[`.repeat(12_000) + '"leaf"' + ']'.repeat(12_000);
    const frame = `{"type":"client_tool_call","client_tool_call":{"tool_call_id":"nested","tool_name":"submit_intent","parameters":{"value":${nested}}}}`;
    expect(() => parseFrame(frame)).not.toThrow();
    expect(parseFrame(frame)).toBeUndefined();
    expect(
      parseFrame(
        JSON.stringify({
          type: 'client_tool_call',
          client_tool_call: {
            tool_call_id: 'normal',
            tool_name: 'submit_intent',
            parameters: { intent: 'open calendar' },
          },
        }),
      ),
    ).toMatchObject({ type: 'client_tool_call' });
  });

  test('keeps only safe error category, never provider message', () => {
    expect(
      parseFrame(
        JSON.stringify({ type: 'error', message: 'xi-api-key=secret' }),
      ),
    ).toEqual({ type: 'error' });
  });
});
