import { z } from 'zod';

import {
  type CallId,
  CallIdSchema,
  type ChangeId,
  ChangeIdSchema,
  type RunId,
  RunIdSchema,
} from './agent-ids.ts';
import {
  type AgentUiSettlement,
  AgentUiSettlementSchema,
} from './agent-ui-settlement.ts';
import { MaelstromResponseSchema } from './maelstrom-response-schema.ts';
import { type MessageId, MessageIdSchema } from './message.ts';
import { type ChartRequest, ChartRequestSchema } from './request.ts';
import type { MaelstromResponse } from './response.ts';
import {
  type SessionHistoryEntry,
  SessionHistoryEntrySchema,
} from './session-history-entry.ts';

/**
 * Version of the agent wire contract that every {@link AgentInput} and
 * {@link AgentEvent} carries in its `version` field. An integer, not semver.
 * New optional fields keep the version only when ignoring them preserves
 * semantics. Required evidence, union members, or enum values bump the version.
 * Version 4 requires terminal evidence for UI-only work and names each acknowledgment.
 * Version 3 adds client-dispatched Chart requests. Version 2 introduced
 * whole-batch application status, which version 1 peers could discard.
 * Decoders reject every other version, including while the browser event applier
 * is experimental.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export const AGENT_WIRE_VERSION = 4 as const;

/** Where an utterance came from: typed text or transcribed voice. */
export const AgentInputSourceSchema = z.enum(['text', 'voice']);

/**
 * Where an utterance came from: typed text or transcribed voice.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export type AgentInputSource = z.infer<typeof AgentInputSourceSchema>;

/**
 * How the Engine decided to handle an accepted input: route it to the Planner
 * only (`ui_only`), start or continue the agent loop (`agent`), fold it into
 * the running goal (`amend`), queue it as a separate goal (`independent`),
 * treat it as the answer to an open question (`answer`), replace the running
 * goal (`supersede`), or ignore it (`noise`).
 */
export const AgentDispositionSchema = z.enum([
  'ui_only',
  'agent',
  'amend',
  'independent',
  'answer',
  'supersede',
  'noise',
]);

/**
 * How the Engine decided to handle an accepted input.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export type AgentDisposition = z.infer<typeof AgentDispositionSchema>;

/**
 * Why an Agent Run ended: it replied (`completed`), it is waiting on the
 * client (`waiting`), it was superseded (`cancelled`), it exhausted a budget
 * (`budget`), or it failed (`error`).
 */
export const AgentFinishReasonSchema = z.enum([
  'completed',
  'waiting',
  'cancelled',
  'budget',
  'error',
]);

/**
 * Why an Agent Run ended.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export type AgentFinishReason = z.infer<typeof AgentFinishReasonSchema>;

/**
 * Outcome of one Action from an Execution Plan, reported by the browser after
 * it applied a UI change. Outcomes are positional: entry i of
 * `ui_applied.actionOutcomes` describes Action i of the Execution Plan.
 * `error` describes the failure when `ok` is `false`.
 */
export const AgentActionOutcomeSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
});

/**
 * Outcome of one Action from an Execution Plan.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface AgentActionOutcome {
  /** Whether the Action ran without error. */
  ok: boolean;
  /** Human-readable failure description when the Action failed. */
  error?: string;
}

/**
 * Tool call counts of one Agent Run. Both values are non-negative integers.
 */
export const AgentRunToolCallCountsSchema = z.object({
  requested: z.number().int().nonnegative(),
  admitted: z.number().int().nonnegative(),
});

/**
 * Tool call counts of one Agent Run.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface AgentRunToolCallCounts {
  /** Tool calls the model requested, including the ones the run refused. */
  requested: number;
  /**
   * Tool calls the run's policy let through. A call admitted by the policy
   * still counts when its arguments are rejected afterwards.
   */
  admitted: number;
}

/**
 * Counters describing the cost of one Agent Run. All values are non-negative
 * integers.
 */
export const AgentRunMetricsSchema = z.object({
  turns: z.number().int().nonnegative(),
  toolCalls: AgentRunToolCallCountsSchema,
  elapsedMs: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});

