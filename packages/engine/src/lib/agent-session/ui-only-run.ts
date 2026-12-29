import type {
  AgentChartRequestInput,
  AgentEvent,
  AgentUiSettlement,
  AgentUiAppliedInput,
  AgentUtteranceInput,
  UserIntentReason,
} from '@maelstrom-co/protocol';
import { RunId } from '@maelstrom-co/protocol';

import type { RunObserver } from './agent-diagnostics.js';
import type { OrderedEmitter } from './ordered-emitter.js';
import {
  buildAcceptanceEvents,
  buildRunEnding,
  type RunFailure,
} from './run-events.js';
import type { ScreenChangeBatchGoal } from './screen-change-batch.js';
import type {
  ScreenChangeJobEvent,
  ScreenChangeQueue,
} from './screen-change-queue.js';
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
  /** Whether this connection has an uncertain client-dispatched write. */
  isStopped(): boolean;
  /**
   * Accepts an utterance at once and resolves when its run has emitted
   * `finished`, or when the runs close.
   */
  enqueue(input: AgentUtteranceInput): Promise<void>;
  /** Plans the exact client snapshot. An uncertain write retires this connection. */
  enqueueChart(input: AgentChartRequestInput): Promise<void>;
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
  let chartRun: UiOnlyRun | undefined;
  let retainedRuns = 0;
  let stopCode: string | undefined;

  return {
    pendingRuns: () => pending.size,
    isStopped: () => stopCode !== undefined,
    enqueue,
    enqueueChart: enqueue,
    acknowledge(input) {
      if (!closed) screenChanges.acknowledge(input);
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

  function enqueue(input: UiOnlyRun['input']): Promise<void> {
    if (closed) return Promise.resolve();
    const run: UiOnlyRun = {
      input,
      runId: RunId(crypto.randomUUID()),
      started: undefined,
      done: deferred(),
      recorded: false,
      settled: false,
      retainChart:
        (chartRun !== undefined && !chartRun.settled) ||
        unsubmitted.some(({ input }) => input.type === 'chart_request'),
    };
    pending.add(run);
    unsubmitted.push(run);
    events.emit(...buildAcceptanceEvents(input.inputId, run.runId));
    if (!closed) run.started = readClock();
    // Inside a listener the acceptance events wait behind the event being
    // delivered, and a microtask runs only once the outermost delivery ended.
    if (events.isDelivering()) queueMicrotask(flush);
    else flush();
    return run.done.promise;
  }

  function readClock(): number | null {
    try {
      return clock();
    } catch {
      // Timing is optional once an input is accepted. A host clock must not strand the FIFO.
      return null;
    }
  }

  // Submits from the head so input sent from a listener or observer plans behind the input being accepted.
  function flush() {
    if (flushing || events.isDelivering()) return;
    flushing = true;
    try {
      while (!closed && stopCode === undefined && chartRun === undefined) {
        const run = unsubmitted[0];
        // A send from an injected clock waits until the head's timing is initialized.
        if (run?.started === undefined) return;
        // A newer Chart must not replan work already queued against the acknowledgment.
        if (!run.retainChart && retainedRuns > 0) return;
        unsubmitted.shift();
        if (run.input.type === 'chart_request') chartRun = run;
        if (run.retainChart) retainedRuns++;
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
      {
        source: input.type === 'utterance' ? input.source : 'chart_request',
        disposition: 'ui_only',
      },
      () =>
        input.type === 'utterance'
          ? { text: input.text }
          : { request: structuredClone(input.request) },
    );
  }

  function submit(run: UiOnlyRun) {
    const { input, runId } = run;
    if (!run.retainChart)
      screenChanges.noteChart(
        input.type === 'utterance' ? input.chart : input.request,
      );
    const intents =
      input.type === 'chart_request'
        ? input.request.context.updateReasons.filter(
            (reason) => reason.type === 'user_intent',
          )
        : [];
    const text = input.type === 'utterance' ? input.text : intents[0]?.intent;
    screenChanges.request(
      {
        runId,
        inputId: input.inputId,
        goals:
          intents.length === 0
            ? [
                {
                  callId: input.inputId,
                  reasonId: crypto.randomUUID(),
                  goal: text ?? 'Update the screen',
                },
              ]
            : nativeGoals(input.inputId, intents),
        reply: true,
        ...(input.type === 'chart_request'
          ? { chartRequest: input.request }
          : {}),
      },
      {
        onUncertain:
          input.type === 'chart_request'
            ? (code) => {
                stopCode = code;
              }
            : undefined,
        onEvent: (event) => {
          switch (event.type) {
            case 'started':
              transcript.recordUserInput(
                runId,
                input.inputId,
                text ?? '',
                wallClock(),
              );
              run.recorded = true;
              observe(runId, input.inputId, 'engine.agent.run.started', {
                disposition: 'ui_only',
              });
              break;
            // Before the next run's started event, so each reply and ending follow their own input.
            case 'settled': {
              const ending = endingOf(run, event);
              run.settled = true;
              if (
                input.type === 'chart_request' &&
                ending?.settlement.continuation === 'fenced'
              )
                stopCode ??= ending.failure?.code ?? 'ui_apply_unknown';
              queueMicrotask(() => finish(run, ending));
              if (ending !== undefined && run.recorded) record(runId, ending);
              break;
            }
          }
        },
      },
    );
  }

  function finish(run: UiOnlyRun, ending: UiOnlyRunEnding | undefined) {
    if (closed || !pending.has(run)) return;
    if (ending !== undefined) {
      const now = readClock() ?? run.started ?? 0;
      if (closed) return;
      const { events: wire, metadata } = buildRunEnding(
        { runId: run.runId, started: run.started ?? now },
        now,
        ending.reply,
        ending.failure,
        undefined,
        ending.screenUnconfirmed,
        ending.settlement,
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
    if (run.retainChart) retainedRuns--;
    if (chartRun === run) {
      chartRun = undefined;
      if (stopCode !== undefined) {
        for (const queued of unsubmitted.splice(0)) {
          if (closed) break;
          const failure = {
            ...failureOf(stopCode),
            reason: 'cancelled' as const,
          };
          const now = readClock() ?? queued.started ?? 0;
          if (closed) break;
          const ending = buildRunEnding(
            { runId: queued.runId, started: queued.started ?? now },
            now,
            undefined,
            failure,
            undefined,
            undefined,
            {
              inputId: queued.input.inputId,
              application: { status: 'not_dispatched' },
              continuation: 'fenced',
              goals: [],
            },
          );
          events.emit(...ending.events);
          observe(
            queued.runId,
            queued.input.inputId,
            'engine.agent.run.finished',
            ending.metadata,
          );
          pending.delete(queued);
          queued.done.resolve();
        }
      }
    }
    flush();
  }

  function record(runId: RunId, ending: UiOnlyRunEnding) {
    const { reply, failure, settlement } = ending;
    if (reply !== undefined)
      transcript.recordMessage(runId, `${runId}:reply`, reply);
    transcript.recordEnding(
      runId,
      failure === undefined
        ? { reason: 'completed', uiOutcome: { settlement } }
        : {
            reason: 'error',
            code: failure.code,
            error: failure.error,
            uiOutcome: {
              settlement,
              failure: { code: failure.code, error: failure.error },
            },
          },
    );
  }
}

interface UiOnlyRun {
  readonly retainChart: boolean;
  readonly input: AgentUtteranceInput | AgentChartRequestInput;
  readonly runId: RunId;
  started: number | null | undefined;
  readonly done: Deferred;
  recorded: boolean;
  settled: boolean;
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
  readonly settlement: AgentUiSettlement;
}

const FAILURE_TEXT: ReadonlyMap<string, string> = new Map([
  ['ui_apply_failed', 'The UI change could not be fully applied.'],
  ['ui_apply_unknown', 'The UI change has an unknown outcome.'],
  ['ui_ack_timeout', 'The UI acknowledgement did not arrive.'],
]);

function nativeGoals(
  callId: string,
  intents: readonly UserIntentReason[],
): readonly ScreenChangeBatchGoal[] {
  const ids = new Set(intents.map(({ id }) => id));
  let anonymous = 0;
  return intents.map(({ id, intent, referents }) => {
    let reasonId = id;
    if (reasonId === undefined) {
      do {
        reasonId = `native-${++anonymous}`;
      } while (ids.has(reasonId));
    }
    return {
      callId,
      reasonId,
      goal: intent,
      ...(referents === undefined ? {} : { referents }),
    };
  });
}

function endingOf(
  { input }: UiOnlyRun,
  {
    results,
    application,
    goals = [],
  }: Extract<ScreenChangeJobEvent, { type: 'settled' }>,
): UiOnlyRunEnding | undefined {
  if (!results.length || results.every(({ status }) => status === 'cancelled'))
    return;
  const failed = results.find(({ status }) => status === 'failed');
  const code =
    application?.code ??
    results.find((result) => result.code !== undefined)?.code ??
    (failed ? 'planning_failed' : undefined);
  const screenUnconfirmed =
    application === undefined &&
    results.some(
      (result) => result.status === 'unknown' || result.screenUnconfirmed,
    );
  const named =
    input.type === 'chart_request'
      ? new Set(
          input.request.context.updateReasons.flatMap((reason) =>
            reason.type === 'user_intent' && reason.id !== undefined
              ? [reason.id]
              : [],
          ),
        )
      : undefined;
  const settlement: AgentUiSettlement = {
    inputId: input.inputId,
    application: application?.wire ?? { status: 'not_dispatched' },
    goals: named ? goals.filter(({ verdict }) => named.has(verdict.id)) : goals,
    continuation:
      application?.wire.status === 'unknown' || screenUnconfirmed
        ? 'fenced'
        : 'safe',
  };
  if (code !== undefined) return { settlement, failure: failureOf(code) };
  const questions =
    results
      .filter(({ status }) => status === 'needs_clarification')
      .map(clarificationReply)
      .filter((question) => question !== undefined)
      .join('\n\n') || undefined;
  return {
    settlement,
    reply:
      questions ??
      results.find(({ userMessage }) => userMessage !== undefined)?.userMessage,
    ...(screenUnconfirmed ? { screenUnconfirmed: true } : {}),
  };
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
