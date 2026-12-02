import type { AgentRunClock } from './agent-run.js';
import type { HistoryChange, HistoryEntryKey } from './transcript.js';

/** Most often a streamed reply resends its history entry, in milliseconds. */
export const HISTORY_THROTTLE_MS = 100;

/** Decides when each history entry change goes out. */
export interface HistoryThrottle {
  /**
   * Sends the entry `key` names at once for a structural change. Reply text
   * waits for the window of its key, which the first pending change opens
   * and later ones neither reset nor extend.
   */
  change(key: HistoryEntryKey, change: HistoryChange): void;
  /** Cancels every pending send. Later changes send nothing. */
  close(): void;
}

/** Options of {@link createHistoryThrottle}. */
export interface HistoryThrottleOptions {
  readonly intervalMs: number;
  readonly scheduleTimeout: AgentRunClock['scheduleTimeout'];
  /** Reads the entry `key` names and sends it. */
  readonly send: (key: HistoryEntryKey) => void;
}

/** Creates a per-entry {@link HistoryThrottle} with a trailing send. */
export function createHistoryThrottle({
  intervalMs,
  scheduleTimeout,
  send,
}: HistoryThrottleOptions): HistoryThrottle {
  const pending = new Map<string, () => void>();
  let closed = false;

  const sendNow = (key: HistoryEntryKey) => {
    const id = idOf(key);
    pending.get(id)?.();
    pending.delete(id);
    send(key);
  };

  return {
    change(key, change) {
      if (closed) return;
      const id = idOf(key);
      switch (change) {
        case 'reply_text':
          if (pending.has(id)) return;
          pending.set(
            id,
            scheduleTimeout(() => {
              pending.delete(id);
              send(key);
            }, intervalMs),
          );
          return;
        case 'run_ended':
          if (pending.has(id)) sendNow(key);
          return;
        default:
          sendNow(key);
      }
    },
    close() {
      closed = true;
      for (const cancel of pending.values()) cancel();
      pending.clear();
    },
  };
}

function idOf(key: HistoryEntryKey): string {
  return key.kind === 'run' ? `run:${key.runId}` : `injection:${key.messageId}`;
}