/**
 * Counters describing the cost of one Agent Run.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface AgentRunMetrics {
  /** Loop model turns taken. */
  turns: number;
  /** Tool calls requested and admitted across all turns. */
  toolCalls: AgentRunToolCallCounts;
  /** Wall-clock duration of the run in milliseconds. */
  elapsedMs: number;
  /** Model input tokens consumed. */
  inputTokens: number;
  /** Model output tokens produced. */
  outputTokens: number;
}

/**
 * A user utterance sent to the agent. `chart` is the same Chart snapshot a
 * chart request carries. `inputId` lets the Engine ignore duplicates and
 * correlate the `placeholder`, `accepted` and `error` events it causes.
 */
export const AgentUtteranceInputSchema = z.object({
  type: z.literal('utterance'),
  version: z.literal(AGENT_WIRE_VERSION),
  inputId: MessageIdSchema,
  text: z.string(),
  chart: chartSnapshotSchema(),
  source: AgentInputSourceSchema,
});

/**
 * A user utterance sent to the agent.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface AgentUtteranceInput {
  /** Member discriminator. */
  type: 'utterance';
  /** Agent wire version, always {@link AGENT_WIRE_VERSION}. */
  version: typeof AGENT_WIRE_VERSION;
  /** Client-assigned id for deduplication and correlation. */
  inputId: MessageId;
  /** What the user said or typed. */
  text: string;
  /** Current Chart state when the user spoke. */
  chart: ChartRequest;
  /** Whether the text was typed or transcribed from voice. */
  source: AgentInputSource;
}

/**
 * A complete {@link ChartRequest} captured by the client at dispatch. The native
 * connection accepts it only when no run is pending; it never queues this
 * snapshot behind other work or replaces it with an acknowledgement's Chart.
 * The client owns FIFO admission and automatic-update coalescing for this route.
 */
export const AgentChartRequestInputSchema = z.object({
  type: z.literal('chart_request'),
  version: z.literal(AGENT_WIRE_VERSION),
  inputId: MessageIdSchema,
  request: chartSnapshotSchema(),
});

/**
 * A client-dispatched planning request for the native UI-only route.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface AgentChartRequestInput {
  /** Member discriminator. */
  type: 'chart_request';
  /** Agent wire version, always {@link AGENT_WIRE_VERSION}. */
  version: typeof AGENT_WIRE_VERSION;
  /** Client-assigned id for deduplication and correlation. */
  inputId: MessageId;
  /**
   * Current client-owned state and update reasons, captured after earlier work
   * settles. Preserves user, resize, and mutation reasons without an utterance.
   * Native admission clones the request before callbacks and rejects values that
   * cannot be cloned, without reserving the ID.
   * A busy refusal leaves this ID unused; a later dispatch must capture state
   * again. Accepted or uncertain work must not be automatically replayed.
   */
  request: ChartRequest;
}

/**
 * The browser's whole-batch evidence for a UI change. Success requires the
 * Layout and every Action to finish. Partial or uncertain effects are unknown.
 * `actionOutcomes` is positional: entry i describes Action i of the Execution Plan.
 * Failed status means Layout refusal before any Actions and has no outcomes.
 */
export const AgentUiAppliedInputSchema = z
  .object({
    type: z.literal('ui_applied'),
    version: z.literal(AGENT_WIRE_VERSION),
    acknowledgmentId: MessageIdSchema,
    changeId: ChangeIdSchema,
    status: z.enum(['applied', 'failed', 'unknown']),
    chart: chartSnapshotSchema(),
    actionOutcomes: z.array(AgentActionOutcomeSchema),
  })
  .refine(
    ({ status, actionOutcomes }) =>
      status === 'applied'
        ? actionOutcomes.every((outcome) => outcome.ok)
        : status !== 'failed' || actionOutcomes.length === 0,
    {
      message: 'Action evidence contradicts the whole-batch status.',
      path: ['actionOutcomes'],
    },
  );

