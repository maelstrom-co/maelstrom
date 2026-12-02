import { describe, expect, test } from 'bun:test';

import { CallId, MessageId, RunId, SessionId } from '@maelstrom-co/protocol';

import { BUDGET_CLOSING_MESSAGE } from './agent-run.js';
import {
  createTranscript,
  TRANSCRIPT_MAX_CHARS,
  toolCallRef,
  type Transcript,
} from './transcript.js';

const firstRun = RunId('run-1');
const secondRun = RunId('run-2');
const thirdRun = RunId('run-3');

describe('createTranscript', () => {
  test('renders two runs in order with run-qualified tool refs and summaries only', () => {
    const transcript = createTranscript();
    const firstCall = toolCallRef(firstRun, CallId('c1'));

    transcript.recordUserInput(
      firstRun,
      inputIdOf(firstRun),
      'Where is my order?',
      0,
    );
    transcript.recordToolCall(firstRun, CallId('c1'), 'latest_order', {
      limit: 1,
    });
    transcript.recordToolResult(
      firstRun,
      CallId('c1'),
      true,
      'Found order order-42',
    );
    transcript.recordMessage(firstRun, 'run-1:t2', 'Your order ');
    transcript.recordMessage(firstRun, 'run-1:t2', 'ships today.');
    transcript.recordEnding(firstRun, {
      reason: 'completed',
    });
    transcript.recordUserInput(
      secondRun,
      inputIdOf(secondRun),
      'And the one before?',
      0,
    );
    transcript.recordToolCall(secondRun, CallId('c1'), 'latest_order', {
      skip: 1,
    });
    transcript.recordToolResult(
      secondRun,
      CallId('c1'),
      false,
      'latest_order failed',
    );

    const messages = transcript.renderPriorMessages();

    expect(firstCall).toBe(toolCallRef(firstRun, CallId('c1')));
    expect(String(firstCall)).toBe('run-1:c1');
    expect(messages).toEqual([
      { role: 'user', content: 'Where is my order?' },
      {
        role: 'assistant',
        content: [
          '[tool call run-1:c1] latest_order {"limit":1}',
          '[tool result run-1:c1] ok: Found order order-42',
          'Your order ships today.',
        ].join('\n'),
      },
      { role: 'user', content: 'And the one before?' },
      {
        role: 'assistant',
        content: [
          '[tool call run-2:c1] latest_order {"skip":1}',
          '[tool result run-2:c1] failed: latest_order failed',
        ].join('\n'),
      },
    ]);
  });

  test('keeps reply text of separate turns apart', () => {
    const transcript = createTranscript();
    transcript.recordUserInput(firstRun, inputIdOf(firstRun), 'Hi', 0);
    transcript.recordMessage(firstRun, 'run-1:t1', 'Checking.');
    transcript.recordMessage(firstRun, 'run-1:t2', 'Done.');

    expect(transcript.renderPriorMessages()).toEqual([
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Checking.\nDone.' },
    ]);
  });

  test('a budget ending shows the closing message and the limit', () => {
    const transcript = createTranscript();
    transcript.recordUserInput(
      firstRun,
      inputIdOf(firstRun),
      'Check everything',
      0,
    );
    transcript.recordClosingMessage(firstRun, BUDGET_CLOSING_MESSAGE);
    transcript.recordEnding(firstRun, {
      reason: 'budget',
      limit: 'turns',
    });

    expect(transcript.renderPriorMessages()).toEqual([
      { role: 'user', content: 'Check everything' },
      {
        role: 'assistant',
        content: [
          `[closing message run-1] ${BUDGET_CLOSING_MESSAGE}`,
          '[run run-1 ended: budget, limit turns]',
        ].join('\n'),
      },
    ]);
  });

  test('a token budget ending notes unknown usage', () => {
    const transcript = createTranscript();
    transcript.recordEnding(firstRun, {
      reason: 'budget',
      limit: 'tokens',
      usageUnknown: true,
    });

    expect(transcript.renderPriorMessages()).toEqual([
      {
        role: 'assistant',
        content: '[run run-1 ended: budget, limit tokens, usage unknown]',
      },
    ]);
  });

  test('an error ending marks the partial reply as ended with the error', () => {
    const transcript = createTranscript();
    transcript.recordUserInput(
      firstRun,
      inputIdOf(firstRun),
      'Summarize my orders',
      0,
    );
    transcript.recordMessage(firstRun, 'run-1:t1', 'You have three');
    transcript.recordEnding(firstRun, {
      reason: 'error',
      code: 'provider_error',
      error: 'The model provider failed.',
    });

    expect(transcript.renderPriorMessages()).toEqual([
      { role: 'user', content: 'Summarize my orders' },
      {
        role: 'assistant',
        content: [
          'You have three',
          '[run run-1 ended: error provider_error, The model provider failed., reply above is partial]',
        ].join('\n'),
      },
    ]);
  });

  test('a cancelled ending is recorded without its cause', () => {
    const transcript = createTranscript();
    const cause = new Error('internal abort detail');
    transcript.recordUserInput(firstRun, inputIdOf(firstRun), 'List orders', 0);
    const cancelled = { reason: 'cancelled', cause } as const;
    transcript.recordEnding(firstRun, cancelled);

    const messages = transcript.renderPriorMessages();

    expect(messages).toEqual([
      { role: 'user', content: 'List orders' },
      { role: 'assistant', content: '[run run-1 ended: cancelled]' },
    ]);
    expect(JSON.stringify(messages)).not.toContain(cause.message);
  });

  test('a completed ending adds no line', () => {
    const transcript = createTranscript();
    transcript.recordUserInput(firstRun, inputIdOf(firstRun), 'Hello', 0);
    transcript.recordMessage(firstRun, 'run-1:t1', 'Hi there.');
    const before = transcript.renderPriorMessages();

    transcript.recordEnding(firstRun, {
      reason: 'completed',
    });

    expect(transcript.renderPriorMessages()).toEqual(before);
  });

  test('renders arguments that cannot be serialized as a placeholder', () => {
    const transcript = createTranscript();
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    transcript.recordToolCall(firstRun, CallId('c1'), 'latest_order', cyclic);

    expect(transcript.renderPriorMessages()).toEqual([
      {
        role: 'assistant',
        content:
          '[tool call run-1:c1] latest_order "[unserializable arguments]"',
      },
    ]);
  });

  describe('screen notes', () => {
    test('renders a screen note as a user-role line tagged with its turn', () => {
      const transcript = createTranscript();

      transcript.recordUserInput(
        firstRun,
        inputIdOf(firstRun),
        'Show my last order',
        0,
      );
      transcript.recordToolCall(firstRun, CallId('c1'), 'latest_order', {});
      transcript.recordScreenNote(
        firstRun,
        'run-1:t1',
        'Screen change queued: latest_order result.',
      );
      transcript.recordMessage(firstRun, 'run-1:t2', 'Done.');

      expect(transcript.renderPriorMessages()).toEqual([
        { role: 'user', content: 'Show my last order' },
        { role: 'assistant', content: '[tool call run-1:c1] latest_order {}' },
        {
          role: 'user',
          content:
            '[screen run-1:t1] Screen change queued: latest_order result.',
        },
        { role: 'assistant', content: 'Done.' },
      ]);
    });

    test('hands each later screen note to a listener after recording it, until it stops', () => {
      const transcript = createTranscript();
      transcript.recordScreenNote(firstRun, 'run-1:t1', 'before');
      const heard: {
        runId: RunId;
        turnId: string;
        text: string;
        rendered: string;
      }[] = [];
      const stop = transcript.onScreenNote((runId, turnId, text) => {
        heard.push({ runId, turnId, text, rendered: serialized(transcript) });
      });

      transcript.recordScreenNote(firstRun, 'run-1:t1', 'during');
      stop();
      transcript.recordScreenNote(firstRun, 'run-1:t2', 'after');

      expect(heard.map(({ rendered: _rendered, ...note }) => note)).toEqual([
        { runId: firstRun, turnId: 'run-1:t1', text: 'during' },
      ]);
      expect(heard[0]?.rendered).toContain('[screen run-1:t1] during');
    });

    test('evicts a screen note together with its run', () => {
      const transcript = createTranscript({ maxChars: 300 });
      recordRunWithTool(transcript, firstRun, 'a'.repeat(30));
      transcript.recordScreenNote(firstRun, 'run-1:t1', 'note-of-run-1');
      recordRunWithTool(transcript, secondRun, 'b'.repeat(30));

      expect(serialized(transcript)).toContain('note-of-run-1');

      recordRunWithTool(transcript, thirdRun, 'c'.repeat(30));

      const rendered = serialized(transcript);
      expect(rendered).not.toContain('note-of-run-1');
      expect(rendered).not.toContain('run-1');
      expect(rendered).toContain('b'.repeat(30));
    });

    test('keeps the later runs and a late note for an evicted run that fits', () => {
      const transcript = createTranscript({ maxChars: 220 });
      recordRunWithTool(transcript, firstRun, 'a'.repeat(30));
      recordRunWithTool(transcript, secondRun, 'b'.repeat(30));
      recordRunWithTool(transcript, thirdRun, 'c'.repeat(30));
      expect(serialized(transcript)).not.toContain('a'.repeat(30));

      transcript.recordScreenNote(firstRun, 'run-1:t1', 'late');

      expect(transcript.renderPriorMessages()).toEqual([
        ...renderedRunWithTool(secondRun, 'b'.repeat(30)),
        ...renderedRunWithTool(thirdRun, 'c'.repeat(30)),
        { role: 'user', content: '[screen run-1:t1] late' },
      ]);
    });

    test('evicts only the oldest later run when a late note for an evicted run overflows', () => {
      const transcript = createTranscript({ maxChars: 220 });
      recordRunWithTool(transcript, firstRun, 'a'.repeat(30));
      recordRunWithTool(transcript, secondRun, 'b'.repeat(30));
      recordRunWithTool(transcript, thirdRun, 'c'.repeat(30));

      transcript.recordScreenNote(firstRun, 'run-1:t1', 'n'.repeat(40));

      expect(transcript.renderPriorMessages()).toEqual([
        ...renderedRunWithTool(thirdRun, 'c'.repeat(30)),
        { role: 'user', content: `[screen run-1:t1] ${'n'.repeat(40)}` },
      ]);
      expect(renderedChars(transcript)).toBeLessThanOrEqual(220);
    });

    test('evicts a late note for an evicted run before the newest run', () => {
      const transcript = createTranscript({ maxChars: 220 });
      recordRunWithTool(transcript, firstRun, 'a'.repeat(30));
      recordRunWithTool(transcript, secondRun, 'b'.repeat(30));
      recordRunWithTool(transcript, thirdRun, 'c'.repeat(30));

      transcript.recordScreenNote(firstRun, 'run-1:t1', 'n'.repeat(150));

      expect(transcript.renderPriorMessages()).toEqual(
        renderedRunWithTool(thirdRun, 'c'.repeat(30)),
      );
      expect(renderedChars(transcript)).toBeLessThanOrEqual(220);
    });

    test('evicts a retained oldest run with its overflowing late note', () => {
      const transcript = createTranscript({ maxChars: 300 });
      recordRunWithTool(transcript, firstRun, 'a'.repeat(30));
      recordRunWithTool(transcript, secondRun, 'b'.repeat(30));
      recordRunWithTool(transcript, thirdRun, 'c'.repeat(30));
      expect(serialized(transcript)).toContain('a'.repeat(30));

      transcript.recordScreenNote(firstRun, 'run-1:t1', 'late note');

      expect(transcript.renderPriorMessages()).toEqual([
        ...renderedRunWithTool(secondRun, 'b'.repeat(30)),
        ...renderedRunWithTool(thirdRun, 'c'.repeat(30)),
      ]);
      expect(renderedChars(transcript)).toBeLessThanOrEqual(300);
    });
  });

  describe('retention bound', () => {
    test('defaults to the transcript character cap', () => {
      expect(TRANSCRIPT_MAX_CHARS).toBe(64_000);
    });

    test('evicts the oldest whole runs once the total exceeds maxChars', () => {
      const transcript = createTranscript({ maxChars: 220 });
      recordRunWithTool(transcript, firstRun, 'a'.repeat(30));
      recordRunWithTool(transcript, secondRun, 'b'.repeat(30));

      expect(serialized(transcript)).toContain('run-1');

      recordRunWithTool(transcript, thirdRun, 'c'.repeat(30));

      const rendered = serialized(transcript);
      expect(rendered).not.toContain('run-1');
      expect(rendered).not.toContain('a'.repeat(30));
      expect(rendered).toContain('b'.repeat(30));
      expect(rendered).toContain('c'.repeat(30));
      expect(transcript.renderPriorMessages()).toEqual([
        { role: 'user', content: 'b'.repeat(30) },
        {
          role: 'assistant',
          content: [
            '[tool call run-2:c1] latest_order {}',
            '[tool result run-2:c1] ok: done',
          ].join('\n'),
        },
        { role: 'user', content: 'c'.repeat(30) },
        {
          role: 'assistant',
          content: [
            '[tool call run-3:c1] latest_order {}',
            '[tool result run-3:c1] ok: done',
          ].join('\n'),
        },
      ]);
    });

    test('keeps the newest run alone when it exceeds maxChars by itself', () => {
      const transcript = createTranscript({ maxChars: 50 });
      recordRunWithTool(transcript, firstRun, 'short');
      transcript.recordUserInput(
        secondRun,
        inputIdOf(secondRun),
        'x'.repeat(200),
        0,
      );
      transcript.recordMessage(secondRun, 'run-2:t1', 'y'.repeat(100));

      expect(transcript.renderPriorMessages()).toEqual([
        { role: 'user', content: 'x'.repeat(200) },
        { role: 'assistant', content: 'y'.repeat(100) },
      ]);
    });

    test('evicts an oversized run as soon as a newer run starts', () => {
      const transcript = createTranscript({ maxChars: 50 });
      transcript.recordUserInput(
        firstRun,
        inputIdOf(firstRun),
        'x'.repeat(200),
        0,
      );
      transcript.recordUserInput(secondRun, inputIdOf(secondRun), 'next', 0);

      expect(transcript.renderPriorMessages()).toEqual([
        { role: 'user', content: 'next' },
      ]);
    });

    test('counts reply text appended to an earlier turn toward the bound', () => {
      const transcript = createTranscript({ maxChars: 60 });
      transcript.recordUserInput(firstRun, inputIdOf(firstRun), 'first', 0);
      transcript.recordUserInput(secondRun, inputIdOf(secondRun), 'second', 0);
      transcript.recordMessage(secondRun, 'run-2:t1', 'z'.repeat(30));
      transcript.recordMessage(secondRun, 'run-2:t1', 'z'.repeat(30));

      expect(serialized(transcript)).not.toContain('first');
      expect(transcript.renderPriorMessages()).toEqual([
        { role: 'user', content: 'second' },
        { role: 'assistant', content: 'z'.repeat(60) },
      ]);
    });

    test('keeps every tool call of a kept run with its result', () => {
      const transcript = createTranscript({ maxChars: 250 });
      recordRunWithTool(transcript, firstRun, 'a'.repeat(100));
      transcript.recordUserInput(
        secondRun,
        inputIdOf(secondRun),
        'two calls',
        0,
      );
      transcript.recordToolCall(secondRun, CallId('c1'), 'latest_order', {});
      transcript.recordToolCall(secondRun, CallId('c2'), 'latest_order', {});
      transcript.recordToolResult(secondRun, CallId('c1'), true, 'one');
      transcript.recordToolResult(secondRun, CallId('c2'), false, 'two');
      recordRunWithTool(transcript, thirdRun, 'c'.repeat(20));

      const lines = transcript
        .renderPriorMessages()
        .flatMap((message) => message.content.split('\n'));
      const callRefs = lines
        .filter((line) => line.startsWith('[tool call '))
        .map((line) => line.slice('[tool call '.length).split(']')[0]);
      const resultRefs = lines
        .filter((line) => line.startsWith('[tool result '))
        .map((line) => line.slice('[tool result '.length).split(']')[0]);

      expect(callRefs).toEqual(['run-2:c1', 'run-2:c2', 'run-3:c1']);
      expect(resultRefs).toEqual(['run-2:c1', 'run-2:c2', 'run-3:c1']);
    });
  });
});

