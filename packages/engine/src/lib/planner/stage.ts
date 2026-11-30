import type {
  ChartRequest,
  JsonValue,
  MessageId,
  Result,
  SessionId,
  Vessel,
} from '@maelstrom-co/protocol';

import type { ActionParameterEnumSnapshot } from '../action-parameter-enum.js';
import type { EngineError, ValidationError } from '../errors.js';
import { validationError } from '../errors.js';
import type { LLMContextMessage } from '../history/history-manager.js';
import type { Logger } from '../logger.js';
import type {
  EngineDiagnostics,
  PlannerCandidate,
  PlannerOutput,
  ReplylessCandidate,
  ValidatedCandidate,
  ValidatedReplylessCandidate,
} from './candidate.js';
import type { Instrument } from './instrument.js';

/**
 * What the Engine hands the first stage of a {@link Planner} for one
 * `chart_request`. Stages may pass a modified copy downstream (for example a
 * narrowed `request`), but the Engine always validates the final candidate
 * against the request it received, which stays available as
 * {@link StageContext.origin}.
 */
export interface PlanningInput {
  /** Envelope id of the `chart_request`, for correlating stage logs with Engine logs. */
  readonly messageId: MessageId;
  /** Session the request belongs to; the key for any per-session state a stage keeps. */
  readonly sessionId: SessionId;
  /** Chart state, Vessel catalog and update reasons as the client sent them. */
  readonly request: ChartRequest;
  /** Prior conversation as projected by the Engine's history config. Empty without history. */
  readonly history: readonly LLMContextMessage[];
}

/**
 * A stage abstaining from the request. Deferral is a value in the error
 * channel, never a thrown exception, and is distinct from every
 * {@link EngineError} so that {@link withFallback} can recover from it alone.
 *
 * The optional `source`, `code` and `detail` fields make a hand-off
 * machine-readable. A planner narrows `code` with its own union, for example
 * `Deferred<'target_not_visible' | 'parameter_missing'>`.
 *
 * @typeParam Code - The deferral codes the abstaining planner can report.
 */
export interface Deferred<Code extends string = string> {
  /** Discriminator shared with the `EngineError` variants. */
  readonly _tag: 'Deferred';
  /** Why the stage abstained, for logs. Always present, even for structured deferrals. */
  readonly reason: string;
  /**
   * Which stage or planner abstained. When absent, {@link withFallback} and
   * {@link pipeline} fill it from the {@link named} label of the stage that
   * deferred.
   */
  readonly source?: string;
  /** Stable machine-readable reason, from the abstaining planner's own code union. */
  readonly code?: Code;
  /** Small JSON detail about the hand-off, for logs and evaluation. Not sent to telemetry events. */
  readonly detail?: Readonly<Record<string, JsonValue>>;
}

/**
 * Fields for a structured {@link Deferred}, passed to {@link deferred}.
 *
 * @typeParam Code - The deferral codes the abstaining planner can report.
 */
export interface DeferralInit<Code extends string = string> {
  /** Which stage or planner abstained. Omit it to let the running combinator fill the stage's {@link named} label. */
  readonly source?: string;
  /** Stable machine-readable reason. */
  readonly code: Code;
  /** Small JSON detail about the hand-off. */
  readonly detail?: Readonly<Record<string, JsonValue>>;
  /** Text for logs. Defaults to `source/code`, or `code` when there is no source. */
  readonly reason?: string;
}

/** Failure channel of a {@link Stage}: abstain, or fail with an Engine error. */
export type StageError = Deferred | EngineError;

/**
 * Heals and validates a candidate against the original request, the same way
 * the Engine validates the candidate it ships. Results are cached per
 * candidate object for the request, so validating inside a stage costs
 * nothing extra when the same candidate reaches the Engine. A failure that
 * healing cannot absorb (for example a missing `userMessage` on a request
 * without `skipReply: true`) is an `Err`; nothing throws.
 *
 * Because results are cached by object identity, a candidate must not change
 * once it is validated: a stage that produces a different plan returns a new
 * object. {@link PlannerCandidate} is deeply readonly to enforce this.
 *
 * A {@link PlannerCandidate} validates to a {@link ValidatedCandidate}; a
 * {@link ReplylessCandidate} to a {@link ValidatedReplylessCandidate}, whose
 * `userMessage` may be absent. A needs-clarification result is not a
 * candidate and is not accepted here.
 */
