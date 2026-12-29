import { z } from 'zod';

import { type ChangeId, ChangeIdSchema } from './agent-ids.ts';
import { type MessageId, MessageIdSchema } from './message.ts';
import {
  type PlannerReasonVerdict,
  PlannerReasonVerdictSchema,
} from './request.ts';

/** Evidence from the acknowledgment the Engine accepted for this batch. */
export interface AgentUiAcknowledgment {
  /** Identity of the browser's `ui_applied` input. */
  readonly id: MessageId;
  /** Success flags in Execution Plan order, copied from that acknowledgment. */
  readonly actions: readonly boolean[];
}

const acknowledgmentSchema = z.object({
  id: MessageIdSchema,
  actions: z.array(z.boolean()),
});

const applicationSchema: z.ZodType<AgentUiApplication> = z.discriminatedUnion(
  'status',
  [
    z.object({ status: z.literal('not_dispatched') }).strict(),
    z.object({
      status: z.literal('applied'),
      changeId: ChangeIdSchema,
      acknowledgment: acknowledgmentSchema.refine(({ actions }) =>
        actions.every(Boolean),
      ),
    }),
    z.object({
      status: z.literal('failed'),
      changeId: ChangeIdSchema,
      acknowledgment: acknowledgmentSchema.refine(
        ({ actions }) => actions.length === 0,
      ),
    }),
    z.object({
      status: z.literal('unknown'),
      changeId: ChangeIdSchema,
      acknowledgment: acknowledgmentSchema.optional(),
    }),
  ],
);

/** Application evidence independent of the Planner's goal decisions. */
export type AgentUiApplication =
  | {
      /** The run never dispatched a UI change. */
      readonly status: 'not_dispatched';
    }
  | {
      /** The browser confirmed the batch or refused its Layout before running Actions. */
      readonly status: 'applied' | 'failed';
      /** Identifies the dispatched batch. */
      readonly changeId: ChangeId;
      /** The browser's accepted acknowledgment. */
      readonly acknowledgment: AgentUiAcknowledgment;
    }
  | {
      /** The batch may have had effects that could not be confirmed. */
      readonly status: 'unknown';
      /** Identifies the dispatched batch. */
      readonly changeId: ChangeId;
      /** Present for acknowledged uncertainty; absent if no acknowledgment arrived. */
      readonly acknowledgment?: AgentUiAcknowledgment;
    };

/** One Planner verdict and its goal's settled effect, in input order. */
export interface AgentGoalResult {
  /** Original reason identity and Planner decision, including any question. */
  readonly verdict: PlannerReasonVerdict;
  /** A planned goal can have an unknown effect even though planning succeeded. */
  readonly status: 'applied' | 'failed' | 'unknown' | 'needs_clarification';
  /** Diagnostic associated with this goal's settlement, when available. */
  readonly code?: string;
}

const goalResultSchema: z.ZodType<AgentGoalResult> = z
  .object({
    verdict: PlannerReasonVerdictSchema,
    status: z.enum(['applied', 'failed', 'unknown', 'needs_clarification']),
    code: z.string().optional(),
  })
  .refine(({ verdict, status }) =>
    verdict.status === 'planned'
      ? status !== 'needs_clarification'
      : status === verdict.status,
  );

/** Evidence accompanying a UI-only run's terminal; required to continue dependent work. */
export interface AgentUiSettlement {
  /** Input that the run accepted. */
  readonly inputId: MessageId;
  /** The batch's application, separate from the success or failure of any goal. */
  readonly application: AgentUiApplication;
  /** Ordered goal decisions, empty when the Planner produced no verdict. */
  readonly goals: readonly AgentGoalResult[];
  /** Whether a dependent request may plan after this terminal is verified. */
  readonly continuation: 'safe' | 'fenced';
}

export const AgentUiSettlementSchema: z.ZodType<AgentUiSettlement> = z
  .object({
    inputId: MessageIdSchema,
    application: applicationSchema,
    goals: z.array(goalResultSchema),
    continuation: z.enum(['safe', 'fenced']),
  })
  .refine(({ application, goals, continuation }) => {
    if (application.status === 'unknown' && continuation !== 'fenced')
      return false;
    return goals.every(({ verdict, status }) => {
      if (verdict.status !== 'planned') return true;
      switch (application.status) {
        case 'applied':
          return status === 'applied';
        case 'failed':
          return status === 'failed';
        case 'unknown':
          return status === 'unknown';
        case 'not_dispatched':
          return (
            status === 'failed' ||
            (continuation === 'safe'
              ? status === 'applied'
              : status === 'unknown')
          );
        default:
          return false;
      }
    });
  });

/** UI-only terminal evidence and the aggregate failure, as shown in history. */
export interface AgentUiHistoryOutcome {
  /** Correlated application, goals, and continuation. */
  readonly settlement: AgentUiSettlement;
  /** Aggregate failure, if any. A batch can apply even when a sibling failed. */
  readonly failure?: {
    /** Diagnostic tag; its text does not control admission. */
    readonly code: string;
    /** User-safe diagnostic. */
    readonly error: string;
  };
}

export const AgentUiHistoryOutcomeSchema: z.ZodType<AgentUiHistoryOutcome> =
  z.object({
    settlement: AgentUiSettlementSchema,
    failure: z.object({ code: z.string(), error: z.string() }).optional(),
  });