/**
 * The browser's whole-batch evidence for a UI change.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface AgentUiAppliedInput {
  /** Member discriminator. */
  type: 'ui_applied';
  /** Agent wire version, always {@link AGENT_WIRE_VERSION}. */
  version: typeof AGENT_WIRE_VERSION;
  /** Identity of this acknowledgment, echoed by the UI-only terminal. */
  acknowledgmentId: MessageId;
  /** Echoes the `changeId` of the observed `ui_change`. */
  changeId: ChangeId;
  /** Applied means the whole batch succeeded; failed means Layout refusal before Actions; unknown means effects are uncertain. */
  status: 'applied' | 'failed' | 'unknown';
  /** Observed Chart state after the batch settled, including a refused or partial change. */
  chart: ChartRequest;
  /**
   * Positional Action evidence. Applied requires every Action to succeed;
   * failed has no outcomes; unknown may contain an incomplete prefix.
   * No status permits more outcomes than Actions in the Execution Plan.
   */
  actionOutcomes: AgentActionOutcome[];
}

/**
 * Every input a client may send to the Agent Session, discriminated on
 * `type`. Each member carries `version` equal to {@link AGENT_WIRE_VERSION}.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export const AgentInputSchema = z.discriminatedUnion('type', [
  AgentUtteranceInputSchema,
  AgentChartRequestInputSchema,
  AgentUiAppliedInputSchema,
]);

/**
 * Every input a client may send to the Agent Session.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export type AgentInput =
  | AgentUtteranceInput
  | AgentChartRequestInput
  | AgentUiAppliedInput;

/**
 * Immediate feedback for an input, sent before the Engine has decided how to
 * handle it. Clients render `text` until a later event replaces it.
 */
export const AgentPlaceholderEventSchema = z.object({
  type: z.literal('placeholder'),
  version: z.literal(AGENT_WIRE_VERSION),
  inputId: MessageIdSchema,
  text: z.string(),
});

/**
 * Immediate feedback for an input.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface AgentPlaceholderEvent {
  /** Member discriminator. */
  type: 'placeholder';
  /** Agent wire version, always {@link AGENT_WIRE_VERSION}. */
  version: typeof AGENT_WIRE_VERSION;
  /** The input this placeholder answers. */
  inputId: MessageId;
  /** Text to show while the input is being handled. */
  text: string;
}

/**
 * The Engine's decision about an input: how it is handled and, when a run
 * handles it, which one. A non-null `runId` is followed by exactly one
 * `finished` event for that run. `ui_only` starts a run without a model loop;
 * `noise` starts no run. `ack` is a short acknowledgement the client may
 * show or speak.
 */
export const AgentAcceptedEventSchema = z
  .object({
    type: z.literal('accepted'),
    version: z.literal(AGENT_WIRE_VERSION),
    inputId: MessageIdSchema,
    runId: RunIdSchema.nullable(),
    disposition: AgentDispositionSchema,
    ack: z.string(),
  })
  .refine((e) => (e.runId === null) === (e.disposition === 'noise'), {
    message: 'runId must be null exactly for noise',
    path: ['runId'],
  });

/**
 * The Engine's decision about an input.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface AgentAcceptedEvent {
  /** Member discriminator. */
  type: 'accepted';
  /** Agent wire version, always {@link AGENT_WIRE_VERSION}. */
  version: typeof AGENT_WIRE_VERSION;
  /** The input that was accepted. */
  inputId: MessageId;
  /**
   * The Agent Run that handles the input, or `null` when the disposition
   * starts no run (`noise`).
   */
  runId: RunId | null;
  /** How the input is handled. */
  disposition: AgentDisposition;
  /** Short acknowledgement text. */
  ack: string;
}

/**
 * A streamed fragment of the loop model's text for one model turn. Clients
 * concatenate `delta` values sharing a `turnId` in arrival order.
 */
export const AgentMessageEventSchema = z.object({
  type: z.literal('message'),
  version: z.literal(AGENT_WIRE_VERSION),
  runId: RunIdSchema,
  turnId: z.string().min(1),
  delta: z.string(),
});

/**
 * A streamed fragment of the loop model's text.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface AgentMessageEvent {
  /** Member discriminator. */
  type: 'message';
  /** Agent wire version, always {@link AGENT_WIRE_VERSION}. */
  version: typeof AGENT_WIRE_VERSION;
  /** The Agent Run producing the text. */
  runId: RunId;
  /** The model turn this fragment belongs to. */
  turnId: string;
  /** Next fragment of text. */
  delta: string;
}

