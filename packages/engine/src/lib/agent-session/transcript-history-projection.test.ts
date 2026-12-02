import { describe, expect, test } from 'bun:test';

import { CallId, MessageId, RunId, SessionId } from '@maelstrom-co/protocol';

import { SCREEN_NOTE_MAX_CHARS } from './screen-note.js';
import { projectTranscriptHistory } from './transcript-history-projection.js';
import { toolCallRef, type TranscriptEntry } from './transcript.js';

const sessionId = SessionId('session-1');
const runId = RunId('run-1');
const otherRunId = RunId('run-2');
const userInput: TranscriptEntry = {
  kind: 'user_input',
  runId,
  inputId: MessageId('input-1'),
  text: 'show my order',
  timestamp: 100,
};

describe('projectTranscriptHistory', () => {
  test('projects a run as one turn and never emits tool, screen note or ending entries', () => {
    const ref = toolCallRef(runId, CallId('c1'));

    expect(
      projectTranscriptHistory(
        [
          userInput,
          { kind: 'tool_call', runId, ref, name: 'latest_order', args: '{}' },
          { kind: 'tool_result', runId, ref, ok: true, summary: 'Order o-1' },
          { kind: 'screen_note', runId, turnId: 'run-1:t1', text: 'late' },
          { kind: 'ending', runId, line: '[run run-1 ended: cancelled]' },
        ],
        sessionId,
      ),
    ).toEqual([
      {
        kind: 'turn',
        id: MessageId('input-1'),
        sessionId,
        timestamp: 100,
        userIntent: 'show my order',
      },
    ]);
  });

  test('joins reply turns and the closing message by a blank line, keeping a turn cut by another entry whole', () => {
    expect(
      projectTranscriptHistory(
        [
          userInput,
          { kind: 'reply_text', runId, turnId: 'run-1:t1', text: 'Looking ' },
          {
            kind: 'ui_change',
            runId: otherRunId,
            text: 'applied: "other"',
          },
          { kind: 'reply_text', runId, turnId: 'run-1:t1', text: 'now.' },
          { kind: 'reply_text', runId, turnId: 'run-1:t2', text: 'Found it.' },
          { kind: 'closing_message', runId, text: 'Out of budget.' },
        ],
        sessionId,
      ),
    ).toEqual([
      {
        kind: 'turn',
        id: MessageId('input-1'),
        sessionId,
        timestamp: 100,
        userIntent: 'show my order',
        assistantMessage: 'Looking now.\n\nFound it.\n\nOut of budget.',
      },
    ]);
  });

  test('joins UI change notes by a semicolon and caps the line', () => {
    const [turn] = projectTranscriptHistory(
      [
        userInput,
        { kind: 'ui_change', runId, turnId: 'run-1:t1', text: 'applied: "a"' },
        { kind: 'ui_change', runId, text: 'failed: "b"' },
      ],
      sessionId,
    );
    expect(turn).toMatchObject({ uiChange: 'applied: "a"; failed: "b"' });

    const [capped] = projectTranscriptHistory(
      [
        userInput,
        { kind: 'ui_change', runId, text: 'x'.repeat(200) },
        { kind: 'ui_change', runId, text: 'y'.repeat(200) },
      ],
      sessionId,
    );
    expect(capped?.kind === 'turn' ? capped.uiChange?.length : undefined).toBe(
      SCREEN_NOTE_MAX_CHARS,
    );
  });

  test('places injections in order and drops entries of a run with no recorded input', () => {
    expect(
      projectTranscriptHistory(
        [
          {
            kind: 'reply_text',
            runId: otherRunId,
            turnId: 'run-2:t1',
            text: 'orphan',
          },
          {
            kind: 'ui_change',
            runId: otherRunId,
            text: 'applied: "orphan"',
          },
          {
            kind: 'closing_message',
            runId: otherRunId,
            text: 'Orphan closing.',
          },
          {
            kind: 'injected_message',
            messageId: MessageId('injected-1'),
            content: 'Your refund was approved.',
            timestamp: 50,
          },
          userInput,
        ],
        sessionId,
      ),
    ).toEqual([
      {
        kind: 'injection',
        id: MessageId('injected-1'),
        sessionId,
        timestamp: 50,
        content: 'Your refund was approved.',
      },
      {
        kind: 'turn',
        id: MessageId('input-1'),
        sessionId,
        timestamp: 100,
        userIntent: 'show my order',
      },
    ]);
  });
});
