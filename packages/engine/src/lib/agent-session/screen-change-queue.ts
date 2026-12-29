import {
  AGENT_WIRE_VERSION,
  type AgentEvent,
  type AgentGoalResult,
  type AgentUiApplication,
  type AgentUiAppliedInput,
  type AgentUiChangeEvent,
  ChangeId,
  type ChartRequest,
  isErr,
  type MaelstromResponse,
  MessageId,
  type PlannerReasonVerdict,
  type Result,
  type RunId,
} from '@maelstrom-co/protocol';

import { assertNever } from '../assert-never.js';
import type { EngineError } from '../errors.js';
import type { Logger } from '../logger.js';
import {
  type DiagnosticObservers,
  observeUiChangeEmitted,
} from './agent-diagnostics.js';
import type { AgentRunClock } from './agent-run.js';
import { changeError } from './change-error.js';
import type { OrderedEmitter } from './ordered-emitter.js';
import type {
  ScreenChangeAuthority,
  ScreenChangePermit,
} from './screen-change-authority.js';
import type { ScreenChangeBatchGoal } from './screen-change-batch.js';
import { vesselIdsOnScreen } from './screen-change-on-screen.js';
import { buildScreenChangeRequest } from './screen-change-request.js';
import {
  applicationEvidenceSchema,
  describeScreenChangeResult,
  type ScreenChangeOutcome,
  type ScreenChangeResult,
} from './screen-change-result.js';
import {
  capScreenNote,
  describeLateScreenChange,
  describeUiChange,
} from './screen-note.js';
import type { PlanOutcome, SessionPlanner } from './session-planner.js';

/**
 * Screen Change goals of one Agent Run, planned as one Screen Change, such
 * as the `change_screen` calls of one model turn.
 */
export interface ScreenChangeJob {
  /** The Agent Run that asked for the Screen Change. */
  readonly runId: RunId;
  /** The utterance that started that run. */
  readonly inputId: MessageId;
  /**
   * The model turn whose `change_screen` calls the goals come from. Absent
   * when no model turn asked for the change, and then left out of the
   * Planner owner and of every diagnostic.
   */
  readonly turnId?: string;
  /** The goals, in admission order, each with its call id and reason id. */
  readonly goals: readonly ScreenChangeBatchGoal[];
  /**
   * Plans with a request that asks the Planner for a reply. The emitted
   * change keeps a reply that is not blank, and each result carries it as
   * `userMessage`. A result carries `code` when planning fails (the Planner
   * error tag, `internal_error` or `planning_timeout`), when no Chart is
   * known (`missing_chart`), or when the change sent fails or is not
   * acknowledged (`ui_apply_failed` or `ui_ack_timeout`), also on a
   * `needs_clarification` result whose partial change did. A `cancelled`
   * result, a no-op plan settled `unknown` because the screen was
   * unconfirmed and a goal the Planner's own verdict failed carry no `code`.
   * A clarification without a `code` that sent nothing while the screen was
   * unconfirmed carries `screenUnconfirmed`.
   */
  readonly reply?: true;
  /** Client-dispatched snapshot, including its original reasons and reply policy. */
  readonly chartRequest?: ChartRequest;
}

/** One lifecycle event of a Screen Change job, delivered synchronously. */
export type ScreenChangeJobEvent =
  /**
   * The job first moved into planning. Not delivered again when a newer
   * Chart plans it again, and never for a job that fails because no Chart
   * is known. A listener that throws on it fails the job with
   * `internal_error`.
   */
  | { readonly type: 'started' }
  /**
   * The job's goals settled, with their results in goal order. Delivered
   * once, before the next Screen Change starts, so the next job's `started`
   * comes after it. Also delivered for a job that never started, such as one
   * cancelled while queued or failed because no Chart is known. Never
   * delivered once the queue closed. A listener that throws on it is logged
   * and the next Screen Change still starts.
   */
  | {
      readonly type: 'settled';
      readonly results: readonly ScreenChangeResult[];
      /** Decisions made by the Planner, in goal order. */
      readonly goals?: readonly AgentGoalResult[];
      /** Whole-batch evidence for an emitted native change, independent of Planner verdicts. */
      readonly application?: BatchApplication;
    };

/** Per-request options of {@link ScreenChangeQueue.request}. */
export interface ScreenChangeRequestOptions {
  /**
   * Receives the job's lifecycle events. Passed with the request because
   * the job may start before `request` returns.
   */
  readonly onEvent?: (event: ScreenChangeJobEvent) => void;
  /** Lets the native Chart owner stop admission before uncertainty reaches host callbacks. */
  readonly onUncertain?: (code: 'ui_ack_timeout' | 'ui_apply_unknown') => void;
}

/** How long a Screen Change's Planner call may run before every goal fails with `planning_timeout`. */
export const SCREEN_CHANGE_PLANNING_TIMEOUT_MS = 30_000;

