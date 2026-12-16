import { describe, expect, test } from 'bun:test';

import { decodeCloudVoiceEvent, parseCloudVoiceEvent } from './cloud-voice.js';

describe('Cloud voice wire validation', () => {
  test('accepts only attempt- and connection-bound submit_intent calls', () => {
    expect(
      parseCloudVoiceEvent({
        type: 'runtime.voice.tool_call',
        connectionId: 'conn-1',
        attemptId: 'attempt-1',
        invocationId: 'invoke-1',
        callId: 'call-1',
        name: 'submit_intent',
        argumentsJson: '{"intent":"show labs"}',
      }),
    ).toEqual({
      type: 'runtime.voice.tool_call',
      connectionId: 'conn-1',
      attemptId: 'attempt-1',
      invocationId: 'invoke-1',
      callId: 'call-1',
      name: 'submit_intent',
      argumentsJson: '{"intent":"show labs"}',
    });
    expect(
      parseCloudVoiceEvent({
        type: 'runtime.voice.tool_call',
        connectionId: 'conn-1',
        attemptId: 'attempt-1',
        invocationId: 'invoke-1',
        callId: 'call-1',
        name: 'delete_layout',
        argumentsJson: '{}',
      }),
    ).toBeNull();
  });

  test('accepts only a well-formed fresh-output interruption correlation', () => {
    expect(
      parseCloudVoiceEvent({
        type: 'runtime.voice.output_started',
        connectionId: 'conn-1',
        attemptId: 'attempt-1',
        outputId: 'response-2',
        afterInterruptionId: 'interrupt-1',
      }),
    ).toEqual({
      type: 'runtime.voice.output_started',
      connectionId: 'conn-1',
      attemptId: 'attempt-1',
      outputId: 'response-2',
      afterInterruptionId: 'interrupt-1',
    });
    expect(
      parseCloudVoiceEvent({
        type: 'runtime.voice.output_started',
        connectionId: 'conn-1',
        attemptId: 'attempt-1',
        outputId: 'response-2',
        afterInterruptionId: 'not valid',
      }),
    ).toBeNull();
  });

  test('accepts correlated live speech/output boundaries and enforces exact SDP bytes', () => {
    expect(
      parseCloudVoiceEvent({
        type: 'runtime.voice.speech_ended',
        connectionId: 'conn-1',
        attemptId: 'attempt-1',
        speechId: 'speech-1',
      }),
    ).toMatchObject({ speechId: 'speech-1' });
    expect(
      parseCloudVoiceEvent({
        type: 'runtime.voice.output_started',
        connectionId: 'conn-1',
        attemptId: 'attempt-1',
        outputId: 'output-1',
        afterSpeechId: 'speech-1',
      }),
    ).toMatchObject({ afterSpeechId: 'speech-1' });
    expect(
      parseCloudVoiceEvent({
        type: 'runtime.voice.sdp.answer',
        connectionId: 'conn-1',
        attemptId: 'attempt-1',
        requestId: 'request-1',
        sdp: 'x'.repeat(49_152),
      }),
    ).not.toBeNull();
    expect(
      parseCloudVoiceEvent({
        type: 'runtime.voice.sdp.answer',
        connectionId: 'conn-1',
        attemptId: 'attempt-1',
        requestId: 'request-1',
        sdp: 'x'.repeat(49_153),
      }),
    ).toBeNull();
  });

  test('measures string bounds in UTF-8 bytes and preserves runtime.ready connection IDs', () => {
    const connectionId = 'é'.repeat(128);
    expect(
      parseCloudVoiceEvent({
        type: 'runtime.voice.ready',
        connectionId,
        attemptId: 'attempt-1',
      }),
    ).toMatchObject({ connectionId });
    expect(
      parseCloudVoiceEvent({
        type: 'runtime.voice.tool_call',
        connectionId,
        attemptId: 'attempt-1',
        invocationId: 'invoke-1',
        callId: 'call-1',
        name: 'submit_intent',
        argumentsJson: '界'.repeat(2_731),
      }),
    ).toBeNull();
  });

  test('rejects credentials/settings, extra properties and oversized frames', () => {
    expect(
      parseCloudVoiceEvent({
        type: 'runtime.voice.ready',
        connectionId: 'conn-1',
        attemptId: 'attempt-1',
        token: 'secret',
      }),
    ).toBeNull();
    expect(
      decodeCloudVoiceEvent(
        `{"type":"runtime.voice.history","connectionId":"conn","attemptId":"a","entries":[],"${'x'.repeat(65_536)}":"x"}`,
      ),
    ).toBeNull();
    expect(
      parseCloudVoiceEvent({
        type: 'runtime.voice.sdp.answer',
        connectionId: 'conn',
        attemptId: 'a',
        requestId: 'req',
        sdp: 'x'.repeat(49_153),
      }),
    ).toBeNull();
  });

  test('validates closed reasons as primitive strings and history revisions as typed data', () => {
    const base = {
      type: 'runtime.voice.closed',
      connectionId: 'conn',
      attemptId: 'a',
    };
    expect(parseCloudVoiceEvent({ ...base, reason: 'revoked' })).not.toBeNull();
    expect(parseCloudVoiceEvent({ ...base, reason: ['revoked'] })).toBeNull();
    expect(
      parseCloudVoiceEvent({
        type: 'runtime.voice.history',
        connectionId: 'conn',
        attemptId: 'a',
        entries: [
          {
            id: 'item',
            role: 'user',
            text: 'typed',
            delivery: 'complete',
            modality: 'text',
            revision: 3,
          },
        ],
      }),
    ).toMatchObject({ entries: [{ modality: 'text', revision: 3 }] });
    expect(
      parseCloudVoiceEvent({
        type: 'runtime.voice.history',
        connectionId: 'conn',
        attemptId: 'a',
        entries: [
          {
            id: 'item',
            role: 'user',
            text: 'typed',
            delivery: 'complete',
            modality: 'text',
            revision: -1,
          },
        ],
      }),
    ).toBeNull();
    expect(
      parseCloudVoiceEvent({
        type: 'runtime.voice.history',
        connectionId: 'conn',
        attemptId: 'a',
        entries: [
          {
            id: 'item',
            role: 'user',
            text: 'typed',
            delivery: 'complete',
            modality: ['text'],
          },
        ],
      }),
    ).toBeNull();
  });

  test('requires explicit uncertain delivery for interrupted/unknown assistant content', () => {
    expect(
      parseCloudVoiceEvent({
        type: 'runtime.voice.history',
        connectionId: 'conn',
        attemptId: 'a',
        entries: [
          {
            id: 'item',
            role: 'assistant',
            text: 'not certainly heard',
            delivery: 'uncertain',
          },
        ],
      }),
    ).toMatchObject({ entries: [{ delivery: 'uncertain' }] });
    expect(
      parseCloudVoiceEvent({
        type: 'runtime.voice.history',
        connectionId: 'conn',
        attemptId: 'a',
        entries: [{ id: 'item', role: 'assistant', text: 'text' }],
      }),
    ).toBeNull();
  });
});
