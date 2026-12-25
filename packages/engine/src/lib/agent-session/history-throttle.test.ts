import { expect, test } from 'bun:test';

import { MessageId, RunId } from '@maelstrom-co/protocol';

import { createFakeAgentRunTime } from './__test-helpers__/fake-agent-run-time.js';
import { createHistoryThrottle } from './history-throttle.js';
import type { HistoryEntryKey } from './transcript.js';

const run = (id: string): HistoryEntryKey => ({
  kind: 'run',
  runId: RunId(id),
});

function throttleOver(texts: Map<string, string>) {
  const time = createFakeAgentRunTime();
  const sent: { at: number; key: string; text: string | undefined }[] = [];
  const throttle = createHistoryThrottle({
    intervalMs: 100,
    scheduleTimeout: time.clock.scheduleTimeout,
    send: (key) => {
      const id = key.kind === 'run' ? key.runId : key.messageId;
      sent.push({ at: time.clock.now(), key: id, text: texts.get(id) });
    },
  });
  return {
    throttle,
    sent,
    time,
    advance(ms: number) {
      time.advance(ms);
    },
  };
}

test('a burst of reply text in one window sends once with the latest text', () => {
  const texts = new Map<string, string>();
  const { throttle, sent, advance } = throttleOver(texts);
  for (const text of ['He', 'Hell', 'Hello']) {
    texts.set('r1', text);
    throttle.change(run('r1'), 'reply_text');
    advance(10);
  }
  expect(sent).toEqual([]);
  advance(70);
  expect(sent).toEqual([{ at: 100, key: 'r1', text: 'Hello' }]);
  advance(500);
  expect(sent).toHaveLength(1);
});

test('a steady stream sends about once per interval without extending the window', () => {
  const texts = new Map<string, string>();
  const { throttle, sent, advance } = throttleOver(texts);
  for (let at = 0; at < 350; at += 10) {
    texts.set('r1', `text at ${at}`);
    throttle.change(run('r1'), 'reply_text');
    advance(10);
  }
  for (let step = 0; step < 10; step += 1) advance(10);
  expect(sent.map((event) => event.at)).toEqual([100, 200, 300, 400]);
  expect(sent.at(-1)?.text).toBe('text at 340');
});

test('a closing message right after reply text sends once at once and leaves no stale send', () => {
  const texts = new Map<string, string>();
  const { throttle, sent, time, advance } = throttleOver(texts);
  texts.set('r1', 'partial');
  throttle.change(run('r1'), 'reply_text');
  advance(20);
  texts.set('r1', 'partial and final');
  throttle.change(run('r1'), 'closing_message');
  expect(sent).toEqual([{ at: 20, key: 'r1', text: 'partial and final' }]);
  expect(time.pending()).toBe(0);
  advance(500);
  expect(sent).toHaveLength(1);
});

test('user input, UI change notes and injected messages send at once', () => {
  const texts = new Map<string, string>([
    ['r1', 'input'],
    ['m1', 'injected'],
  ]);
  const { throttle, sent } = throttleOver(texts);
  throttle.change(run('r1'), 'user_input');
  throttle.change(run('r1'), 'ui_change');
  throttle.change(
    { kind: 'injection', messageId: MessageId('m1') },
    'injected_message',
  );
  expect(sent.map((event) => event.key)).toEqual(['r1', 'r1', 'm1']);
});

test('a run ending sends pending reply text at once and sends nothing when none is pending', () => {
  const texts = new Map<string, string>([['r1', 'done']]);
  const { throttle, sent, time } = throttleOver(texts);
  throttle.change(run('r1'), 'run_ended');
  expect(sent).toEqual([]);
  throttle.change(run('r1'), 'reply_text');
  throttle.change(run('r1'), 'run_ended');
  expect(sent).toEqual([{ at: 0, key: 'r1', text: 'done' }]);
  expect(time.pending()).toBe(0);
});

test('nothing is sent after close', () => {
  const texts = new Map<string, string>([['r1', 'partial']]);
  const { throttle, sent, time, advance } = throttleOver(texts);
  throttle.change(run('r1'), 'reply_text');
  throttle.close();
  expect(time.pending()).toBe(0);
  advance(500);
  throttle.change(run('r1'), 'closing_message');
  throttle.change(run('r2'), 'reply_text');
  advance(500);
  expect(sent).toEqual([]);
});

test('separate runs and injections throttle independently', () => {
  const texts = new Map<string, string>([
    ['r1', 'one'],
    ['r2', 'two'],
  ]);
  const { throttle, sent, advance } = throttleOver(texts);
  throttle.change(run('r1'), 'reply_text');
  advance(50);
  throttle.change(run('r2'), 'reply_text');
  throttle.change(run('r1'), 'closing_message');
  expect(sent.map((event) => event.key)).toEqual(['r1']);
  advance(50);
  expect(sent.map((event) => event.key)).toEqual(['r1']);
  advance(50);
  expect(sent).toEqual([
    { at: 50, key: 'r1', text: 'one' },
    { at: 150, key: 'r2', text: 'two' },
  ]);
});

test.each(['schedule', 'cancel'] as const)(
  'a stale callback from a failed %s cannot publish or clear its replacement',
  (failure) => {
    const callbacks: (() => void)[] = [];
    const sent: HistoryEntryKey[] = [];
    let cancellations = 0;
    const throttle = createHistoryThrottle({
      intervalMs: 100,
      send: (key) => sent.push(key),
      scheduleTimeout(callback) {
        callbacks.push(callback);
        if (callbacks.length === 1 && failure === 'schedule')
          throw new Error('Schedule failed.');
        return () => {
          cancellations++;
          throw new Error('Cancel failed.');
        };
      },
    });
    const key = run('r1');
    throttle.change(key, 'reply_text');
    if (failure === 'cancel') throttle.change(key, 'ui_settled');
    expect(sent).toEqual([key]);
    throttle.change(key, 'reply_text');
    callbacks[0]();
    throttle.change(key, 'reply_text');
    expect(callbacks).toHaveLength(2);
    expect(sent).toEqual([key]);
    callbacks[1]();
    expect(sent).toEqual([key, key]);
    throttle.close();
    expect(cancellations).toBe(failure === 'cancel' ? 1 : 0);
  },
);

test('close invalidates every reply window before calling any throwing canceler', () => {
  const callbacks: (() => void)[] = [];
  const sent: HistoryEntryKey[] = [];
  let cancellations = 0;
  const throttle = createHistoryThrottle({
    intervalMs: 100,
    send: (key) => sent.push(key),
    scheduleTimeout(callback) {
      callbacks.push(callback);
      return () => {
        cancellations++;
        callbacks.forEach((fire) => fire());
        throw new Error('Cancel failed.');
      };
    },
  });
  throttle.change(run('r1'), 'reply_text');
  throttle.change(run('r2'), 'reply_text');
  expect(() => throttle.close()).not.toThrow();
  throttle.close();
  expect(cancellations).toBe(2);
  expect(sent).toEqual([]);
});