/** Everything a {@link ScreenChangeQueue} needs. */
export interface ScreenChangeQueueOptions {
  /**
   * Plans each Screen Change with a `skipReply: true` request, unless its job
   * asks for a reply. Any `userMessage` it returns is dropped from the change
   * of a job that did not ask for one. The call's signal aborts when the
   * planning timeout passes, the run that asked for the Screen Change is dropped, or
   * the queue closes.
   */
  readonly planner: SessionPlanner;
  /** Optional connection-owned policy for the final Screen Change. */
  readonly authority?: ScreenChangeAuthority;
  /** The connection's ordered event stream. */
  readonly events: OrderedEmitter<AgentEvent>;
  /**
   * Receives diagnostic observations of each Screen Change and change, and those that
   * belong to no run, such as an acknowledgement for an unknown change.
   */
  readonly diagnostics: DiagnosticObservers;
  /**
   * Records a Screen Note for a goal whose outcome settled after its run
   * stopped waiting, under the run and turn that asked for it. A job without
   * a model turn records none.
   */
  readonly recordScreenNote: (
    runId: RunId,
    turnId: string,
    text: string,
  ) => void;
  /**
   * Records a UI change note for every goal that settled with a change sent
   * for it, live or late, under the run and model turn that asked for it.
   * Not called once the queue closed.
   */
  readonly recordUiChange: (
    runId: RunId,
    turnId: string | undefined,
    text: string,
  ) => void;
  /** Receives warnings for Screen Changes dropped without a Chart and for failed Screen Changes. */
  readonly logger: Logger;
  /** Schedules a callback and returns a function that cancels it. */
  readonly scheduleTimeout: AgentRunClock['scheduleTimeout'];
  /**
   * How long an emitted change may await its acknowledgement. Its goals
   * that depend on the change then answer `unknown`, a goal with a
   * clarification verdict keeps `needs_clarification`, and the next Screen
   * Change starts.
   */
  readonly acknowledgementTimeoutMs: number;
  /**
   * How long a Screen Change's Planner call may run before the Screen Change fails. Defaults to
   * {@link SCREEN_CHANGE_PLANNING_TIMEOUT_MS}.
   */
  readonly planningTimeoutMs?: number;
}

/**
 * Screen Changes of one connection, planned one at a time in arrival order.
 * A Screen Change holds the queue from planning until the browser
 * acknowledges its change, and each one plans on the latest acknowledged
 * Chart. A Screen Change in planning restarts when an utterance brings a
 * Chart that changes its request.
 *
 * Every goal settles exactly once with a {@link ScreenChangeResult}: `applied`
 * when acknowledged or already on screen, `failed` when the Planner failed or
 * the browser refused the change before any Action ran, `unknown` when the
 * acknowledgement timed out or the browser applied only part of the change,
 * `needs_clarification` when the Planner asked a question, and `cancelled`
 * when the run was dropped before the change went out or the queue closed.
 * After an acknowledgement timeout the screen is unconfirmed until an
 * utterance or an acknowledgement brings a Chart. Until then a response that
 * changes nothing answers `unknown` instead of `applied`.
 * A Planner failure and an acknowledgement timeout also send an agent `error`
 * event carrying the Screen Change's `changeId` and `runId`. An outcome that
 * settles after its run stopped waiting becomes a Screen Note instead when
 * its job belongs to a model turn.
 *
 * A clarification's partial `layout` and `executionPlan` go out as a change
 * like any plan. Planner verdicts give each goal its own result by reason
 * id, and a goal without one takes the outcome's own result. A
 * clarification without verdicts also answers `onScreen`, unless the screen
 * is unconfirmed.
 */
export interface ScreenChangeQueue {
  /**
   * Queues one Screen Change for the goals and starts it at once when nothing
   * is planning or awaiting acknowledgement. Returns one answer per goal, in
   * order.
   */
  request(
    job: ScreenChangeJob,
    options?: ScreenChangeRequestOptions,
  ): readonly Promise<ScreenChangeResult>[];
  /**
   * Takes an utterance's Chart as the latest unless a change awaits
   * acknowledgement. A Screen Change in planning whose request the Chart changes is
   * planned again on it.
   */
  noteChart(chart: ChartRequest): void;
  /**
   * Settles the change awaiting acknowledgement. An unknown `changeId` or a
   * wrong outcome count is refused with an agent `error` event and leaves
   * the change pending.
   */
  acknowledge(input: AgentUiAppliedInput): void;
  /**
   * Resolves once no Screen Change is queued, planning or awaiting acknowledgement, at
   * once when the queue is already idle or closed.
   */
  whenIdle(): Promise<void>;
  /**
   * Marks the run as no longer waiting. Its queued Screen Changes are dropped
   * and its Screen Change in planning is aborted, each goal answering
   * `cancelled` and observing `engine.agent.screen_change.cancelled`, with
   * nothing sent on the wire. A change of that run already emitted still
   * awaits its acknowledgement, and its outcome becomes a Screen Note when
   * its job belongs to a model turn.
   */
  dropRun(runId: RunId): void;
  /**
   * Cancels unsent goals, aborts the Planner in flight and cancels timers.
   * An issued application write is retired as `unknown`. Other unsettled
   * goals answer `cancelled`. Nothing reaches the wire or transcript afterwards.
   */
  close(): void;
}