export type ValidateCandidate = ValidateCandidateSignatures['validate'];

/** Request-scoped services the Engine gives every stage of a {@link Planner}. */
export interface StageContext {
  /**
   * Cancels in-flight work for the request. Every stage must honour it so
   * that cancelled requests, and later concurrent combinators, stop spending
   * on work nobody will use.
   */
  readonly signal?: AbortSignal;
  /** The Engine's logger. Log through it so stage logs share the Engine's sink and redaction. */
  readonly logger: Logger;
  /**
   * The Engine's telemetry seam. {@link pipeline} wraps every stage with it;
   * a stage reports what happens inside it (for example a model call) with
   * `instrument.event`. The Engine always sets it, to a no-op when none is
   * configured; combinators that derive a context must forward it unchanged.
   */
  readonly instrument: Instrument;
  /** The untouched input the Engine passed to the first stage. */
  readonly origin: PlanningInput;
  /** Heals and validates a candidate against the request in {@link StageContext.origin}. */
  readonly validate: ValidateCandidate;
  /**
   * The Action parameter enum values {@link StageContext.validate} checks
   * actions against, captured once from the Vessel catalog in
   * {@link StageContext.origin}. A stage that renders enum values for that
   * same catalog (for example into a prompt) should read them from here, so
   * it shows exactly the literals validation accepts even for values whose
   * serialization is not stable across calls. The Engine always sets it;
   * combinators that derive a context must forward it unchanged.
   */
  readonly enumSnapshot?: ActionParameterEnumSnapshot;
}

/**
 * One step of a plan. A stage takes its input and the request context and
 * resolves to its output, a {@link Deferred}, or an {@link EngineError}. It
 * must not reject: failures belong in the `Result`.
 *
 * @typeParam In - What the previous stage produced (or {@link PlanningInput} for the first stage).
 * @typeParam Out - What the next stage consumes (or {@link PlannerCandidate} for the last stage).
 */
export type Stage<In, Out> = (
  input: In,
  ctx: StageContext,
) => Promise<Result<Out, StageError>>;

/**
 * A complete plan for one `chart_request`: a stage from the Engine's input
 * to a candidate it can validate. Only these two ends are fixed; the types
 * between stages belong to whoever composes them with {@link pipeline}.
 *
 * One planner serves every session and concurrent request of an Engine, so
 * any state it keeps across calls must be keyed by the request (or session)
 * and safe under concurrent calls. State from one request must never affect
 * another; a per-request cache belongs in a `WeakMap` keyed by
 * `input.request`, for example.
 */
export type Planner = Stage<PlanningInput, PlannerCandidate>;

/**
 * A {@link Planner} that may also answer with a {@link ReplylessCandidate} or
 * a needs-clarification result: any {@link PlannerOutput}. Every `Planner` is
 * a `ClarifyingPlanner`. Validation accepts a missing `userMessage` and a
 * clarification only for a request that set `skipReply: true`.
 * `Engine.handle` then ships the replyless candidate without `userMessage`
 * and still refuses the clarification with `Err(ValidationError)` on field
 * `skipReply`.
 */
export type ClarifyingPlanner = Stage<PlanningInput, PlannerOutput>;

/**
 * Why the previous attempt of a {@link withRetry}-wrapped stage was rejected.
 * Present only on retries.
 *
 * @typeParam Candidate - What the wrapped stage produces as a candidate:
 *   {@link PlannerCandidate} by default, or {@link ReplylessCandidate} for a
 *   stage that may omit `userMessage` or ask for clarification.
 */
