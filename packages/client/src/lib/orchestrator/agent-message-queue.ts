import {
  type AgentUiChangeEvent,
  MessageId,
  type RunId,
} from '@maelstrom-co/protocol';

import {
  toActionOutcomes,
  type SettledAgentChange,
} from './agent-conversation.js';
import type { SettledAgentRun } from './agent-run-state.js';
import type {
  AgentMessageSubmission,
  SendMessageOptions,
  AgentInputAcceptedEvent,
} from './conversation-event.types.js';
import type { IntentQueueOptions } from './intent-scheduler.types.js';

export type AgentApplicationResult = {
  readonly status:
    | 'applied'
    | 'no_change'
    | 'unknown'
    | 'failed'
    | 'not_submitted';
  readonly run?: SettledAgentRun;
};

export type QueuedAgentMessage = {
  readonly inputId: MessageId;
  readonly result: Promise<AgentApplicationResult>;
  readonly admission: 'queued' | 'active' | 'refused';
  readonly dispatched: Promise<boolean>;
};

type Entry = {
  id: MessageId;
  text: string;
  options: SendMessageOptions;
  resolve: (result: AgentApplicationResult) => void;
  cleanup: () => void;
  dispatched: (sent: boolean) => void;
};

type Active = {
  entry: Entry;
  runId?: RunId | null;
  terminal?: SettledAgentRun;
  changes: Map<string, AgentUiChangeEvent>;
  pending: Set<AgentUiChangeEvent>;
  ambiguous: boolean;
  failed: boolean;
};

/** Only utterances use this lane. In particular, ui_applied must never queue behind its own run. */
export class AgentMessageQueue {
  readonly #pending: Entry[] = [];
  #active?: Active;
  constructor(
    private readonly policy: IntentQueueOptions,
    private readonly connected: () => boolean,
    private readonly dispatch: (
      id: MessageId,
      text: string,
      options: SendMessageOptions,
      onSending: () => void,
    ) => AgentMessageSubmission,
  ) {}

  enqueue(
    text: string,
    options: SendMessageOptions & { signal?: AbortSignal } = {},
  ): QueuedAgentMessage {
    const id = MessageId();
    let resolve!: (value: AgentApplicationResult) => void;
    const promise = new Promise<AgentApplicationResult>((done) => {
      resolve = done;
    });
    let mark!: (sent: boolean) => void;
    const dispatched = new Promise<boolean>((done) => {
      mark = done;
    });
    const ticket = { inputId: id, result: promise, dispatched };
    const { signal, ...sendOptions } = options;
    if (
      !this.connected() ||
      signal?.aborted ||
      this.#pending.length >= (this.policy.capacity ?? 8)
    ) {
      resolve({ status: 'not_submitted' });
      mark(false);
      return { ...ticket, admission: 'refused' };
    }
    const retire = () => {
      const index = this.#pending.indexOf(entry);
      if (index < 0) return;
      this.#pending.splice(index, 1);
      entry.cleanup();
      mark(false);
      resolve({ status: 'not_submitted' });
    };
    const timer = setTimeout(retire, this.policy.maxWaitMs ?? 30_000);
    const entry: Entry = {
      id,
      text,
      options: sendOptions,
      dispatched: mark,
      resolve: (value) => {
        mark(false);
        resolve(value);
      },
      cleanup: () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', retire);
      },
    };
    signal?.addEventListener('abort', retire, { once: true });
    const queued = !!this.#active;
    this.#pending.push(entry);
    this.#drain();
    return { ...ticket, admission: queued ? 'queued' : 'active' };
  }

  #drain() {
    if (this.#active) return;
    const entry = this.#pending.shift();
    if (!entry) return;
    entry.cleanup();
    const active: Active = {
      entry,
      changes: new Map(),
      pending: new Set(),
      ambiguous: false,
      failed: false,
    };
    this.#active = active;
    // Timeout ends the caller's wait, not ownership of possibly running work.
    const timer = setTimeout(
      () => entry.resolve({ status: 'unknown' }),
      this.policy.activeTimeoutMs ?? 60_000,
    );
    entry.cleanup = () => clearTimeout(timer);
    const lost = () => {
      if (this.#active === active) entry.resolve({ status: 'unknown' });
    };
    try {
      void this.dispatch(entry.id, entry.text, entry.options, () =>
        entry.dispatched(true),
      ).result.then((run) => {
        if (this.#active !== active) return;
        active.terminal = run;
        this.#finish(active);
      }, lost);
    } catch {
      lost();
    }
  }

  accepted(event: AgentInputAcceptedEvent) {
    const a = this.#active;
    if (!a) return;
    if (event.inputId === a.entry.id) {
      if (a.runId !== undefined && a.runId !== event.runId) a.ambiguous = true;
      a.runId = event.runId;
    } else if (event.runId !== null && a.runId === event.runId)
      a.ambiguous = true;
  }

  observe(
    phase: 'started' | 'settled',
    event: AgentUiChangeEvent,
    settled?: SettledAgentChange,
  ) {
    const a = this.#active;
    if (!a) return;
    if (phase === 'started') {
      if (
        event.runId !== null &&
        a.runId !== undefined &&
        a.runId !== event.runId
      )
        return;
      if (!event.runId || !a.runId || a.changes.has(event.changeId))
        a.ambiguous = true;
      a.changes.set(event.changeId, event);
      a.pending.add(event);
    } else if (a.pending.delete(event)) {
      if (!settled || settled.batch.status === 'unknown') a.ambiguous = true;
      else if (
        settled.batch.status !== 'applied' ||
        toActionOutcomes(event.response, settled).some((outcome) => !outcome.ok)
      )
        a.failed = true;
      // Let the acknowledgement be handed to the connector before dispatching the next utterance.
      queueMicrotask(() => this.#finish(a));
    }
  }

  #finish(a: Active) {
    const run = a.terminal;
    if (this.#active !== a || !run || a.pending.size) return;
    let status: AgentApplicationResult['status'] = 'unknown';
    if (run.status === 'not_submitted') status = 'not_submitted';
    else if (!a.ambiguous && run.status !== 'lost') {
      if (run.status === 'failed' || a.failed || run.changeErrors.length)
        status = 'failed';
      else if (run.status === 'ignored' && !a.changes.size)
        status = 'no_change';
      else if (
        run.status === 'finished' &&
        run.disposition === 'ui_only' &&
        run.runId === a.runId &&
        !run.outcome.screenUnconfirmed
      )
        status = a.changes.size ? 'applied' : 'no_change';
    }
    a.entry.cleanup();
    a.entry.resolve({ status, run });
    this.#active = undefined;
    this.#drain();
  }

  reset() {
    this.#active?.entry.cleanup();
    this.#active?.entry.resolve({ status: 'unknown' });
    this.#active = undefined;
    for (const entry of this.#pending.splice(0)) {
      entry.cleanup();
      entry.resolve({ status: 'not_submitted' });
    }
  }
}