/** Creates the {@link ScreenChangeQueue} of one connection. */
export function createScreenChangeQueue({
  planner,
  authority,
  events,
  diagnostics,
  recordScreenNote,
  recordUiChange,
  logger,
  scheduleTimeout,
  acknowledgementTimeoutMs,
  planningTimeoutMs = SCREEN_CHANGE_PLANNING_TIMEOUT_MS,
}: ScreenChangeQueueOptions): ScreenChangeQueue {
  const queue: QueuedScreenChange[] = [];
  const idleWaiters: (() => void)[] = [];
  const stoppedRuns = new Set<RunId>();
  const acknowledgments = new Set<MessageId>();
  let state: ScreenChangeQueueState = { phase: 'idle' };
  let chart: ChartRequest | undefined;
  // False from an acknowledgement timeout until a Chart arrives: the browser may show that change.
  let chartConfirmed = true;
  let closed = false;
  let settling = 0;
  let pumping = false;

  return {
    request(job, options) {
      const answers = job.goals.map(() => deferredResult());
      const queued: QueuedScreenChange = {
        job,
        onEvent: options?.onEvent,
        onUncertain: options?.onUncertain,
        answers,
        started: false,
      };
      if (closed) {
        settleEach(queued, () => ({ outcome: 'cancelled' }));
        return answers.map((answer) => answer.promise);
      }
      diagnostics.run(
        job.runId,
        job.inputId,
        'engine.agent.screen_change.requested',
        {
          ...turnIdOf(job),
          goals: job.goals.length,
          reasonIds: job.goals.map((goal) => goal.reasonId).join(','),
          callIds: job.goals.map((goal) => goal.callId).join(','),
        },
        () => ({
          goals: job.goals.map(({ goal, referents }) =>
            referents === undefined
              ? { goal }
              : {
                  goal,
                  referents: structuredClone(referents),
                },
          ),
        }),
      );
      // The observer may close the queue.
      if (closed) answerClosed(queued, undefined);
      else {
        queue.push(queued);
        pump();
      }
      return answers.map((answer) => answer.promise);
    },
    noteChart(next) {
      if (closed || state.phase === 'awaiting_ack') return;
      chart = next;
      chartConfirmed = true;
      if (state.phase !== 'planning') return;
      const { planned } = state;
      const { job } = planned.queued;
      if (job.chartRequest !== undefined) return;
      const request = buildScreenChangeRequest(next, job.goals, {
        reply: job.reply === true,
      });
      if (isStructurallyEqual(request, planned.request)) return;
      // The Screen Change in planning was built on a Chart this one supersedes: plan it again.
      abortPlanning(planned);
      if (!isCurrent(planned)) return;
      queue.unshift(planned.queued);
      state = { phase: 'idle' };
      pump();
    },
    acknowledge(input) {
      if (closed) return;
      if (
        state.phase !== 'awaiting_ack' ||
        state.planned.changeId !== input.changeId ||
        acknowledgments.has(input.acknowledgmentId)
      ) {
        refuseUnknownChange(input.changeId);
        return;
      }
      const { planned, event, decision, cancelTimeout, permit } = state;
      const { job } = planned.queued;
      const { executionPlan } = event.response;
      if (
        input.actionOutcomes.length > executionPlan.length ||
        (input.status === 'applied' &&
          input.actionOutcomes.length !== executionPlan.length)
      ) {
        diagnostics.run(
          job.runId,
          job.inputId,
          'engine.agent.ui_applied.rejected',
          {
            changeId: input.changeId,
            ...turnIdOf(job),
            code: 'invalid_action_outcomes',
          },
        );
        events.emit(
          changeError(
            input.changeId,
            'invalid_action_outcomes',
            'Action evidence does not match the application status.',
          ),
        );
        return;
      }
      holdingQueuedWork(() => {
        const actionOutcomes = input.actionOutcomes.map((outcome) => ({
          ...outcome,
        }));
        const actionFlags = actionOutcomes.map(({ ok }) => ok);
        const failed = actionFlags.filter((ok) => !ok);
        let batch = input.status;
        if (permit && batch === 'applied' && failed.length > 0)
          batch = 'unknown';
        const knownUnknown = batch === 'unknown';
        if (knownUnknown) planned.queued.onUncertain?.('ui_apply_unknown');
        acknowledgments.add(input.acknowledgmentId);
        // The host's canceler can reenter close() or acknowledge().
        state = { phase: 'idle' };
        // The old timer is already fenced by the event it captured.
        cancelAckDeadline(cancelTimeout);
        if (closed) {
          chartConfirmed = false;
          retirePermit(permit, 'unknown');
          answerClosed(
            planned.queued,
            planned.changeId,
            permit ? 'unknown' : 'cancelled',
          );
          return;
        }
        chart = input.chart;
        chartConfirmed = true;
        let applicationEvidence: ScreenChangeResult['applicationEvidence'];
        if (permit) {
          try {
            const evidence = permit.finish(batch);
            if (batch === 'applied')
              applicationEvidence = applicationEvidenceSchema.parse(evidence);
          } catch {
            batch = 'unknown';
          }
        }
        if (closed) {
          chartConfirmed = false;
          answerClosed(planned.queued, planned.changeId, 'unknown');
          return;
        }
        if (!knownUnknown && batch === 'unknown')
          planned.queued.onUncertain?.('ui_apply_unknown');
        diagnostics.run(
          job.runId,
          job.inputId,
          'engine.agent.ui_change.applied',
          {
            changeId: planned.changeId,
            ...turnIdOf(job),
            actions: executionPlan.length,
            failed: failed.length,
            batch,
          },
          () => ({
            chart: structuredClone(input.chart),
            actionOutcomes: actionOutcomes.map((outcome) => ({ ...outcome })),
          }),
        );
        const application: BatchApplication = {
          ...APPLIED_CHANGE_OF[batch],
          wire: {
            status: batch,
            changeId: planned.changeId,
            acknowledgment: {
              id: input.acknowledgmentId,
              actions: [...actionFlags],
            },
          },
        };
        const observed = withOnScreen(
          decision,
          input.chart.layout,
          input.chart,
        );
        settleEach(
          planned.queued,
          (goal) =>
            settlementOf(observed, goal, {
              ...APPLIED_CHANGE_OF[batch],
              changeId: planned.changeId,
              applicationEvidence:
                goal.callId === permit?.callId
                  ? applicationEvidence
                  : undefined,
            }),
          { application },
        );
        if (!closed && batch !== 'applied' && job.turnId !== undefined)
          events.emit({
            ...changeError(
              planned.changeId,
              batch === 'failed' ? 'ui_apply_failed' : 'ui_apply_unknown',
              batch === 'failed'
                ? 'The Layout was refused before any Action ran.'
                : 'The UI change has an unknown outcome.',
            ),
            runId: job.runId,
          });
      });
    },
    whenIdle() {
      if (closed || (state.phase === 'idle' && queue.length === 0))
        return Promise.resolve();
      return new Promise((resolve) => {
        idleWaiters.push(resolve);
      });
    },
    dropRun(runId) {
      if (closed) return;
      stoppedRuns.add(runId);
      const dropped = queue.filter((queued) => queued.job.runId === runId);
      const kept = queue.filter((queued) => queued.job.runId !== runId);
      queue.splice(0, queue.length, ...kept);
      const planning =
        state.phase === 'planning' && state.planned.queued.job.runId === runId
          ? state.planned
          : undefined;
      holdingQueuedWork(() => {
        if (planning !== undefined) {
          state = { phase: 'idle' };
          abortPlanning(planning);
          cancel(planning.queued, planning.changeId);
        }
        for (const queued of dropped) cancel(queued, undefined);
      });
    },
    close() {
      closed = true;
      const unsent = queue.splice(0);
      const active = state;
      state = { phase: 'idle' };
      if (active.phase === 'planning') {
        abortPlanning(active.planned);
        unsent.push(active.planned.queued);
      }
      if (active.phase === 'awaiting_ack') {
        cancelAckDeadline(active.cancelTimeout);
        retirePermit(active.permit, 'unknown');
        answerClosed(
          active.planned.queued,
          active.planned.changeId,
          active.permit ? 'unknown' : 'cancelled',
        );
      }
      for (const queued of unsent) answerClosed(queued, undefined);
      resolveIdleWaiters();
    },
  };

  // `sentChangeId` is the change the browser received for these goals, when one went out.
  function answerClosed(
    queued: QueuedScreenChange,
    sentChangeId: ChangeId | undefined,
    outcome: 'unknown' | 'cancelled' = 'cancelled',
  ) {
    for (const [index, goal] of queued.job.goals.entries())
      queued.answers[index]?.resolve(
        resultOf(
          goal,
          { outcome, changeId: sentChangeId },
          queued.job.reply === true,
        ),
      );
  }

  function resolveIdleWaiters() {
    for (const resolve of idleWaiters.splice(0)) resolve();
  }

  // Callers leave their Screen Change first. A listener may already have started the next one.
  // Inside a pump its loop starts the next one: pumping again here would recurse once per queued job.
  function startNextScreenChange() {
    if (!pumping) pump();
  }

  function cancel(queued: QueuedScreenChange, changeId: ChangeId | undefined) {
    const { job } = queued;
    diagnostics.run(
      job.runId,
      job.inputId,
      'engine.agent.screen_change.cancelled',
      {
        ...turnIdOf(job),
        ...(changeId === undefined ? {} : { changeId }),
      },
    );
    // The run's calls are answered live, so a cancellation writes no note.
    settleEach(queued, () => ({ outcome: 'cancelled' }), { live: true });
  }

  /**
   * Settles every goal of a Screen Change once. A goal whose change went out
   * records a UI change note. When the run stopped waiting and the job
   * belongs to a model turn, the outcome also becomes a Screen Note, unless
   * `live` says the run's calls still receive it. The job's listener then
   * receives every result in a `settled` event.
   */
  function settleEach(
    queued: QueuedScreenChange,
    settlementOf: (goal: ScreenChangeBatchGoal) => GoalSettlement,
    {
      live = false,
      application,
    }: {
      readonly live?: boolean;
      readonly application?: BatchApplication;
    } = {},
  ) {
    holdingQueuedWork(() =>
      settleGoals(queued, settlementOf, live, application),
    );
  }

  // Observers and listeners inside the step may request a job. It starts after the step, so each settled event precedes the next started event.
  function holdingQueuedWork(step: () => void) {
    settling += 1;
    try {
      step();
    } finally {
      settling -= 1;
    }
    if (settling === 0) startNextScreenChange();
  }

  function settleGoals(
    queued: QueuedScreenChange,
    settlementOf: (goal: ScreenChangeBatchGoal) => GoalSettlement,
    live: boolean,
    application: BatchApplication | undefined,
  ) {
    const { job } = queued;
    const results: ScreenChangeResult[] = [];
    const goals: AgentGoalResult[] = [];
    for (const [index, goal] of job.goals.entries()) {
      const { verdict, ...settlement } = settlementOf(goal);
      const result = resultOf(goal, settlement, job.reply === true);
      if (
        verdict &&
        result.status !== 'cancelled' &&
        result.status !== 'queued'
      ) {
        goals.push({
          verdict,
          status: result.status,
          ...(result.code === undefined ? {} : { code: result.code }),
        });
      }
      results.push(result);
      queued.answers[index]?.resolve(result);
      if (closed) continue;
      diagnostics.run(
        job.runId,
        job.inputId,
        'engine.agent.screen_change.settled',
        {
          ...turnIdOf(job),
          callId: goal.callId,
          reasonId: goal.reasonId,
          status: result.status,
          ...(result.changeId === undefined
            ? {}
            : { changeId: result.changeId }),
        },
      );
      // The observer may close the queue.
      if (!closed && result.changeId !== undefined)
        recordUiChange(job.runId, job.turnId, describeUiChange(result.summary));
      if (
        !closed &&
        !live &&
        job.turnId !== undefined &&
        stoppedRuns.has(job.runId)
      )
        recordScreenNote(
          job.runId,
          job.turnId,
          describeLateScreenChange(result.summary),
        );
    }
    // An observer may have closed the queue.
    if (closed || queued.onEvent === undefined) return;
    try {
      queued.onEvent({
        type: 'settled',
        results,
        ...(goals.length ? { goals } : {}),
        ...(application === undefined ? {} : { application }),
      });
    } catch (error) {
      // Only the error's name: its message may carry model text.
      logger.warn('Screen Change settled listener failed', {
        runId: job.runId,
        ...turnIdOf(job),
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  function refuseUnknownChange(changeId: ChangeId) {
    diagnostics.session('engine.agent.ui_applied.rejected', {
      changeId,
      code: 'unknown_change',
    });
    events.emit(changeError(changeId, 'unknown_change', 'Unknown UI change.'));
  }

  function abortPlanning(planned: PlannedScreenChange) {
    cancelPlanningDeadline(planned);
    planned.controller.abort();
  }

  function cancelPlanningDeadline(planned: PlannedScreenChange) {
    const deadline = planned.deadline;
    planned.deadline = undefined;
    cancelPlanningTimer(deadline?.cancel);
  }

  function cancelPlanningTimer(cancel: (() => void) | undefined) {
    try {
      cancel?.();
    } catch {
      // The attempt no longer owns this deadline, even if the host failed to clear it.
    }
  }

  function isCurrent(planned: PlannedScreenChange) {
    return !closed && state.phase === 'planning' && state.planned === planned;
  }

  function registerPlanningDeadline(planned: PlannedScreenChange) {
    const deadline: PlanningDeadline = {};
    planned.deadline = deadline;
    try {
      deadline.cancel = scheduleTimeout(() => {
        if (!isCurrent(planned) || planned.deadline !== deadline) return;
        planned.deadline = undefined;
        planned.controller.abort();
        if (isCurrent(planned)) failScreenChange(planned, 'planning_timeout');
      }, planningTimeoutMs);
    } catch {
      if (isCurrent(planned)) {
        abortPlanning(planned);
        if (isCurrent(planned)) failScreenChange(planned, 'internal_error');
      }
      return;
    }
    // Registration may have expired, closed, or replaced the attempt before it returned the canceler.
    if (planned.deadline !== deadline) cancelPlanningTimer(deadline.cancel);
  }

  function authorize(
    planned: PlannedScreenChange,
    response: MaelstromResponse,
    decision: PlanDecision,
    willEmit: boolean,
  ): { permit?: ScreenChangePermit } | undefined {
    if (!authority) return {};
    const { job } = planned.queued;
    const goals = job.goals.map((goal) => {
      const plannerVerdict = decision.verdicts.get(goal.reasonId);
      return {
        ...goal,
        verdict:
          plannerVerdict?.status ??
          (decision.clarification ? 'needs_clarification' : 'planned'),
        ...(plannerVerdict === undefined ? {} : { plannerVerdict }),
      } as const;
    });
    let permit: ScreenChangePermit | undefined;
    try {
      permit = authority.prepare(
        structuredClone({
          runId: job.runId,
          inputId: job.inputId,
          ...turnIdOf(job),
          changeId: planned.changeId,
          request: planned.request,
          response,
          goals,
          willEmit,
        }),
      );
      if (
        permit !== undefined &&
        (!willEmit ||
          typeof permit.finish !== 'function' ||
          goals.length !== 1 ||
          goals[0].callId !== permit.callId ||
          goals[0].verdict !== 'planned')
      )
        throw new Error('Invalid Screen Change permit.');
    } catch {
      retirePermit(permit, 'unsent');
      if (isCurrent(planned)) refuseAuthorization(planned, decision);
      return;
    }
    if (!isCurrent(planned)) {
      retirePermit(permit, 'unsent');
      return;
    }
    return { permit };
  }

  function retirePermit(
    permit: ScreenChangePermit | undefined,
    status: 'unsent' | 'unknown',
  ) {
    try {
      permit?.finish(status);
    } catch {
      logger.warn('Screen Change permit could not be retired.');
    }
  }

  function cancelAckDeadline(cancelTimeout: () => void) {
    try {
      cancelTimeout();
    } catch {
      logger.warn(
        'Screen Change acknowledgment deadline could not be cancelled.',
      );
    }
  }

  function refuseAuthorization(
    planned: PlannedScreenChange,
    decision: PlanDecision,
  ) {
    holdingQueuedWork(() => {
      state = { phase: 'idle' };
      settleEach(planned.queued, (goal) =>
        settlementOf(decision, goal, {
          outcome: 'refused',
          code: 'ui_apply_failed',
        }),
      );
    });
  }

  function emitChange(
    planned: PlannedScreenChange,
    plan: MaelstromResponse,
    decision: PlanDecision,
  ) {
    const { changeId } = planned;
    const { job } = planned.queued;
    let response: MaelstromResponse;
    try {
      response = structuredClone(
        job.reply === true && decision.userMessage !== undefined
          ? plan
          : withoutReply(plan),
      );
    } catch {
      if (isCurrent(planned)) refuseAuthorization(planned, decision);
      return;
    }
    if (!isCurrent(planned)) return;
    const authorization = authorize(planned, response, decision, true);
    if (!authorization) return;
    const { permit } = authorization;
    const event: AgentUiChangeEvent = {
      type: 'ui_change',
      version: AGENT_WIRE_VERSION,
      runId: job.runId,
      changeId,
      response,
    };
    observeUiChangeEmitted(
      event,
      job.inputId,
      diagnostics,
      {
        changeId,
        ...turnIdOf(job),
        actions: response.executionPlan.length,
      },
      () => ({
        goals: job.goals.map((goal) => goal.goal),
        response: structuredClone(event.response),
      }),
    );
    // The observer may close the queue, drop the run or note a newer Chart: the change is unsent until here.
    if (!isCurrent(planned)) {
      retirePermit(permit, 'unsent');
      return;
    }
    let cancelTimeout: () => void;
    try {
      cancelTimeout = scheduleTimeout(() => {
        if (state.phase === 'awaiting_ack' && state.event === event)
          expireChange(planned, decision, permit);
      }, acknowledgementTimeoutMs);
    } catch {
      retirePermit(permit, 'unsent');
      if (isCurrent(planned)) failScreenChange(planned, 'internal_error');
      return;
    }
    if (!isCurrent(planned)) {
      cancelAckDeadline(cancelTimeout);
      retirePermit(permit, 'unsent');
      return;
    }
    // Enter awaiting acknowledgement before emitting: a listener may acknowledge synchronously.
    state = {
      phase: 'awaiting_ack',
      planned,
      event,
      decision,
      cancelTimeout,
      permit,
    };
    events.emitDetached(event);
  }

  function expireChange(
    planned: PlannedScreenChange,
    decision: PlanDecision,
    permit: ScreenChangePermit | undefined,
  ) {
    holdingQueuedWork(() => expireHeldChange(planned, decision, permit));
  }

  function expireHeldChange(
    planned: PlannedScreenChange,
    decision: PlanDecision,
    permit: ScreenChangePermit | undefined,
  ) {
    const { changeId } = planned;
    const { job } = planned.queued;
    // Leave awaiting acknowledgement first so a late ui_applied is refused as unknown.
    state = { phase: 'idle' };
    // Before the error event: a listener may note a fresh Chart, which confirms the screen again.
    chartConfirmed = false;
    planned.queued.onUncertain?.('ui_ack_timeout');
    retirePermit(permit, 'unknown');
    events.emit({
      ...changeError(changeId, 'ui_ack_timeout', ACKNOWLEDGEMENT_TIMEOUT_TEXT),
      runId: job.runId,
    });
    // A listener may close the queue inside the error event.
    if (closed) {
      answerClosed(planned.queued, changeId, permit ? 'unknown' : 'cancelled');
      return;
    }
    diagnostics.run(
      job.runId,
      job.inputId,
      'engine.agent.ui_change.timed_out',
      {
        changeId,
        ...turnIdOf(job),
      },
    );
    // The screen never confirmed the layout sent, so nothing is known to be on it.
    const { onScreen: _unconfirmed, ...unconfirmed } = decision;
    const application: BatchApplication = {
      outcome: 'unknown',
      code: 'ui_ack_timeout',
      wire: { status: 'unknown', changeId },
    };
    settleEach(
      planned.queued,
      (goal) =>
        settlementOf(unconfirmed, goal, {
          outcome: application.outcome,
          code: application.code,
          changeId,
        }),
      { application },
    );
  }

  function failScreenChange(
    planned: PlannedScreenChange,
    code: string,
    logContext?: ScreenChangeFailureLogContext,
  ) {
    holdingQueuedWork(() => failHeldScreenChange(planned, code, logContext));
  }

  function failHeldScreenChange(
    planned: PlannedScreenChange,
    code: string,
    logContext: ScreenChangeFailureLogContext | undefined,
  ) {
    const { changeId } = planned;
    const { job } = planned.queued;
    state = { phase: 'idle' };
    // Never the Planner error message: it may carry model text.
    logger.warn('Screen Change failed', {
      changeId,
      messageId: planned.messageId,
      runId: job.runId,
      ...turnIdOf(job),
      goals: job.goals.length,
      code,
      ...logContext,
    });
    events.emit({
      ...(job.chartRequest === undefined
        ? changeError(changeId, code, PLANNER_FAILURE_TEXT)
        : {
            type: 'error' as const,
            version: AGENT_WIRE_VERSION,
            inputId: job.inputId,
            code,
            error: PLANNER_FAILURE_TEXT,
          }),
      runId: job.runId,
    });
    // A listener may close the queue inside the error event.
    if (closed) {
      answerClosed(planned.queued, undefined);
      return;
    }
    diagnostics.run(
      job.runId,
      job.inputId,
      'engine.agent.screen_change.failed',
      {
        changeId,
        ...turnIdOf(job),
        code,
      },
    );
    settleEach(planned.queued, () => ({ outcome: 'failed', code }));
  }

  function settle(planned: PlannedScreenChange, settled: PlanSettlement) {
    if (!isCurrent(planned)) return;
    cancelPlanningDeadline(planned);
    if (!isCurrent(planned)) return;
    if (settled.type === 'threw') {
      failScreenChange(planned, 'internal_error', {
        errorName: settled.errorName,
      });
      return;
    }
    const { result } = settled;
    if (isErr(result)) {
      failScreenChange(planned, result.error._tag);
      return;
    }
    const outcome = result.value;
    switch (outcome.type) {
      case 'needs_clarification': {
        if (planned.queued.job.chartRequest !== undefined) {
          failScreenChange(planned, 'ValidationError');
          return;
        }
        const decision = decisionOf(outcome.verdicts, {
          question: outcome.question,
          ...(outcome.options === undefined
            ? {}
            : { options: outcome.options }),
        });
        ship(planned, decision, {
          type: 'maelstrom_response',
          requestId: planned.messageId,
          rationale: '',
          layout: outcome.layout ?? planned.request.layout,
          executionPlan: outcome.executionPlan ?? [],
        });
        return;
      }
      case 'response':
        ship(
          planned,
          decisionOf(outcome.verdicts, undefined),
          outcome.response,
        );
        return;
      default:
        assertNever(outcome, 'PlanOutcome');
    }
  }

  function ship(
    planned: PlannedScreenChange,
    decision: PlanDecision,
    response: MaelstromResponse,
  ) {
    const reply = response.userMessage;
    const replied =
      reply === undefined || reply.trim() === ''
        ? decision
        : { ...decision, userMessage: reply };
    if (
      planned.queued.job.chartRequest === undefined &&
      isNoScreenChange(response, planned.request)
    ) {
      if (!authorize(planned, withoutReply(response), replied, false)) return;
      settleUnsent(planned, replied);
    } else
      emitChange(
        planned,
        response,
        withOnScreen(replied, response.layout, planned.request),
      );
  }

  function settleUnsent(planned: PlannedScreenChange, decision: PlanDecision) {
    holdingQueuedWork(() => {
      state = { phase: 'idle' };
      // After an acknowledgement timeout the request's Chart may no longer be what the browser shows.
      const confirmed = chartConfirmed;
      const shown = confirmed
        ? withOnScreen(decision, planned.request.layout, planned.request)
        : decision;
      settleEach(planned.queued, (goal) =>
        settlementOf(shown, goal, {
          outcome: confirmed ? 'already_on_screen' : 'unknown',
        }),
      );
    });
  }

  async function plan(planned: PlannedScreenChange) {
    const { job } = planned.queued;
    let settled: PlanSettlement;
    try {
      const result = await planner({
        // Keep authorization and admitted diagnostic evidence independent of Planner edits.
        request:
          authority || job.chartRequest !== undefined
            ? structuredClone(planned.request)
            : planned.request,
        messageId: planned.messageId,
        owner: { runId: job.runId, inputId: job.inputId, ...turnIdOf(job) },
        signal: planned.controller.signal,
      });
      settled = { type: 'returned', result };
    } catch (error) {
      // Only the error's name: its message may carry model text.
      settled = {
        type: 'threw',
        errorName: error instanceof Error ? error.name : typeof error,
      };
    }
    settle(planned, settled);
  }

  function pump() {
    const outermost = !pumping;
    pumping = true;
    try {
      drainQueue();
    } finally {
      if (outermost) pumping = false;
    }
    if (outermost && settling === 0 && state.phase === 'idle')
      resolveIdleWaiters();
  }

  function drainQueue() {
    while (!closed && settling === 0 && state.phase === 'idle') {
      const queued = queue.shift();
      if (queued === undefined) return;
      if (chart === undefined) {
        logger.warn('Dropped a Screen Change with no known Chart', {
          runId: queued.job.runId,
          ...turnIdOf(queued.job),
        });
        settleEach(queued, () => ({
          outcome: 'failed',
          code: 'missing_chart',
        }));
        continue;
      }
      const planned: PlannedScreenChange = {
        queued,
        changeId: ChangeId(crypto.randomUUID()),
        messageId:
          queued.job.chartRequest === undefined
            ? MessageId(crypto.randomUUID())
            : queued.job.inputId,
        request:
          queued.job.chartRequest ??
          buildScreenChangeRequest(chart, queued.job.goals, {
            reply: queued.job.reply === true,
          }),
        controller: new AbortController(),
      };
      state = { phase: 'planning', planned };
      if (!queued.started) {
        queued.started = true;
        try {
          queued.onEvent?.({ type: 'started' });
        } catch (error) {
          // A newer Chart noted by the listener may have replanned this job under a fresh attempt.
          if (state.phase === 'planning' && state.planned.queued === queued) {
            const active = state.planned;
            abortPlanning(active);
            // Only the error's name: its message may carry model text.
            if (isCurrent(active))
              failScreenChange(active, 'internal_error', {
                errorName: error instanceof Error ? error.name : typeof error,
              });
          }
          continue;
        }
        // The listener may close the queue, drop the run or note a newer Chart.
        if (!isCurrent(planned)) continue;
      }
      registerPlanningDeadline(planned);
      if (isCurrent(planned)) void plan(planned);
    }
  }
}

const PLANNER_FAILURE_TEXT = 'The screen could not be updated.';
const ACKNOWLEDGEMENT_TIMEOUT_TEXT = 'The UI acknowledgement did not arrive.';

interface DeferredResult {
  readonly promise: Promise<ScreenChangeResult>;
  readonly resolve: (result: ScreenChangeResult) => void;
}

function deferredResult(): DeferredResult {
  let resolve!: (result: ScreenChangeResult) => void;
  let settled = false;
  const promise = new Promise<ScreenChangeResult>((done) => {
    resolve = done;
  });
  return {
    promise,
    resolve: (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    },
  };
}

/** How one goal settles, before its summary is written. */
interface GoalSettlement {
  readonly outcome: ScreenChangeOutcome;
  readonly changeId?: ChangeId;
  readonly question?: string;
  readonly options?: readonly string[];
  readonly onScreen?: readonly string[];
  readonly userMessage?: string;
  readonly code?: string;
  readonly screenUnconfirmed?: true;
  readonly applicationEvidence?: ScreenChangeResult['applicationEvidence'];
  readonly verdict?: PlannerReasonVerdict;
}

function resultOf(
  goal: ScreenChangeBatchGoal,
  { outcome, userMessage, code, screenUnconfirmed, ...fields }: GoalSettlement,
  reply: boolean,
): ScreenChangeResult {
  return {
    status: STATUS_OF[outcome],
    summary: describeScreenChangeResult(goal.goal, outcome),
    ...definedFields(
      reply ? { ...fields, userMessage, code, screenUnconfirmed } : fields,
    ),
  };
}

function turnIdOf(job: ScreenChangeJob): { readonly turnId?: string } {
  return job.turnId === undefined ? {} : { turnId: job.turnId };
}

function withoutReply(plan: MaelstromResponse): MaelstromResponse {
  const { userMessage: _reply, ...response } = plan;
  return response;
}

const STATUS_OF: Record<ScreenChangeOutcome, ScreenChangeResult['status']> = {
  applied: 'applied',
  already_on_screen: 'applied',
  failed: 'failed',
  refused: 'failed',
  unknown: 'unknown',
  partially_applied: 'unknown',
  needs_clarification: 'needs_clarification',
  cancelled: 'cancelled',
};

function definedFields<T extends object>(fields: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

interface QueuedScreenChange {
  readonly job: ScreenChangeJob;
  readonly onEvent: ((event: ScreenChangeJobEvent) => void) | undefined;
  readonly onUncertain: ScreenChangeRequestOptions['onUncertain'];
  readonly answers: readonly DeferredResult[];
  started: boolean;
}

interface PlannedScreenChange {
  readonly queued: QueuedScreenChange;
  readonly changeId: ChangeId;
  readonly messageId: MessageId;
  readonly request: ChartRequest;
  readonly controller: AbortController;
  deadline?: PlanningDeadline;
}

interface PlanningDeadline {
  cancel?: () => void;
}

/** Extra warning context for a failed Screen Change, beyond its ids and code. */
interface ScreenChangeFailureLogContext {
  /** Name or type of the error a thrown Planner call raised. */
  readonly errorName: string;
}

type PlanSettlement =
  | {
      readonly type: 'returned';
      readonly result: Result<PlanOutcome, EngineError>;
    }
  | { readonly type: 'threw'; readonly errorName: string };

type ScreenChangeQueueState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'planning'; readonly planned: PlannedScreenChange }
  | {
      readonly phase: 'awaiting_ack';
      readonly planned: PlannedScreenChange;
      readonly event: AgentUiChangeEvent;
      readonly decision: PlanDecision;
      readonly cancelTimeout: () => void;
      readonly permit?: ScreenChangePermit;
    };

/** What a Planner outcome decided for each goal, before the screen answers. */
interface PlanDecision {
  /** The top-level question, present when the outcome was a clarification. */
  readonly clarification?: {
    readonly question: string;
    readonly options?: readonly string[];
  };
  /** Verdicts by reason id. */
  readonly verdicts: ReadonlyMap<string, PlannerReasonVerdict>;
  /** Vessel ids on screen, present only on a clarification without verdicts. */
  readonly onScreen?: readonly string[];
  /** The Planner's reply, present when a response carried one that is not blank. */
  readonly userMessage?: string;
}

/** How the change went for the goals it carried. */
interface ChangeSettlement {
  readonly outcome: Extract<
    ScreenChangeOutcome,
    | 'applied'
    | 'already_on_screen'
    | 'refused'
    | 'partially_applied'
    | 'unknown'
  >;
  readonly changeId?: ChangeId;
  readonly code?: string;
  readonly applicationEvidence?: ScreenChangeResult['applicationEvidence'];
}

type BatchStatus = AgentUiAppliedInput['status'];

type BatchApplication = Pick<ChangeSettlement, 'outcome' | 'code'> & {
  readonly wire: AgentUiApplication;
};

const APPLIED_CHANGE_OF: Record<BatchStatus, Omit<BatchApplication, 'wire'>> = {
  applied: { outcome: 'applied' },
  failed: { outcome: 'refused', code: 'ui_apply_failed' },
  unknown: { outcome: 'partially_applied', code: 'ui_apply_unknown' },
};

function decisionOf(
  verdicts: readonly PlannerReasonVerdict[] | undefined,
  clarification: PlanDecision['clarification'],
): PlanDecision {
  return {
    verdicts: new Map((verdicts ?? []).map((verdict) => [verdict.id, verdict])),
    ...(clarification === undefined ? {} : { clarification }),
  };
}

function withOnScreen(
  decision: PlanDecision,
  layout: MaelstromResponse['layout'],
  request: ChartRequest,
): PlanDecision {
  if (decision.clarification === undefined || decision.verdicts.size > 0)
    return decision;
  return { ...decision, onScreen: vesselIdsOnScreen(layout, request) };
}

function settlementOf(
  decision: PlanDecision,
  goal: ScreenChangeBatchGoal,
  change: ChangeSettlement,
): GoalSettlement {
  return {
    ...goalSettlementOf(decision, goal, change),
    userMessage: decision.userMessage,
    verdict: decision.verdicts.get(goal.reasonId),
  };
}

// A goal's verdict wins. A goal without one shares the outcome's own: the
// change for a plan, the question for a clarification.
function goalSettlementOf(
  decision: PlanDecision,
  goal: ScreenChangeBatchGoal,
  change: ChangeSettlement,
): GoalSettlement {
  const verdict = decision.verdicts.get(goal.reasonId);
  const { changeId } = change;
  const screenUnconfirmed =
    change.outcome === 'unknown' && change.code === undefined
      ? true
      : undefined;
  if (verdict === undefined) {
    if (decision.clarification === undefined) return change;
    return {
      outcome: 'needs_clarification',
      changeId,
      code: change.code,
      screenUnconfirmed,
      question: capScreenNote(decision.clarification.question),
      options: decision.clarification.options,
      onScreen: decision.onScreen,
    };
  }
  switch (verdict.status) {
    case 'failed':
      return { outcome: 'failed', changeId };
    case 'needs_clarification':
      return {
        outcome: 'needs_clarification',
        changeId,
        code: change.code,
        screenUnconfirmed,
        question: capScreenNote(verdict.question),
        options: verdict.options,
      };
    case 'planned':
      return change;
    default:
      return assertNever(verdict, 'PlannerReasonVerdict status');
  }
}

function isNoScreenChange(
  response: MaelstromResponse,
  request: ChartRequest,
): boolean {
  return (
    response.executionPlan.length === 0 &&
    isStructurallyEqual(response.layout, request.layout)
  );
}

function isStructurallyEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (
    typeof left !== 'object' ||
    typeof right !== 'object' ||
    left === null ||
    right === null ||
    Array.isArray(left) !== Array.isArray(right)
  )
    return false;
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = definedKeys(leftRecord);
  const rightKeys = definedKeys(rightRecord);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) =>
      isStructurallyEqual(leftRecord[key], rightRecord[key]),
    )
  );
}

function definedKeys(record: Record<string, unknown>): string[] {
  return Object.keys(record).filter((key) => record[key] !== undefined);
}
