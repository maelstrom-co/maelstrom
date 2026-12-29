import type {
  ChangeId,
  ChartRequest,
  MaelstromResponse,
  MessageId,
  PlannerReasonVerdict,
  RunId,
  SessionId,
} from '@maelstrom-co/protocol';

import type { AgentRunContext } from './agent-config.js';
import type { ScreenChangeBatchGoal } from './screen-change-batch.js';
import type { ScreenChangeResult } from './screen-change-result.js';

/** Authenticated server context passed once when a connection opens. */
export interface ScreenChangeAuthorityContext extends AgentRunContext {
  /** The session authorized by the host. */
  readonly sessionId: SessionId;
  /** Aborts when the Engine connection closes. */
  readonly signal: AbortSignal;
}

/** One final, healed Screen Change considered for authorization. */
export interface ScreenChangeAuthorization {
  /** The run that requested the change. */
  readonly runId: RunId;
  /** The run's input ID. */
  readonly inputId: MessageId;
  /** The model turn, when the change comes from a tool. */
  readonly turnId?: string;
  /** The exact change ID reserved for this attempt. */
  readonly changeId: ChangeId;
  /** The final Planner input. Client observations are untrusted. */
  readonly request: ChartRequest;
  /** The exact response, including the request ID and original Action indices. */
  readonly response: MaelstromResponse;
  /**
   * Original goals and their effective `verdict`, in admission order. When the
   * Planner gives no per-reason verdict, the effective value is
   * `needs_clarification` for a top-level clarification and `planned` for a
   * response. `plannerVerdict` is present only for an explicit per-reason verdict.
   */
  readonly goals: readonly (ScreenChangeBatchGoal & {
    /** Effective status used for authorization. */
    readonly verdict: 'planned' | 'failed' | 'needs_clarification';
    /** The explicit per-reason verdict, absent when the Planner supplied none. */
    readonly plannerVerdict?: PlannerReasonVerdict;
  })[];
  /** False when there is no change to emit. */
  readonly willEmit: boolean;
}

/** A connection-owned permit for a single planned tool call. */
export interface ScreenChangePermit {
  /** The Engine's call ID. The receipt can only reach this call. */
  readonly callId: string;
  /**
   * Called exactly once. `unsent` means no browser change went out; `unknown`
   * includes timeout, close, and partial application. `failed` is the browser's
   * claim of Layout refusal; persisted effects can contradict it. Read trusted
   * evidence and revoke the operation here. A throw settles an emitted change
   * as `unknown`. Only `applied` may return a receipt; without one it becomes
   * `unknown`. The receipt must be a JSON object of at most 2,000 serialized
   * characters. Include only facts safe to send to the model.
   */
  finish(
    status: 'unsent' | 'applied' | 'failed' | 'unknown',
  ): ScreenChangeResult['applicationEvidence'];
}

/**
 * The host's application policy for native Screen Changes. Hooks must be
 * bounded and synchronous; they run inside the connection's ordered queue.
 */
export interface ScreenChangeAuthority {
  /**
   * Return no permit to authorize a screen-only change, or throw to refuse
   * before emission. Return a permit only for an emitted, single-goal write.
   * If preparation throws, the host must leave no enabled operation behind.
   */
  prepare(change: ScreenChangeAuthorization): ScreenChangePermit | undefined;
}

/** Resolve an authorized connection's policy. Throw to refuse the connection. */
export type ScreenChangeAuthorityFactory = (
  context: ScreenChangeAuthorityContext,
) => ScreenChangeAuthority;
