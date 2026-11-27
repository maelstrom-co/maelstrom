import { expect, test } from 'bun:test';

import { decodeClientEnvelope, decodeServerEnvelope } from './envelope.ts';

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
  expect(
    decodeClientEnvelope({
      type: 'client.recovery.get',
      sessionId: 'session',
      id: 'read-1',
    }).ok,
  ).toBe(true);
  const frame = {
    type: 'engine.recovery.response',
    requestId: 'read-1',
    sessionId: 'session',
    entries: [],
    unknownAttempts: [{ inputId: 'original-input', outcome: 'unknown' }],
  };
  expect(decodeServerEnvelope(frame)).toEqual({ ok: true, value: frame });
});
