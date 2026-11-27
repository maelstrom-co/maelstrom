import { expect, test } from 'bun:test';

import {
  decodeClientEnvelope,
  decodeServerEnvelope,
  encodeEnvelope,
  RecoveryGetMessage,
  RecoveryGetMessageSchema,
} from './envelope.js';
import { MessageId } from './message.js';
import { SessionId } from './session.js';

test('refuses malformed recovery evidence rather than treating it as empty recovery', () => {
  const unknown = { inputId: 'original-input', outcome: 'unknown' };
  const frame = {
    type: 'engine.recovery.response',
    requestId: 'read-1',
    sessionId: 'session',
    entries: [],
    unknownAttempts: [unknown],
  };
  for (const invalid of [
    { ...frame, unknownAttempts: [unknown, unknown] },
    { ...frame, unknownAttempts: [{ ...unknown, outcome: 'pending' }] },
    {
      ...frame,
      unknownAttempts: [{ ...unknown, writerId: 'private-custody' }],
    },
    {
      ...frame,
      entries: [
        {
          kind: 'turn',
          id: 'saved',
          sessionId: 'foreign',
          timestamp: 1,
          userIntent: 'saved',
        },
      ],
    },
  ])
    expect(decodeServerEnvelope(invalid).ok).toBe(false);
});

test('recovery snapshots preserve recorded unknown input identities separately from completed history', () => {
  const request = RecoveryGetMessage({
    sessionId: SessionId('session'),
    id: MessageId('read-1'),
  });
  const wire = JSON.parse(encodeEnvelope(request));
  expect(RecoveryGetMessageSchema.safeParse(wire).success).toBe(true);
  expect(
    RecoveryGetMessageSchema.safeParse({ ...wire, extra: true }).success,
  ).toBe(false);
  expect(decodeClientEnvelope(wire).ok).toBe(false);
  const frame = {
    type: 'engine.recovery.response',
    requestId: 'read-1',
    sessionId: 'session',
    entries: [],
    unknownAttempts: [{ inputId: 'original-input', outcome: 'unknown' }],
  };
  const decoded = decodeServerEnvelope(frame);
  expect(decoded.ok).toBe(true);
  if (decoded.ok) {
    expect(decoded.value.type).toBe('engine.recovery.response');
    if (decoded.value.type === 'engine.recovery.response') {
      expect(decoded.value.unknownAttempts).toEqual([
        { inputId: MessageId('original-input'), outcome: 'unknown' },
      ]);
      expect(decoded.value.entries).toEqual([]);
    }
  }
});
