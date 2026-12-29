import {
  type ChangeId,
  type JsonValue,
  JsonValueSchema,
} from '@maelstrom-co/protocol';
import { z } from 'zod';

/** Bounds and copies the host's model-facing JSON evidence. */
export const applicationEvidenceSchema: z.ZodType<
  Readonly<Record<string, JsonValue>>
> = z
  .record(z.string(), JsonValueSchema)
  .refine((value) => JSON.stringify(value).length <= 2_000);

/**
 * How a Screen Change goal ended, whether a `change_screen` call or a
 * Screen Change job asked for it.
 *
 * - `applied`: the screen confirmed the change, or already showed the goal.
 * - `failed`: the Planner could not plan the goal, or the screen refused the
 *   change before any of its Actions ran.
 * - `unknown`: a change went out but the screen did not confirm it, because
 *   the acknowledgement timed out or the run stopped waiting first. It may
 *   still have been applied. Also a change the screen applied only in part,
 *   such as an Action that ran before a later one failed, and a goal that
 *   needed no change while an earlier change was still unconfirmed, so the
 *   screen may not show it. An issued application write is also unknown
 *   when trusted evidence is missing or the connection closes before settlement.
 * - `needs_clarification`: the Planner needs the user to answer a question.
 * - `cancelled`: the run stopped waiting before the change went out, or the
 *   connection closed.
 * - `queued`: reserved for Ambient Screen Changes. Never produced yet.
 */
export type ScreenChangeStatus =
  | 'applied'
  | 'failed'
  | 'unknown'
  | 'needs_clarification'
  | 'cancelled'
  | 'queued';

/**
 * How one Screen Change goal settled: the answer to a `change_screen` call,
 * or the result of a Screen Change job goal.
 */
export interface ScreenChangeResult {
  /** How the goal ended. */
  readonly status: ScreenChangeStatus;
  /**
   * An Engine-written line naming the status and the quoted goal, at most
   * {@link SCREEN_CHANGE_SUMMARY_MAX_CHARS} characters. Never Planner text.
   */
  readonly summary: string;
  /** The change the browser received for this goal, present whenever a `ui_change` went out. */
  readonly changeId?: ChangeId;
  /** Minimal, verified server evidence for this applied tool call, when configured. */
  readonly applicationEvidence?: Readonly<Record<string, JsonValue>>;
  /** The question to ask the user, present on `needs_clarification`. */
  readonly question?: string;
  /** Suggested answers to {@link question}. */
  readonly options?: readonly string[];
  /**
   * Vessel ids visible in the Chart acknowledged by the client, or in the
   * confirmed current Chart when the clarification sent no change. Present
   * only on a clarification without per-goal verdicts. Timeout leaves the
   * screen unconfirmed, so this field is absent.
   */
  readonly onScreen?: readonly string[];
  /**
   * The Planner's reply to the user, when it wrote one that is not blank.
   * Present only on results of Screen Change jobs that asked for a reply,
   * never on a `change_screen` answer.
   */
  readonly userMessage?: string;
  /**
   * Why the goal did not settle as planned, such as `planning_timeout`,
   * `ui_ack_timeout`, `ui_apply_failed`, `missing_chart`, `internal_error`
   * or the Planner error tag. A clarification whose change failed or was not
   * confirmed keeps its code. Present only on results of Screen Change jobs
   * that asked for a reply, never on a `change_screen` answer.
   */
  readonly code?: string;
  /**
   * Present on a `needs_clarification` result without a `code` whose plan
   * sent nothing while an earlier change was still unconfirmed, so the
   * screen may not show what the question assumes. Present only on results
   * of Screen Change jobs that asked for a reply, never on a `change_screen`
   * answer.
   */
  readonly screenUnconfirmed?: true;
}

/**
 * What {@link describeScreenChangeResult} reads. `already_on_screen`,
 * `refused` and `partially_applied` are the `applied`, `failed` and
 * `unknown` summaries with their reason.
 */
export type ScreenChangeOutcome =
  | Exclude<ScreenChangeStatus, 'queued'>
  | 'already_on_screen'
  | 'refused'
  | 'partially_applied';

/** Most characters a {@link ScreenChangeResult.summary} takes. */
export const SCREEN_CHANGE_SUMMARY_MAX_CHARS = 200;

/**
 * Builds the summary of a Screen Change result, such as
 * `applied: "show order o-1"` or
 * `unknown (some steps may not have run): "show order o-1"`. The goal is shortened
 * inside its quotes, ending with an ellipsis, so the summary stays within
 * {@link SCREEN_CHANGE_SUMMARY_MAX_CHARS}.
 */
export function describeScreenChangeResult(
  goal: string,
  outcome: ScreenChangeOutcome,
): string {
  const label = OUTCOME_LABELS[outcome];
  const room = SCREEN_CHANGE_SUMMARY_MAX_CHARS - label.length - 4;
  const quoted =
    goal.length <= room ? goal : `${goal.slice(0, Math.max(0, room - 1))}…`;
  return `${label}: "${quoted}"`;
}

const OUTCOME_LABELS: Record<ScreenChangeOutcome, string> = {
  applied: 'applied',
  already_on_screen: 'applied (already on screen)',
  failed: 'failed',
  refused: 'failed (the screen refused the change)',
  unknown: 'unknown (the screen did not confirm)',
  partially_applied: 'unknown (some steps may not have run)',
  needs_clarification: 'needs clarification',
  cancelled: 'cancelled',
};
