import type {
  AgentEvent,
  AgentUiAppliedInput,
  AgentUtteranceInput,
} from '@maelstrom-co/protocol';
import { RunId } from '@maelstrom-co/protocol';

import { assertNever } from '../assert-never.js';
import type { RunObserver } from './agent-diagnostics.js';
import type { OrderedEmitter } from './ordered-emitter.js';
import {
  buildAcceptanceEvents,
  buildRunEnding,
  type RunFailure,
} from './run-events.js';
import type { ScreenChangeQueue } from './screen-change-queue.js';
import type { ScreenChangeResult } from './screen-change-result.js';
import type { Transcript } from './transcript.js';

/** Everything {@link createUiOnlyRuns} needs. */
export interface UiOnlyRunsOptions {
  /** Plans each utterance as a one-goal Screen Change that asks for a reply. Closed with the runs. */
  readonly screenChanges: ScreenChangeQueue;
  /** The connection's ordered event stream. */
  readonly events: OrderedEmitter<AgentEvent>;
  /** Receives the run diagnostics: accepted, started and finished. */
  readonly observe: RunObserver;
  /** Monotonic millisecond clock for measuring run duration. */
  readonly clock: () => number;
  /** Wall-clock milliseconds stamped on each run's user input in the transcript. */
  readonly wallClock: () => number;
  /**
   * The connection's transcript. A run records its utterance when it starts
   * planning, then its reply and its ending when its Screen Change settles,
   * before the next run starts planning.
   */
  readonly transcript: Transcript;
}

/**
 * The UI-only runs of one connection. Each utterance becomes one run that
 * emits `placeholder` and `accepted{disposition: 'ui_only'}`, plans through
 * the Screen Change queue, and ends with exactly one `finished`, preceded by
 * the reply `message` when the run succeeded with a reply. A run whose plan
 * changed nothing while the screen was unconfirmed, whether it replied or
 * asked a question, finishes successfully with `screenUnconfirmed`. No `started` event is emitted.
 */
export interface UiOnlyRuns {
  /** Runs accepted and not yet finished, including the one planning or awaiting acknowledgement. */
  pendingRuns(): number;
  /**
   * Accepts an utterance at once and resolves when its run has emitted
   * `finished`, or when the runs close.
   */
  enqueue(input: AgentUtteranceInput): Promise<void>;
  /** Settles the change awaiting acknowledgement through the Screen Change queue. */
  acknowledge(input: AgentUiAppliedInput): void;
  /** Resolves every pending `enqueue`, closes the Screen Change queue and emits nothing further. */
  close(): void;
}

