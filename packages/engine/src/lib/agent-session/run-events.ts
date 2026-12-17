import {
  AGENT_WIRE_VERSION,
  type AgentDisposition,
  type AgentEvent,
  type AgentFinishReason,
  type AgentRunToolCallCounts,
  type AgentUiSettlement,
  type DiagnosticMetadata,
  type MessageId,
  type RunId,
} from '@maelstrom-co/protocol';

import type { AgentRunBudgetLimit } from './agent-run.js';

export interface RunFailure {
  readonly error: string;
  readonly code: string;
  readonly reason?: AgentFinishReason;
}

export interface RunBudgetExhaustion {
  readonly reason: 'budget';
  readonly limit: AgentRunBudgetLimit;
  readonly closingMessage: string;
}

/**
 * Counters of an agent run. When present on a non-budget ending, the reply
 * was already streamed as deltas. Budget endings always emit the closing
 * message as a `message` with turn id `<runId>:close`, even with counters.
 */
export interface AgentRunCounters {
  readonly turns: number;
  readonly toolCalls: AgentRunToolCallCounts;
  /** Elapsed time the run measured. Reported as is, never recomputed. */
  readonly elapsedMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly unreportedUsageCalls: number;
}

export interface RunEnding {
  readonly events: readonly AgentEvent[];
  readonly metadata: DiagnosticMetadata;
}

export function buildAcceptanceEvents(
  inputId: MessageId,
  runId: RunId,
  disposition: Extract<AgentDisposition, 'ui_only' | 'agent'> = 'ui_only',
): readonly AgentEvent[] {
  return [
    {
      type: 'placeholder',
      version: AGENT_WIRE_VERSION,
      inputId,
      text: 'One moment.',
    },
    {
      type: 'accepted',
      version: AGENT_WIRE_VERSION,
      inputId,
      runId,
      disposition,
      ack: 'On it.',
    },
  ];
}

export function buildRunEnding(
  run: { readonly runId: RunId; readonly started: number },
  now: number,
  reply?: string,
  outcome?: RunFailure | RunBudgetExhaustion,
  counters?: AgentRunCounters,
  screenUnconfirmed?: true,
  uiSettlement?: AgentUiSettlement,
): RunEnding {
  const { runId } = run;
  const budget =
    outcome !== undefined && 'closingMessage' in outcome ? outcome : undefined;
  const failure =
    outcome !== undefined && !('closingMessage' in outcome)
      ? outcome
      : undefined;
  const ok = outcome === undefined;
  const unconfirmed = ok && screenUnconfirmed === true;
  const reason =
    budget?.reason ?? failure?.reason ?? (failure ? 'error' : 'completed');
  const metrics = {
    turns: counters?.turns ?? 0,
    toolCalls: counters?.toolCalls ?? { requested: 0, admitted: 0 },
    elapsedMs:
      counters?.elapsedMs ?? Math.max(0, Math.round(now - run.started)),
    inputTokens: counters?.inputTokens ?? 0,
    outputTokens: counters?.outputTokens ?? 0,
  };
  const finalReply =
    budget?.closingMessage ?? (ok && reply?.trim() ? reply : undefined);
  const turnId = budget ? `${runId}:close` : `${runId}:reply`;
  const message: AgentEvent[] =
    finalReply !== undefined && (budget || counters === undefined)
      ? [
          {
            type: 'message',
            version: AGENT_WIRE_VERSION,
            runId,
            turnId,
            delta: finalReply,
          },
        ]
      : [];
  return {
    events: [
      ...message,
      {
        type: 'finished',
        version: AGENT_WIRE_VERSION,
        runId,
        ...failure,
        ok,
        reason,
        ...(finalReply === undefined ? {} : { reply: finalReply }),
        ...(unconfirmed ? { screenUnconfirmed: true } : {}),
        ...(uiSettlement === undefined ? {} : { uiSettlement }),
        metrics,
      },
    ],
    metadata: {
      reason,
      outcome: ok ? 'succeeded' : 'failed',
      // Diagnostic metadata holds scalars only, so the tool call counts are flattened.
      turns: metrics.turns,
      toolCallsRequested: metrics.toolCalls.requested,
      toolCallsAdmitted: metrics.toolCalls.admitted,
      elapsedMs: metrics.elapsedMs,
      inputTokens: metrics.inputTokens,
      outputTokens: metrics.outputTokens,
      // Devtools reads durationMs. It equals elapsedMs and comes from the same metrics object.
      durationMs: metrics.elapsedMs,
      ...(failure ? { code: failure.code } : {}),
      ...(budget ? { limit: budget.limit } : {}),
      ...(unconfirmed ? { screenUnconfirmed: true } : {}),
      ...(counters
        ? { unreportedUsageCalls: counters.unreportedUsageCalls }
        : {}),
    },
  };
}