export interface RetryFeedback<
  Candidate extends ReplylessCandidate = PlannerCandidate,
> {
  /** Retry number: 1 for the first retry. */
  readonly attempt: number;
  /** The candidate the previous attempt produced. Build a new candidate rather than editing it. */
  readonly previous: Candidate;
  /** Heal diagnostics for {@link previous}, which recommended the retry. */
  readonly diagnostics: EngineDiagnostics;
}

/**
 * A stage input that {@link withRetry} may annotate with feedback about the
 * previous attempt. `retry` is absent on the first attempt.
 *
 * @typeParam In - The input the stage receives on its first attempt.
 * @typeParam Candidate - The candidate type {@link RetryFeedback.previous}
 *   carries: {@link PlannerCandidate} by default.
 */
export type Retryable<
  In,
  Candidate extends ReplylessCandidate = PlannerCandidate,
> = In & {
  /** Feedback about the previous attempt; absent on the first attempt. */
  readonly retry?: RetryFeedback<Candidate>;
};

/**
 * The context's enum snapshot when `vessels` is the catalog it was captured
 * from; `undefined` for any other catalog, including an equal copy, or a
 * context without a snapshot.
 */
export function enumSnapshotFor(
  ctx: StageContext,
  vessels: readonly Vessel[],
): ActionParameterEnumSnapshot | undefined {
  return ctx.origin.request.vessels === vessels ? ctx.enumSnapshot : undefined;
}

/**
 * Creates a {@link Deferred} that carries only text.
 *
 * @param reason - Why the stage abstained, for logs.
 */
export function deferred(reason: string): Deferred;
/**
 * Creates a structured {@link Deferred}. Its `reason` defaults to
 * `source/code`, or to `code` when no source is given.
 *
 * @typeParam Code - The deferral codes the abstaining planner can report.
 * @param init - Who abstained, the code, optional detail and an optional reason override.
 *
 * @example
 * ```ts
 * return err(deferred({ source: 'light', code: 'target_not_visible' }));
 * // reason: 'light/target_not_visible'
 * ```
 */
export function deferred<Code extends string>(
  init: DeferralInit<Code>,
): Deferred<Code>;
export function deferred<Code extends string>(
  reasonOrInit: string | DeferralInit<Code>,
): Deferred<Code> {
  if (typeof reasonOrInit === 'string') {
    return { _tag: 'Deferred', reason: reasonOrInit };
  }
  const { source, code, detail, reason } = reasonOrInit;
  return {
    _tag: 'Deferred',
    reason: reason ?? (source === undefined ? code : `${source}/${code}`),
    ...(source === undefined ? {} : { source }),
    code,
    ...(detail === undefined ? {} : { detail }),
  };
}

/** Narrows a stage failure to a {@link Deferred}. */
export function isDeferred(error: StageError): error is Deferred {
  return error._tag === 'Deferred';
}

/**
 * Returns the deferral with `source` set to `stageLabel` when it has no
 * source of its own. The same object comes back when nothing changes.
 */
export function attributeDeferral(
  error: Deferred,
  stageLabel: string | undefined,
): Deferred {
  if (error.source !== undefined || stageLabel === undefined) return error;
  return { ...error, source: stageLabel };
}

/**
 * The error the Engine reports when a planner defers and nothing handled the
 * deferral: a `ValidationError` on field `'planner'`. The Engine cannot ship
 * a response without a `userMessage`, so an unhandled deferral fails the
 * request.
 */
export function unhandledDeferralError(error: Deferred): ValidationError {
  return validationError(`planner deferred: ${error.reason}`, 'planner');
}

// Declared as methods so parameters stay bivariant: a validator that accepts
// only strict candidates stays assignable to ValidateCandidate.
interface ValidateCandidateSignatures {
  validate(
    candidate: PlannerCandidate,
  ): Result<ValidatedCandidate, EngineError>;
  validate(
    candidate: ReplylessCandidate,
  ): Result<ValidatedReplylessCandidate, EngineError>;
}
