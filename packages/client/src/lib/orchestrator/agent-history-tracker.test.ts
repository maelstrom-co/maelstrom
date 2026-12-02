import { describe, expect, it } from 'bun:test';

import {
  MessageId,
  type SessionHistoryEntry,
  SessionId,
} from '@maelstrom-co/protocol';

import {
  AgentHistoryTracker,
  EMPTY_AGENT_HISTORY,
} from './agent-history-tracker.js';

describe('AgentHistoryTracker', () => {
  it('starts idle and empty without loading', () => {
    const { tracker, loads } = setup();

    expect(tracker.store.state).toBe(EMPTY_AGENT_HISTORY);
    expect(loads.length).toBe(0);
  });

  it('loads once connected and a subscriber is present', async () => {
    const { tracker, loads } = setup();
    tracker.connected();
    expect(loads.length).toBe(0);

    tracker.store.subscribe(() => undefined);
    expect(loads.length).toBe(1);
    expect(tracker.store.state.status).toBe('loading');

    loads[0]?.resolve([turn('a', 'hi', 'hello')]);
    await flush();

    expect(tracker.store.state).toEqual({
      status: 'ready',
      entries: [turn('a', 'hi', 'hello')],
      error: null,
    });
  });

  it('loads on connect when a subscriber is already present', () => {
    const { tracker, loads } = setup();
    tracker.store.subscribe(() => undefined);
    expect(loads.length).toBe(0);

    tracker.connected();

    expect(loads.length).toBe(1);
  });

  it('upserts a pushed entry by id, appending a new one', async () => {
    const { tracker, loads } = await loaded([turn('a', 'hi', 'hello')]);
    void loads;

    tracker.receive(turn('b', 'find my order'));
    tracker.receive(turn('b', 'find my order', 'Looking'));
    tracker.receive(turn('b', 'find my order', 'Looking it up'));

    expect(tracker.store.state.entries).toEqual([
      turn('a', 'hi', 'hello'),
      turn('b', 'find my order', 'Looking it up'),
    ]);
  });

  it('shows pushes during a load and keeps the loaded version of an entry it returns', async () => {
    const { tracker, loads } = setup();
    tracker.store.subscribe(() => undefined);
    tracker.connected();

    tracker.receive(turn('a', 'hi'));
    tracker.receive(turn('b', 'next'));
    expect(tracker.store.state.entries).toEqual([
      turn('a', 'hi'),
      turn('b', 'next'),
    ]);

    loads[0]?.resolve([turn('a', 'hi', 'hello')]);
    await flush();

    expect(tracker.store.state.entries).toEqual([
      turn('a', 'hi', 'hello'),
      turn('b', 'next'),
    ]);
  });

  it('reports a failed load and keeps the entries it had', async () => {
    const { tracker, loads, logged } = await loaded([turn('a', 'hi')]);
    tracker.disconnected();
    tracker.connected();

    const error = new Error('offline');
    loads[1]?.reject(error);
    await flush();

    expect(tracker.store.state).toEqual({
      status: 'error',
      entries: [turn('a', 'hi')],
      error,
    });
    expect(logged.length).toBe(1);
  });

  it('reloads on reconnect and replaces the entries', async () => {
    const { tracker, loads } = await loaded([turn('a', 'hi')]);

    tracker.disconnected();
    tracker.connected();
    loads[1]?.resolve([turn('c', 'fresh')]);
    await flush();

    expect(loads.length).toBe(2);
    expect(tracker.store.state.entries).toEqual([turn('c', 'fresh')]);
  });

  it('reads again when a subscriber returns after a reconnect with none present', async () => {
    const { tracker, loads } = setup();
    const first = tracker.store.subscribe(() => undefined);
    tracker.connected();
    loads[0]?.resolve([turn('a', 'hi')]);
    await flush();
    first.unsubscribe();

    tracker.disconnected();
    tracker.connected();
    expect(loads.length).toBe(1);

    tracker.store.subscribe(() => undefined);
    expect(loads.length).toBe(2);
    loads[1]?.resolve([turn('c', 'fresh')]);
    await flush();

    expect(tracker.store.state.entries).toEqual([turn('c', 'fresh')]);
  });

  it('does not read again when a subscriber returns on the same connection', async () => {
    const { tracker, loads } = setup();
    const first = tracker.store.subscribe(() => undefined);
    tracker.connected();
    loads[0]?.resolve([turn('a', 'hi')]);
    await flush();
    first.unsubscribe();

    tracker.store.subscribe(() => undefined);

    expect(loads.length).toBe(1);
    expect(tracker.store.state.status).toBe('ready');
  });

  it('keeps a turn and an injected message that share an id apart', async () => {
    const { tracker, loads } = await loaded([turn('x', 'hi')]);

    tracker.receive(injection('x', 'Welcome back'));
    tracker.receive(turn('x', 'hi', 'hello'));
    expect(tracker.store.state.entries).toEqual([
      turn('x', 'hi', 'hello'),
      injection('x', 'Welcome back'),
    ]);

    tracker.disconnected();
    tracker.connected();
    tracker.receive(injection('x', 'Welcome back'));
    loads[1]?.resolve([turn('x', 'hi', 'hello')]);
    await flush();
    tracker.receive(turn('x', 'hi', 'hello there'));

    expect(tracker.store.state.entries).toEqual([
      turn('x', 'hi', 'hello there'),
      injection('x', 'Welcome back'),
    ]);
  });

  it('resets on a new session and ignores the earlier load', async () => {
    const { tracker, loads } = setup();
    tracker.store.subscribe(() => undefined);
    tracker.connected();

    tracker.reset();
    expect(tracker.store.state.entries).toEqual([]);
    expect(loads.length).toBe(2);

    loads[0]?.resolve([turn('old', 'stale')]);
    loads[1]?.resolve([turn('new', 'fresh')]);
    await flush();

    expect(tracker.store.state.entries).toEqual([turn('new', 'fresh')]);
  });

  it('resets to idle when no subscriber is present', () => {
    const { tracker, loads } = setup();
    tracker.connected();
    tracker.receive(turn('a', 'hi'));

    tracker.reset();

    expect(tracker.store.state).toBe(EMPTY_AGENT_HISTORY);
    expect(loads.length).toBe(0);
  });

  it('stops after dispose', async () => {
    const { tracker, loads } = setup();
    tracker.store.subscribe(() => undefined);
    tracker.connected();

    tracker.dispose();
    loads[0]?.resolve([turn('a', 'hi')]);
    tracker.receive(turn('b', 'later'));
    await flush();

    expect(tracker.store.state.entries).toEqual([]);
  });

  it('reports a throwing subscriber to the logger and still notifies the others', () => {
    const { tracker, logged } = setup();
    let notified = 0;
    tracker.store.subscribe(() => {
      throw new Error('boom');
    });
    tracker.store.subscribe(() => {
      notified++;
    });

    tracker.receive(turn('a', 'hi'));

    expect(notified).toBe(1);
    expect(logged.length).toBe(1);
  });
});

