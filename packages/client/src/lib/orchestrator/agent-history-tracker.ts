import type { SessionHistoryEntry } from '@maelstrom-co/protocol';
import type { Observer, Store, Subscription } from '@tanstack/store';

import type { Logger } from '../utils/logger.js';
import { GuardedStore } from './guarded-store.js';

/**
 * Where the conversation history stands: `idle` before anything subscribed
 * while connected, `loading` while the Engine's history is being read,
 * `ready` once it was read and `error` when the newest read failed.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export type AgentHistoryStatus = 'idle' | 'loading' | 'ready' | 'error';

/**
 * The conversation of the Orchestrator's session as the Engine projects it,
 * kept live by the history updates the Engine pushes.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export type AgentHistorySnapshot = {
  /** Whether the history was read, is being read or failed to read. */
  readonly status: AgentHistoryStatus;
  /**
   * History entries, oldest first, in the shape `Orchestrator.getHistory`
   * returns. A turn whose Agent Run is still going shows what it recorded so
   * far and grows as the run streams.
   */
  readonly entries: readonly SessionHistoryEntry[];
  /** Why the newest read failed. Null unless `status` is `error`. */
  readonly error: Error | null;
};

/** The snapshot before any history was read or pushed. */
export const EMPTY_AGENT_HISTORY: AgentHistorySnapshot = Object.freeze({
  status: 'idle',
  entries: Object.freeze([]),
  error: null,
});

/**
 * Keeps the session history in {@link AgentHistoryTracker.store}: reads it
 * when the connection is connected and the store has a subscriber, and
 * upserts each entry the Engine pushes by its kind and id.
 */
export class AgentHistoryTracker {
  /**
   * The live session history. A subscriber that throws is reported to the
   * logger and does not keep the other subscribers from the same change.
   */
  readonly store: Store<AgentHistorySnapshot>;
  readonly #load: () => Promise<readonly SessionHistoryEntry[]>;
  readonly #logger: Pick<Logger, 'warn' | 'error'>;
  #connected = false;
  #readThisConnection = false;
  #disposed = false;
  #subscribers = 0;
  #generation = 0;
  #pushedDuringLoad: Map<string, SessionHistoryEntry> | null = null;

  /**
   * `load` reads the history of the current session from the current
   * connector. A failed read is reported to `logger` as a warning.
   */
  constructor(
    load: () => Promise<readonly SessionHistoryEntry[]>,
    logger: Pick<Logger, 'warn' | 'error'>,
  ) {
    this.#load = load;
    this.#logger = logger;
    this.store = new SubscriberCountingStore(
      EMPTY_AGENT_HISTORY,
      (error) =>
        this.#logger.error('Agent history store subscriber threw', error),
      (delta) => this.#subscribersChanged(delta),
    );
  }

  /** Records that the connection is connected and reads the history when observed. */
  connected(): void {
    if (this.#disposed || this.#connected) return;
    this.#connected = true;
    this.#readThisConnection = false;
    if (this.#subscribers > 0) this.#startLoad();
  }

  /** Records that the connection dropped. The entries stay until the next read. */
  disconnected(): void {
    this.#connected = false;
  }

  /** Clears the history for a new session and reads it again when observed. */
  reset(): void {
    if (this.#disposed) return;
    this.#generation++;
    this.#pushedDuringLoad = null;
    this.#publish(EMPTY_AGENT_HISTORY);
    if (this.#connected && this.#subscribers > 0) this.#startLoad();
  }

  /** Replaces the entry with the same kind and id, or appends a new one. */
  receive(entry: SessionHistoryEntry): void {
    if (this.#disposed) return;
    this.#pushedDuringLoad?.set(entryKey(entry), entry);
    const { state } = this.store;
    this.#publish({ ...state, entries: upsert(state.entries, entry) });
  }

  /** Stops reading and applying updates. The store keeps its last state. */
  dispose(): void {
    this.#disposed = true;
    this.#generation++;
    this.#pushedDuringLoad = null;
  }

  #subscribersChanged(delta: 1 | -1): void {
    this.#subscribers += delta;
    if (
      delta === 1 &&
      this.#subscribers === 1 &&
      this.#connected &&
      !this.#disposed &&
      this.store.state.status !== 'loading' &&
      !(this.store.state.status === 'ready' && this.#readThisConnection)
    )
      this.#startLoad();
  }

  #startLoad(): void {
    const generation = ++this.#generation;
    const pushed = new Map<string, SessionHistoryEntry>();
    this.#pushedDuringLoad = pushed;
    this.#publish({ ...this.store.state, status: 'loading', error: null });
    let read: Promise<readonly SessionHistoryEntry[]>;
    try {
      read = this.#load();
    } catch (error) {
      read = Promise.reject(error);
    }
    read.then(
      (loaded) => {
        if (generation !== this.#generation) return;
        this.#pushedDuringLoad = null;
        this.#readThisConnection = true;
        const loadedKeys = new Set(loaded.map(entryKey));
        let entries: readonly SessionHistoryEntry[] = Object.freeze([
          ...loaded,
        ]);
        for (const [key, entry] of pushed)
          if (!loadedKeys.has(key)) entries = upsert(entries, entry);
        this.#publish({ status: 'ready', entries, error: null });
      },
      (cause: unknown) => {
        if (generation !== this.#generation) return;
        this.#pushedDuringLoad = null;
        const error = cause instanceof Error ? cause : new Error(String(cause));
        this.#logger.warn('Agent history read failed', error);
        this.#publish({ ...this.store.state, status: 'error', error });
      },
    );
  }

  #publish(next: AgentHistorySnapshot): void {
    // Subscribers are guarded one by one. This catch is the fallback for a
    // throw the store raises itself, which arrives after the state is applied.
    try {
      this.store.setState(() => next);
    } catch (error) {
      this.#logger.error('Agent history store subscriber threw', error);
    }
  }
}

class SubscriberCountingStore<T> extends GuardedStore<T> {
  readonly #onSubscribersChanged: (delta: 1 | -1) => void;

  constructor(
    initialValue: T,
    onSubscriberError: (error: unknown) => void,
    onSubscribersChanged: (delta: 1 | -1) => void,
  ) {
    super(initialValue, onSubscriberError);
    this.#onSubscribersChanged = onSubscribersChanged;
  }

  override subscribe(
    observerOrFn: Observer<T> | ((value: T) => void),
  ): Subscription {
    const subscription = super.subscribe(observerOrFn);
    let active = true;
    this.#onSubscribersChanged(1);
    return {
      unsubscribe: () => {
        subscription.unsubscribe();
        if (!active) return;
        active = false;
        this.#onSubscribersChanged(-1);
      },
    };
  }
}

function upsert(
  entries: readonly SessionHistoryEntry[],
  entry: SessionHistoryEntry,
): readonly SessionHistoryEntry[] {
  const key = entryKey(entry);
  const index = entries.findIndex((current) => entryKey(current) === key);
  const next =
    index === -1
      ? [...entries, entry]
      : entries.map((current, at) => (at === index ? entry : current));
  return Object.freeze(next);
}

function entryKey({ kind, id }: SessionHistoryEntry): string {
  return `${kind}:${id}`;
}
