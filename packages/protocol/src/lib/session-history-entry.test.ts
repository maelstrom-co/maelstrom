import { describe, expect, test } from 'bun:test';

import { MessageId } from './message.js';
import {
  type SessionHistoryEntry,
  SessionHistoryEntryArraySchema,
  SessionHistoryEntrySchema,
} from './session-history-entry.js';
import { SessionId } from './session.js';

const turn = {
  kind: 'turn',
  id: MessageId('input-1'),
  sessionId: SessionId('session-1'),
  timestamp: 1_700_000_000_000,
  userIntent: 'show my last order',
  assistantMessage: 'It is on screen.',
} as const satisfies SessionHistoryEntry;

describe('SessionHistoryEntrySchema', () => {
  test('round-trips a turn without a UI change', () => {
    const decoded = SessionHistoryEntrySchema.parse(
      JSON.parse(JSON.stringify(turn)),
    );

    expect(decoded).toEqual(turn);
    expect('uiChange' in decoded).toBe(false);
  });

  test('round-trips a turn with a UI change', () => {
    const entry: SessionHistoryEntry = {
      ...turn,
      uiChange: 'applied: "show my last order"',
    };

    expect(
      SessionHistoryEntryArraySchema.parse(JSON.parse(JSON.stringify([entry]))),
    ).toEqual([entry]);
  });

  test('rejects a UI change that is not a string', () => {
    expect(
      SessionHistoryEntrySchema.safeParse({ ...turn, uiChange: 3 }).success,
    ).toBe(false);
  });
});