const SESSION = SessionId('session-1');

function turn(
  id: string,
  userIntent: string,
  assistantMessage?: string,
): SessionHistoryEntry {
  return {
    kind: 'turn',
    id: MessageId(id),
    sessionId: SESSION,
    timestamp: 1,
    userIntent,
    ...(assistantMessage === undefined ? {} : { assistantMessage }),
  };
}

function injection(id: string, content: string): SessionHistoryEntry {
  return {
    kind: 'injection',
    id: MessageId(id),
    sessionId: SESSION,
    timestamp: 1,
    content,
  };
}

type PendingLoad = {
  resolve(entries: readonly SessionHistoryEntry[]): void;
  reject(error: unknown): void;
};

function setup() {
  const loads: PendingLoad[] = [];
  const logged: unknown[] = [];
  const tracker = new AgentHistoryTracker(
    () =>
      new Promise<readonly SessionHistoryEntry[]>((resolve, reject) => {
        loads.push({ resolve, reject });
      }),
    {
      warn: (...args: unknown[]) => logged.push(args),
      error: (...args: unknown[]) => logged.push(args),
    },
  );
  return { tracker, loads, logged };
}

async function loaded(entries: readonly SessionHistoryEntry[]) {
  const harness = setup();
  harness.tracker.store.subscribe(() => undefined);
  harness.tracker.connected();
  harness.loads[0]?.resolve(entries);
  await flush();
  return harness;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