describe('history records', () => {
  const sessionId = SessionId('session-1');

  test('a UI change note adds nothing to the prior messages', () => {
    const transcript = createTranscript();
    transcript.recordUserInput(firstRun, inputIdOf(firstRun), 'Show it', 0);
    transcript.recordMessage(firstRun, 'run-1:t1', 'Shown.');
    const before = transcript.renderPriorMessages();

    transcript.recordUiChange(firstRun, 'run-1:t1', 'applied: "show it"');

    expect(transcript.renderPriorMessages()).toEqual(before);
    expect(transcript.readHistory(sessionId)).toEqual([
      {
        kind: 'turn',
        id: inputIdOf(firstRun),
        sessionId,
        timestamp: 0,
        userIntent: 'Show it',
        assistantMessage: 'Shown.',
        uiChange: 'applied: "show it"',
      },
    ]);
  });

  test('an injected message renders verbatim as assistant content in recording order', () => {
    const transcript = createTranscript();
    transcript.recordUserInput(firstRun, inputIdOf(firstRun), 'Hi', 0);

    expect(
      transcript.recordInjectedMessage({
        id: MessageId('injected-1'),
        content: 'Your refund was approved.',
        timestamp: 3,
      }),
    ).toBe('inserted');

    expect(transcript.renderPriorMessages()).toEqual([
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Your refund was approved.' },
    ]);
  });

  test('an injected message over the bound is too long and a new id past the remembered cap is refused', () => {
    const transcript = createTranscript({
      maxChars: 10,
      maxRememberedInjectionIds: 1,
    });

    expect(
      transcript.recordInjectedMessage({
        id: MessageId('injected-1'),
        content: 'x'.repeat(11),
        timestamp: 0,
      }),
    ).toBe('too_long');
    expect(
      transcript.recordInjectedMessage({
        id: MessageId('injected-1'),
        content: 'x'.repeat(10),
        timestamp: 0,
      }),
    ).toBe('inserted');
    expect(
      transcript.recordInjectedMessage({
        id: MessageId('injected-2'),
        content: 'y',
        timestamp: 0,
      }),
    ).toBe('capacity_reached');
    expect(
      transcript.recordInjectedMessage({
        id: MessageId('injected-1'),
        content: 'x'.repeat(10),
        timestamp: 0,
      }),
    ).toBe('deduped');
    expect(transcript.readHistory(sessionId)).toHaveLength(1);
  });

  test('eviction removes an injected message as its own group, keeps every run whole, and its id still dedupes', () => {
    const transcript = createTranscript({ maxChars: 40 });
    const injection = {
      id: MessageId('injected-1'),
      content: 'i'.repeat(10),
      timestamp: 0,
    };
    transcript.recordInjectedMessage(injection);
    transcript.recordUserInput(
      firstRun,
      inputIdOf(firstRun),
      'a'.repeat(10),
      0,
    );
    transcript.recordMessage(firstRun, 'run-1:t1', 'b'.repeat(10));
    transcript.recordUserInput(
      secondRun,
      inputIdOf(secondRun),
      'c'.repeat(10),
      0,
    );

    transcript.recordMessage(secondRun, 'run-2:t1', 'd'.repeat(5));

    expect(transcript.readHistory(sessionId)).toEqual([
      {
        kind: 'turn',
        id: inputIdOf(firstRun),
        sessionId,
        timestamp: 0,
        userIntent: 'a'.repeat(10),
        assistantMessage: 'b'.repeat(10),
      },
      {
        kind: 'turn',
        id: inputIdOf(secondRun),
        sessionId,
        timestamp: 0,
        userIntent: 'c'.repeat(10),
        assistantMessage: 'd'.repeat(5),
      },
    ]);

    transcript.recordMessage(secondRun, 'run-2:t1', 'd'.repeat(10));

    expect(transcript.readHistory(sessionId).map((entry) => entry.id)).toEqual([
      inputIdOf(secondRun),
    ]);
    expect(transcript.recordInjectedMessage(injection)).toBe('deduped');
    expect(serialized(transcript)).not.toContain('i'.repeat(10));
  });

  test('the newest injected message is kept even when the newest run fills the bound', () => {
    const transcript = createTranscript({ maxChars: 20 });
    transcript.recordUserInput(
      firstRun,
      inputIdOf(firstRun),
      'a'.repeat(20),
      0,
    );

    transcript.recordInjectedMessage({
      id: MessageId('injected-1'),
      content: 'i'.repeat(10),
      timestamp: 0,
    });

    expect(
      transcript.readHistory(sessionId).map((entry) => entry.kind),
    ).toEqual(['turn', 'injection']);

    transcript.recordInjectedMessage({
      id: MessageId('injected-2'),
      content: 'j'.repeat(10),
      timestamp: 0,
    });

    expect(transcript.readHistory(sessionId).map((entry) => entry.id)).toEqual([
      inputIdOf(firstRun),
      MessageId('injected-2'),
    ]);
    expect(transcript.renderPriorMessages()).toEqual([
      { role: 'user', content: 'a'.repeat(20) },
      { role: 'assistant', content: 'j'.repeat(10) },
    ]);
  });

  describe('UI change retention', () => {
    test('UI change text counts toward maxChars and leaves with its run, freeing its characters', () => {
      const transcript = createTranscript({ maxChars: 30 });
      transcript.recordUserInput(
        firstRun,
        inputIdOf(firstRun),
        'a'.repeat(10),
        0,
      );
      transcript.recordUiChange(firstRun, undefined, 'u'.repeat(15));
      expect(transcript.readHistory(sessionId)).toHaveLength(1);

      transcript.recordUserInput(
        secondRun,
        inputIdOf(secondRun),
        'b'.repeat(10),
        0,
      );

      expect(
        transcript.readHistory(sessionId).map((entry) => entry.id),
      ).toEqual([inputIdOf(secondRun)]);

      transcript.recordMessage(secondRun, 'run-2:t1', 'd'.repeat(15));
      transcript.recordUserInput(
        thirdRun,
        inputIdOf(thirdRun),
        'c'.repeat(3),
        0,
      );

      expect(
        transcript.readHistory(sessionId).map((entry) => entry.id),
      ).toEqual([inputIdOf(secondRun), inputIdOf(thirdRun)]);
    });

    test('a late UI change for an evicted run is discarded, so it never evicts a retained run', () => {
      const transcript = createTranscript({ maxChars: 60 });
      transcript.recordUserInput(
        firstRun,
        inputIdOf(firstRun),
        'a'.repeat(10),
        0,
      );
      transcript.recordUserInput(
        secondRun,
        inputIdOf(secondRun),
        'b'.repeat(55),
        0,
      );

      transcript.recordUiChange(firstRun, undefined, 'z'.repeat(3));
      transcript.recordUserInput(
        thirdRun,
        inputIdOf(thirdRun),
        'c'.repeat(4),
        0,
      );

      expect(
        transcript.readHistory(sessionId).map((entry) => entry.id),
      ).toEqual([inputIdOf(secondRun), inputIdOf(thirdRun)]);
    });

    test('a late UI change for an evicted run never shows in history or the prompt', () => {
      const transcript = createTranscript({ maxChars: 60 });
      transcript.recordUserInput(
        firstRun,
        inputIdOf(firstRun),
        'a'.repeat(10),
        0,
      );
      transcript.recordUserInput(
        secondRun,
        inputIdOf(secondRun),
        'b'.repeat(55),
        0,
      );
      const history = transcript.readHistory(sessionId);
      const rendered = transcript.renderPriorMessages();
      expect(history.map((entry) => entry.id)).toEqual([inputIdOf(secondRun)]);

      transcript.recordUiChange(firstRun, undefined, 'z'.repeat(3));

      expect(transcript.readHistory(sessionId)).toEqual(history);
      expect(transcript.renderPriorMessages()).toEqual(rendered);

      transcript.recordUiChange(firstRun, undefined, 'y'.repeat(30));
      transcript.recordUserInput(
        thirdRun,
        inputIdOf(thirdRun),
        'c'.repeat(4),
        0,
      );

      expect(
        transcript.readHistory(sessionId).map((entry) => entry.id),
      ).toEqual([inputIdOf(secondRun), inputIdOf(thirdRun)]);
    });
  });

  test('an injection recorded between two deltas of one turn renders the reply whole before it', () => {
    const transcript = createTranscript();
    transcript.recordUserInput(firstRun, inputIdOf(firstRun), 'Hi', 0);
    transcript.recordMessage(firstRun, 'run-1:t1', 'Looking ');
    transcript.recordInjectedMessage({
      id: MessageId('injected-1'),
      content: 'Your refund was approved.',
      timestamp: 3,
    });
    transcript.recordUiChange(firstRun, 'run-1:t1', 'applied: "x"');
    transcript.recordMessage(firstRun, 'run-1:t1', 'now.');

    expect(transcript.renderPriorMessages()).toEqual([
      { role: 'user', content: 'Hi' },
      {
        role: 'assistant',
        content: 'Looking now.\nYour refund was approved.',
      },
    ]);
    expect(transcript.readHistory(sessionId)).toEqual([
      {
        kind: 'turn',
        id: inputIdOf(firstRun),
        sessionId,
        timestamp: 0,
        userIntent: 'Hi',
        assistantMessage: 'Looking now.',
        uiChange: 'applied: "x"',
      },
      {
        kind: 'injection',
        id: MessageId('injected-1'),
        sessionId,
        timestamp: 3,
        content: 'Your refund was approved.',
      },
    ]);
  });
});

function recordRunWithTool(
  transcript: Transcript,
  runId: RunId,
  text: string,
): void {
  transcript.recordUserInput(runId, inputIdOf(runId), text, 0);
  transcript.recordToolCall(runId, CallId('c1'), 'latest_order', {});
  transcript.recordToolResult(runId, CallId('c1'), true, 'done');
  transcript.recordEnding(runId, {
    reason: 'completed',
  });
}

function renderedRunWithTool(
  runId: RunId,
  text: string,
): { role: 'user' | 'assistant'; content: string }[] {
  return [
    { role: 'user', content: text },
    {
      role: 'assistant',
      content: [
        `[tool call ${runId}:c1] latest_order {}`,
        `[tool result ${runId}:c1] ok: done`,
      ].join('\n'),
    },
  ];
}

function renderedChars(transcript: Transcript): number {
  return transcript
    .renderPriorMessages()
    .flatMap((message) => message.content.split('\n'))
    .reduce((total, line) => total + line.length, 0);
}

function serialized(transcript: Transcript): string {
  return JSON.stringify(transcript.renderPriorMessages());
}

function inputIdOf(runId: RunId): MessageId {
  return MessageId(`input-of-${runId}`);
}