/**
 * A UI change for the browser to apply: the layout first, then the Execution
 * Plan. The browser answers with a `ui_applied` input echoing `changeId`.
 */
export const AgentUiChangeEventSchema = z.object({
  type: z.literal('ui_change'),
  version: z.literal(AGENT_WIRE_VERSION),
  runId: RunIdSchema.nullable(),
  changeId: ChangeIdSchema,
  response: maelstromResponseSchema(),
});

/**
 * A UI change for the browser to apply.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface AgentUiChangeEvent {
  /** Member discriminator. */
  type: 'ui_change';
  /** Agent wire version, always {@link AGENT_WIRE_VERSION}. */
  version: typeof AGENT_WIRE_VERSION;
  /** The Agent Run that caused the change, or `null` outside any run. */
  runId: RunId | null;
  /** Id the browser echoes when it acknowledges the change. */
  changeId: ChangeId;
  /**
   * The {@link MaelstromResponse} to apply: layout first, then the Execution
   * Plan.
   */
  response: MaelstromResponse;
}

/**
 * The end of an Agent Run with its structured outcome. `ok` is determined by
 * `reason`, so consumers may branch on either. `reply` is the last turn's full
 * text for clients that do not assemble `message` deltas, or the closing
 * message on a budget ending. It is absent when the run failed, was cancelled
 * or ended without text. `error` and `code`
 * carry the cause when the run did not end as intended. `screenUnconfirmed`
 * marks a successful `ui_only` run whose screen is not known to match its
 * reply.
 */
export const AgentFinishedEventSchema = z
  .object({
    type: z.literal('finished'),
    version: z.literal(AGENT_WIRE_VERSION),
    runId: RunIdSchema,
    ok: z.boolean(),
    reason: AgentFinishReasonSchema,
    reply: z.string().optional(),
    metrics: AgentRunMetricsSchema,
    error: z.string().optional(),
    code: z.string().optional(),
    screenUnconfirmed: z.literal(true).optional(),
    uiSettlement: AgentUiSettlementSchema.optional(),
  })
  .refine(
    (e) => e.ok === (e.reason === 'completed' || e.reason === 'waiting'),
    {
      message: 'ok must be true exactly for completed and waiting',
      path: ['ok'],
    },
  )
  .refine(
    ({ uiSettlement, ok, reason, screenUnconfirmed }) => {
      if (!ok && screenUnconfirmed) return false;
      if (uiSettlement === undefined) return true;
      const { application, goals, continuation } = uiSettlement;
      if (reason === 'waiting' || reason === 'budget') return false;
      if (!ok)
        return (
          reason !== 'cancelled' || application.status === 'not_dispatched'
        );
      return (
        application.status !== 'failed' &&
        application.status !== 'unknown' &&
        !goals.some(({ status }) => status === 'failed') &&
        (screenUnconfirmed === true
          ? application.status === 'not_dispatched' && continuation === 'fenced'
          : continuation === 'safe')
      );
    },
    {
      message: 'Run ending contradicts the UI settlement.',
      path: ['uiSettlement'],
    },
  );

/**
 * The end of an Agent Run with its structured outcome.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface AgentFinishedEvent {
  /** Member discriminator. */
  type: 'finished';
  /** Agent wire version, always {@link AGENT_WIRE_VERSION}. */
  version: typeof AGENT_WIRE_VERSION;
  /** The Agent Run that ended. */
  runId: RunId;
  /**
   * `true` when the run ended as intended (`completed`, `waiting`), `false`
   * for `cancelled`, `budget` and `error`.
   */
  ok: boolean;
  /** Why the run ended. */
  reason: AgentFinishReason;
  /**
   * Full text of the final reply, or the closing message on a budget ending.
   * Absent when the run failed, was cancelled or ended without text.
   */
  reply?: string;
  /** Cost counters for the run. */
  metrics: AgentRunMetrics;
  /** Human-readable failure description when `ok` is `false`. */
  error?: string;
  /**
   * Optional machine-readable failure kind with no closed taxonomy, same
   * meaning as on the `error` event.
   */
  code?: string;
  /**
   * Present and `true` only on a successful `ui_only` run whose plan changed
   * nothing while the screen was unconfirmed, because an earlier change was
   * never acknowledged. The reply holds, but the screen is not known to match
   * it. Its absence does not provide a screen snapshot.
   */
  screenUnconfirmed?: true;
  /** Required for UI-only endings; absent on model-loop runs. */
  uiSettlement?: AgentUiSettlement;
}