/** Creates the {@link UiOnlyRuns} of one connection. */
export function createUiOnlyRuns({
  screenChanges,
  events,
  observe,
  clock,
  wallClock,
  transcript,
}: UiOnlyRunsOptions): UiOnlyRuns {
  const unsubmitted: UiOnlyRun[] = [];
  const pending = new Set<UiOnlyRun>();
  let closed = false;
  let flushing = false;

  return {
    pendingRuns: () => pending.size,
    enqueue(input) {
      if (closed) return Promise.resolve();
      const run: UiOnlyRun = {
        input,
        runId: RunId(crypto.randomUUID()),
        started: clock(),
        done: deferred(),
        recorded: false,
      };
      pending.add(run);
      unsubmitted.push(run);
      events.emit(...buildAcceptanceEvents(input.inputId, run.runId));
      // Inside a listener the acceptance events wait behind the event being
      // delivered, and a microtask runs only once the outermost delivery ended.
      if (events.isDelivering()) queueMicrotask(flush);
      else flush();
      return run.done.promise;
    },
    acknowledge(input) {
      if (closed) return;
      screenChanges.acknowledge(input);
    },
    close() {
      if (closed) return;
      closed = true;
      unsubmitted.length = 0;
      screenChanges.close();
      for (const run of pending) run.done.resolve();
      pending.clear();
    },
  };

  // Submits from the head so input sent from a listener or observer plans behind the input being accepted.
  function flush() {
    if (flushing) return;
    flushing = true;
    try {
      while (!closed) {
        const run = unsubmitted.shift();
        if (run === undefined) return;
        observeAccepted(run);
        if (!closed) submit(run);
      }
    } finally {
      flushing = false;
    }
  }

  function observeAccepted({ runId, input }: UiOnlyRun) {
    observe(
      runId,
      input.inputId,
      'engine.agent.input.accepted',
      { source: input.source, disposition: 'ui_only' },
      () => ({ text: input.text }),
    );
  }

  function submit(run: UiOnlyRun) {
    const { input, runId } = run;
    screenChanges.noteChart(input.chart);
    const [result] = screenChanges.request(
      {
        runId,
        inputId: input.inputId,
        goals: [
          {
            callId: input.inputId,
            reasonId: crypto.randomUUID(),
            goal: input.text,
          },
        ],
        reply: true,
      },
      {
        onEvent: (event) => {
          switch (event.type) {
            case 'started':
              transcript.recordUserInput(
                runId,
                input.inputId,
                input.text,
                wallClock(),
              );
              run.recorded = true;
              observe(runId, input.inputId, 'engine.agent.run.started', {
                disposition: 'ui_only',
              });
              break;
            // Before the next run's started event, so each reply and ending follow their own input.
            case 'settled': {
              const [settled] = event.results;
              if (settled !== undefined) record(run, settled);
              break;
            }
          }
        },
      },
    );
    void result?.then((settled) => finish(run, settled));
  }

  function finish(run: UiOnlyRun, result: ScreenChangeResult) {
    if (closed || !pending.has(run)) return;
    const ending = endingOf(result);
    if (ending !== undefined) {
      const { events: wire, metadata } = buildRunEnding(
        run,
        clock(),
        ending.reply,
        ending.failure,
        undefined,
        ending.screenUnconfirmed,
      );
      events.emit(...wire);
      observe(
        run.runId,
        run.input.inputId,
        'engine.agent.run.finished',
        metadata,
      );
    }
    // The pending slot is kept until finished listeners and observers ran, so pendingRuns() stays bounded.
    pending.delete(run);
    run.done.resolve();
  }

  function record(run: UiOnlyRun, result: ScreenChangeResult) {
    const ending = endingOf(result);
    if (!run.recorded || ending === undefined) return;
    const { runId } = run;
    const { reply, failure } = ending;
    if (reply !== undefined)
      transcript.recordMessage(runId, `${runId}:reply`, reply);
    transcript.recordEnding(
      runId,
      failure === undefined
        ? { reason: 'completed' }
        : { reason: 'error', code: failure.code, error: failure.error },
    );
  }
}

interface UiOnlyRun {
  readonly input: AgentUtteranceInput;
  readonly runId: RunId;
  readonly started: number;
  readonly done: Deferred;
  recorded: boolean;
}

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

function deferred(): Deferred {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

interface UiOnlyRunEnding {
  readonly reply?: string;
  readonly failure?: RunFailure;
  readonly screenUnconfirmed?: true;
}

const FAILURE_TEXT: ReadonlyMap<string, string> = new Map([
  ['ui_apply_failed', 'The UI change could not be fully applied.'],
  ['ui_ack_timeout', 'The UI acknowledgement did not arrive.'],
]);

function endingOf(result: ScreenChangeResult): UiOnlyRunEnding | undefined {
  switch (result.status) {
    case 'applied':
      return { reply: result.userMessage };
    // Without a code, a no-op plan settled while an earlier change was never acknowledged.
    case 'unknown':
      return result.code === undefined
        ? { reply: result.userMessage, screenUnconfirmed: true }
        : { failure: failureOf(result.code) };
    case 'needs_clarification':
      return result.code === undefined
        ? {
            reply: clarificationReply(result),
            screenUnconfirmed: result.screenUnconfirmed,
          }
        : { failure: failureOf(result.code) };
    case 'failed':
      return { failure: failureOf(result.code ?? 'planning_failed') };
    // Cancelled answers arrive only after close, and queued is never produced for a job.
    case 'cancelled':
    case 'queued':
      return undefined;
    default:
      return assertNever(result.status, 'ScreenChangeStatus');
  }
}

function failureOf(code: string): RunFailure {
  return { code, error: FAILURE_TEXT.get(code) ?? 'The UI request failed.' };
}

function clarificationReply({
  question,
  options,
}: ScreenChangeResult): string | undefined {
  if (question === undefined) return undefined;
  return options === undefined || options.length === 0
    ? question
    : `${question}\n${options.join(', ')}`;
}
