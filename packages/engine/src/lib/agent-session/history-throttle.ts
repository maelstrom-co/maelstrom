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
  type ReplyWindow = { cancel?: () => void };
  const pending = new Map<string, ReplyWindow>();
  let closed = false;

  const cancelWindow = (window: ReplyWindow | undefined) => {
    try {
      window?.cancel?.();
    } catch {
      // Once detached, a failed canceler cannot affect a later window.
    }
  };

  const sendNow = (key: HistoryEntryKey, id: string) => {
    const window = pending.get(id);
    pending.delete(id);
    cancelWindow(window);
    if (!closed) send(key);
  };

  const scheduleReply = (key: HistoryEntryKey, id: string) => {
    const window: ReplyWindow = {};
    pending.set(id, window);
    const publish = () => {
      if (pending.get(id) !== window) return;
      pending.delete(id);
      if (!closed) send(key);
    };
    try {
      window.cancel = scheduleTimeout(publish, intervalMs);
    } catch {
      publish();
      return;
    }
    if (pending.get(id) !== window) cancelWindow(window);
  };

  return {
    change(key, change) {
      if (closed) return;
      const id = idOf(key);
      switch (change) {
        case 'reply_text':
          if (!pending.has(id)) scheduleReply(key, id);
          return;
        case 'run_ended':
          if (pending.has(id)) sendNow(key, id);
          return;
        default:
          sendNow(key, id);
      }
    },
    close() {
      closed = true;
      const windows = [...pending.values()];
      pending.clear();
      for (const window of windows) cancelWindow(window);
    },
  };
}

function idOf(key: HistoryEntryKey): string {
  return key.kind === 'run' ? `run:${key.runId}` : `injection:${key.messageId}`;
}