const agentRefusedEventSchema = z.object({
  type: z.literal('refused'),
  version: z.literal(AGENT_WIRE_VERSION),
  inputId: MessageIdSchema,
  code: z.string(),
  error: z.string(),
  continuation: z.enum(['safe', 'fenced']),
});

/** Terminal refusal of a Chart input before acceptance. No run or change was made. */
export interface AgentRefusedEvent {
  /** Member discriminator. */
  type: 'refused';
  /** Agent wire version, always {@link AGENT_WIRE_VERSION}. */
  version: typeof AGENT_WIRE_VERSION;
  /** Chart input the Engine refused before starting a run. */
  inputId: MessageId;
  /** Human-readable diagnostic. */
  error: string;
  /** Diagnostic tag. The `refused` variant establishes pre-dispatch refusal. */
  code: string;
  /** Whether the client can submit a fresh Chart request on this connection. */
  continuation: 'safe' | 'fenced';
}

/**
 * A failure the Engine detects after the frame decoded that is not the run's
 * own ending, such as an unknown `ui_applied` or a failed UI change. `inputId`
 * names the offending input and `changeId` the UI change a failed
 * `ui_applied` refers to. `runId` and `changeId` name the run and the UI
 * change whose planning failed or whose acknowledgement timed out, on both
 * `ui_only` and agent runs. A frame that does not decode is reported by the
 * `engine.error` frame instead, never by this event. The run's own ending is
 * reported by `finished`: a `ui_only` run whose change failed sends this event
 * and then `finished` with reason `error`. `error` and `code` have the same
 * meaning as on the `engine.error` frame.
 */
export const AgentErrorEventSchema = z.object({
  type: z.literal('error'),
  version: z.literal(AGENT_WIRE_VERSION),
  inputId: MessageIdSchema.optional(),
  changeId: ChangeIdSchema.optional(),
  runId: RunIdSchema.optional(),
  error: z.string(),
  code: z.string().optional(),
});

/**
 * A failure the Engine detects after the frame decoded that is not the run's
 * own ending, such as an unknown `ui_applied` or a failed UI change of a
 * `ui_only` or agent run.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface AgentErrorEvent {
  /** Member discriminator. */
  type: 'error';
  /** Agent wire version, always {@link AGENT_WIRE_VERSION}. */
  version: typeof AGENT_WIRE_VERSION;
  /** The offending input, when there is one. */
  inputId?: MessageId;
  /**
   * The UI change the failure belongs to: the change a failed `ui_applied`
   * refers to, or a change of a `ui_only` or agent run whose planning failed
   * or whose acknowledgement timed out.
   */
  changeId?: ChangeId;
  /**
   * The run whose UI change failed, on a `ui_only` or agent run. On a
   * `ui_only` run the event precedes that run's `finished`. On an agent run it
   * can arrive after that run's `finished`. Its `changeId` may name a change
   * that no `ui_change` carried, because a change is named before it is
   * planned.
   */
  runId?: RunId;
  /** Human-readable failure description. */
  error: string;
  /** Optional machine-readable failure kind with no closed taxonomy. */
  code?: string;
}

/**
 * The start of an Agent Run, sent when the loop actually begins, which may be
 * after a queue wait following `accepted`. Sent for agent runs only, never for
 * `ui_only` runs. Every other event of the run carries the same `runId`.
 */
export const AgentStartedEventSchema = z.object({
  type: z.literal('started'),
  version: z.literal(AGENT_WIRE_VERSION),
  runId: RunIdSchema,
});

/**
 * The start of an Agent Run.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface AgentStartedEvent {
  /** Member discriminator. */
  type: 'started';
  /** Agent wire version, always {@link AGENT_WIRE_VERSION}. */
  version: typeof AGENT_WIRE_VERSION;
  /** The Agent Run that started. */
  runId: RunId;
}

/**
 * A breadcrumb that the loop model called a tool. It names the tool but
 * carries no arguments, which stay in the run's transcript. A
 * `tool_result` event with the same `callId` follows when the call settles.
 */
export const AgentToolCallEventSchema = z.object({
  type: z.literal('tool_call'),
  version: z.literal(AGENT_WIRE_VERSION),
  runId: RunIdSchema,
  turnId: z.string().min(1),
  callId: CallIdSchema,
  name: z
    .string()
    .min(1)
    .refine((s) => s.trim().length > 0, {
      message: 'name must not be whitespace-only',
    }),
});

/**
 * A breadcrumb that the loop model called a tool.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface AgentToolCallEvent {
  /** Member discriminator. */
  type: 'tool_call';
  /** Agent wire version, always {@link AGENT_WIRE_VERSION}. */
  version: typeof AGENT_WIRE_VERSION;
  /** The Agent Run making the call. */
  runId: RunId;
  /** The model turn that issued the call. */
  turnId: string;
  /** Id that pairs this call with its `tool_result` event. */
  callId: CallId;
  /** Name of the tool that was called. */
  name: string;
}

/**
 * A breadcrumb that a tool call settled. `ok` says whether the tool
 * succeeded and `summary` is a short human-readable description of the
 * outcome, not whitespace-only and at most 200 characters. A failure
 * carries its cause in `summary`, so there is no separate error field.
 */
export const AgentToolResultEventSchema = z.object({
  type: z.literal('tool_result'),
  version: z.literal(AGENT_WIRE_VERSION),
  runId: RunIdSchema,
  turnId: z.string().min(1),
  callId: CallIdSchema,
  name: z
    .string()
    .min(1)
    .refine((s) => s.trim().length > 0, {
      message: 'name must not be whitespace-only',
    }),
  ok: z.boolean(),
  summary: z
    .string()
    .min(1)
    .max(200)
    .refine((s) => s.trim().length > 0, {
      message: 'summary must not be whitespace-only',
    }),
});

/**
 * A breadcrumb that a tool call settled.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface AgentToolResultEvent {
  /** Member discriminator. */
  type: 'tool_result';
  /** Agent wire version, always {@link AGENT_WIRE_VERSION}. */
  version: typeof AGENT_WIRE_VERSION;
  /** The Agent Run that made the call. */
  runId: RunId;
  /** The model turn that issued the call. */
  turnId: string;
  /** Echoes the `callId` of the `tool_call` event. */
  callId: CallId;
  /** Name of the tool that was called. */
  name: string;
  /** Whether the tool call succeeded. */
  ok: boolean;
  /**
   * Short description of the outcome, not whitespace-only and at most 200
   * characters. For a failed call it describes the failure.
   */
  summary: string;
}

/**
 * Wire-format Zod schema for {@link AgentHistoryEvent}.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export const AgentHistoryEventSchema = z.object({
  type: z.literal('history'),
  version: z.literal(AGENT_WIRE_VERSION),
  entry: SessionHistoryEntrySchema,
});

/**
 * The current projection of one session history entry, sent whenever the
 * conversation records something that entry shows: the user input that
 * starts a run, streamed reply text, a closing message, a UI change line or
 * an injected assistant message. A run that is still going sends its turn
 * as it stands, so the turn grows with each event. The entry replaces any
 * earlier entry with the same `kind` and `id`. A turn and an injected message
 * can carry the same `id` and are distinct entries.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface AgentHistoryEvent {
  /** Member discriminator. */
  type: 'history';
  /** Agent wire version, always {@link AGENT_WIRE_VERSION}. */
  version: typeof AGENT_WIRE_VERSION;
  /** The entry as the Engine projects it now. */
  entry: SessionHistoryEntry;
}

/**
 * Every event the Engine may send on the agent event stream, discriminated on
 * `type`. Each member carries `version` equal to {@link AGENT_WIRE_VERSION}.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export const AgentEventSchema = z.discriminatedUnion('type', [
  AgentPlaceholderEventSchema,
  AgentAcceptedEventSchema,
  AgentMessageEventSchema,
  AgentUiChangeEventSchema,
  AgentFinishedEventSchema,
  AgentErrorEventSchema,
  AgentStartedEventSchema,
  AgentToolCallEventSchema,
  AgentToolResultEventSchema,
  AgentHistoryEventSchema,
  agentRefusedEventSchema,
]);

/**
 * Every event the Engine may send on the agent event stream.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export type AgentEvent =
  | AgentPlaceholderEvent
  | AgentAcceptedEvent
  | AgentMessageEvent
  | AgentUiChangeEvent
  | AgentFinishedEvent
  | AgentErrorEvent
  | AgentStartedEvent
  | AgentToolCallEvent
  | AgentToolResultEvent
  | AgentHistoryEvent
  | AgentRefusedEvent;

// The reused schemas infer mutable arrays, so values typed with the read-only
// `ChartRequest` / `MaelstromResponse` interfaces would not be assignable.
// Widening the declared output to the interface keeps validation unchanged;
// the drift guards in `request.ts` and `maelstrom-response-schema.ts` keep the
// shapes equal apart from `readonly`.
function chartSnapshotSchema(): z.ZodType<ChartRequest> {
  return ChartRequestSchema;
}

function maelstromResponseSchema(): z.ZodType<MaelstromResponse> {
  return MaelstromResponseSchema;
}

// ---------------------------------------------------------------------------
// Drift guards. The hand-written types match `z.infer` exactly, mutability
// included, so each pair is compared directly. `Mutable<T>` from
// `./_drift-guards.js` would strip `readonly` from the `ChartRequest` and
// `MaelstromResponse` payloads, which the schemas output as those read-only
// interfaces, and fail.
// ---------------------------------------------------------------------------

type _InferredAgentActionOutcome = z.infer<typeof AgentActionOutcomeSchema>;
const _actionOutcomeFwd: _InferredAgentActionOutcome extends AgentActionOutcome
  ? true
  : false = true;
const _actionOutcomeBwd: AgentActionOutcome extends _InferredAgentActionOutcome
  ? true
  : false = true;

type _InferredAgentRunMetrics = z.infer<typeof AgentRunMetricsSchema>;
const _runMetricsFwd: _InferredAgentRunMetrics extends AgentRunMetrics
  ? true
  : false = true;
const _runMetricsBwd: AgentRunMetrics extends _InferredAgentRunMetrics
  ? true
  : false = true;

type _InferredAgentUtteranceInput = z.infer<typeof AgentUtteranceInputSchema>;
const _utteranceInputFwd: _InferredAgentUtteranceInput extends AgentUtteranceInput
  ? true
  : false = true;
const _utteranceInputBwd: AgentUtteranceInput extends _InferredAgentUtteranceInput
  ? true
  : false = true;

type _InferredAgentUiAppliedInput = z.infer<typeof AgentUiAppliedInputSchema>;
const _uiAppliedInputFwd: _InferredAgentUiAppliedInput extends AgentUiAppliedInput
  ? true
  : false = true;
const _uiAppliedInputBwd: AgentUiAppliedInput extends _InferredAgentUiAppliedInput
  ? true
  : false = true;

type _InferredAgentChartRequestInput = z.infer<
  typeof AgentChartRequestInputSchema
>;
const _chartRequestInputFwd: _InferredAgentChartRequestInput extends AgentChartRequestInput
  ? true
  : false = true;
const _chartRequestInputBwd: AgentChartRequestInput extends _InferredAgentChartRequestInput
  ? true
  : false = true;

type _InferredAgentInput = z.infer<typeof AgentInputSchema>;
const _inputFwd: _InferredAgentInput extends AgentInput ? true : false = true;
const _inputBwd: AgentInput extends _InferredAgentInput ? true : false = true;

type _InferredAgentPlaceholderEvent = z.infer<
  typeof AgentPlaceholderEventSchema
>;
const _placeholderEventFwd: _InferredAgentPlaceholderEvent extends AgentPlaceholderEvent
  ? true
  : false = true;
const _placeholderEventBwd: AgentPlaceholderEvent extends _InferredAgentPlaceholderEvent
  ? true
  : false = true;

type _InferredAgentAcceptedEvent = z.infer<typeof AgentAcceptedEventSchema>;
const _acceptedEventFwd: _InferredAgentAcceptedEvent extends AgentAcceptedEvent
  ? true
  : false = true;
const _acceptedEventBwd: AgentAcceptedEvent extends _InferredAgentAcceptedEvent
  ? true
  : false = true;

type _InferredAgentMessageEvent = z.infer<typeof AgentMessageEventSchema>;
const _messageEventFwd: _InferredAgentMessageEvent extends AgentMessageEvent
  ? true
  : false = true;
const _messageEventBwd: AgentMessageEvent extends _InferredAgentMessageEvent
  ? true
  : false = true;

type _InferredAgentUiChangeEvent = z.infer<typeof AgentUiChangeEventSchema>;
const _uiChangeEventFwd: _InferredAgentUiChangeEvent extends AgentUiChangeEvent
  ? true
  : false = true;
const _uiChangeEventBwd: AgentUiChangeEvent extends _InferredAgentUiChangeEvent
  ? true
  : false = true;

type _InferredAgentFinishedEvent = z.infer<typeof AgentFinishedEventSchema>;
const _finishedEventFwd: _InferredAgentFinishedEvent extends AgentFinishedEvent
  ? true
  : false = true;
const _finishedEventBwd: AgentFinishedEvent extends _InferredAgentFinishedEvent
  ? true
  : false = true;

type _InferredAgentErrorEvent = z.infer<typeof AgentErrorEventSchema>;
const _errorEventFwd: _InferredAgentErrorEvent extends AgentErrorEvent
  ? true
  : false = true;
const _errorEventBwd: AgentErrorEvent extends _InferredAgentErrorEvent
  ? true
  : false = true;

type _InferredAgentStartedEvent = z.infer<typeof AgentStartedEventSchema>;
const _startedEventFwd: _InferredAgentStartedEvent extends AgentStartedEvent
  ? true
  : false = true;
const _startedEventBwd: AgentStartedEvent extends _InferredAgentStartedEvent
  ? true
  : false = true;

type _InferredAgentToolCallEvent = z.infer<typeof AgentToolCallEventSchema>;
const _toolCallEventFwd: _InferredAgentToolCallEvent extends AgentToolCallEvent
  ? true
  : false = true;
const _toolCallEventBwd: AgentToolCallEvent extends _InferredAgentToolCallEvent
  ? true
  : false = true;

type _InferredAgentToolResultEvent = z.infer<typeof AgentToolResultEventSchema>;
const _toolResultEventFwd: _InferredAgentToolResultEvent extends AgentToolResultEvent
  ? true
  : false = true;
const _toolResultEventBwd: AgentToolResultEvent extends _InferredAgentToolResultEvent
  ? true
  : false = true;

type _InferredAgentHistoryEvent = z.infer<typeof AgentHistoryEventSchema>;
const _historyEventFwd: _InferredAgentHistoryEvent extends AgentHistoryEvent
  ? true
  : false = true;
const _historyEventBwd: AgentHistoryEvent extends _InferredAgentHistoryEvent
  ? true
  : false = true;

type _InferredAgentEvent = z.infer<typeof AgentEventSchema>;
const _eventFwd: _InferredAgentEvent extends AgentEvent ? true : false = true;
const _eventBwd: AgentEvent extends _InferredAgentEvent ? true : false = true;

void [
  _actionOutcomeFwd,
  _actionOutcomeBwd,
  _runMetricsFwd,
  _runMetricsBwd,
  _utteranceInputFwd,
  _utteranceInputBwd,
  _uiAppliedInputFwd,
  _uiAppliedInputBwd,
  _chartRequestInputFwd,
  _chartRequestInputBwd,
  _inputFwd,
  _inputBwd,
  _placeholderEventFwd,
  _placeholderEventBwd,
  _acceptedEventFwd,
  _acceptedEventBwd,
  _messageEventFwd,
  _messageEventBwd,
  _uiChangeEventFwd,
  _uiChangeEventBwd,
  _finishedEventFwd,
  _finishedEventBwd,
  _errorEventFwd,
  _errorEventBwd,
  _startedEventFwd,
  _startedEventBwd,
  _toolCallEventFwd,
  _toolCallEventBwd,
  _toolResultEventFwd,
  _toolResultEventBwd,
  _historyEventFwd,
  _historyEventBwd,
  _eventFwd,
  _eventBwd,
];
