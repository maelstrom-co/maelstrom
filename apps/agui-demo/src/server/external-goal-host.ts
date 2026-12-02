import type { Message, RunAgentInput } from '@ag-ui/core';
import { RunAgentInputSchema } from '@ag-ui/core/schemas';
import {
  type CompletedFrontendCall,
  type FrontendResult,
  FrontendResultSchema,
  readFrontendRun,
  sameFrontendJson,
} from '@maelstrom-co/agui-protocol';

import { ApplyWorkspaceInput, applyWorkspaceTool } from '../goal-contract';
import type { RecordCommand } from '../records';
import type { IssuedPlans } from './issued-plans';

export type ExternalGoalTransport = (
  input: RunAgentInput,
  signal: AbortSignal,
) => Promise<Response>;

export function fixedGoalHost(
  endpoint: string,
  credential: string,
  transport = fetch,
): ExternalGoalTransport {
  const url = new URL(endpoint);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    !credential
  )
    throw new Error('Expected a fixed HTTPS goal host and service credential.');
  return (input, signal) =>
    transport(url.href, {
      method: 'POST',
      redirect: 'error',
      headers: {
        authorization: `Bearer ${credential}`,
        'content-type': 'application/json',
        accept: 'text/event-stream',
      },
      body: JSON.stringify(input),
      signal,
    });
}

interface Pending {
  scope: CompletedFrontendCall['scope'];
  intent: string;
  expectedMutation: RecordCommand | null;
  requestId?: string;
  refused?: true;
}

export class ExternalGoalHost {
  private history: Message[] = [];
  private clientHistory: Message[] = [];
  private pending?: Pending;
  private readonly runs = new Set<string>();
  private readonly calls = new Set<string>();
  private active = false;
  private stopped = false;
  private goalRuns = 0;

  constructor(
    private readonly threadId: string,
    private readonly transport: ExternalGoalTransport,
    private readonly plans: IssuedPlans,
  ) {}

  stop() {
    this.stopped = true;
  }

  admit(callId: string, intent: string, requestId: string) {
    const pending = this.pending;
    if (
      this.stopped ||
      this.active ||
      !pending ||
      pending.scope.toolCallId !== callId ||
      pending.intent !== intent ||
      pending.requestId
    )
      throw new Error('Frontend tool was not issued for this intent.');
    pending.requestId = requestId;
    return pending.expectedMutation;
  }

  refuse(requestId: string) {
    if (this.pending?.requestId === requestId) this.pending.refused = true;
  }

  private resultOf(
    pending: Pending,
    message: Extract<Message, { role: 'tool' }>,
    claim: FrontendResult,
  ): FrontendResult {
    if (message.toolCallId !== pending.scope.toolCallId)
      throw new Error('Expected a correlated frontend tool message.');
    if (
      claim.threadId !== pending.scope.threadId ||
      claim.runId !== pending.scope.runId ||
      claim.toolCallId !== pending.scope.toolCallId ||
      (pending.requestId && pending.requestId !== claim.requestId) ||
      (!pending.requestId && claim.status === 'applied')
    )
      throw new Error('Frontend result does not belong to this operation.');
    const scope = { ...pending.scope, requestId: pending.requestId };
    if (pending.refused)
      return { ...scope, status: 'failed', reason: 'refused' };
    if (
      !pending.requestId &&
      claim.status === 'failed' &&
      claim.reason === 'not_submitted' &&
      !claim.requestId
    )
      return { ...scope, status: 'failed', reason: 'not_submitted' };
    if (claim.status === 'applied' && pending.requestId) {
      try {
        return FrontendResultSchema.parse({
          ...scope,
          status: 'applied',
          ...this.plans.confirmedExternal(
            pending.requestId,
            pending.scope.toolCallId,
            pending.expectedMutation,
          ),
        });
      } catch {
        // An observed screen cannot confirm a missing application receipt.
      }
    }
    this.plans.stop();
    return { ...scope, status: 'unknown', reason: 'unconfirmed' };
  }

  async run(raw: unknown, signal: AbortSignal) {
    const body = RunAgentInputSchema.parse(raw);
    if (
      this.stopped ||
      this.active ||
      signal.aborted ||
      body.threadId !== this.threadId ||
      !body.runId ||
      body.runId.length > 256 ||
      this.runs.has(body.runId) ||
      this.runs.size >= 200 ||
      body.context.length ||
      body.state != null ||
      body.resume?.length ||
      Object.keys(body.forwardedProps ?? {}).length ||
      !sameFrontendJson(body.tools, [applyWorkspaceTool]) ||
      new TextEncoder().encode(JSON.stringify(body.messages)).byteLength >
        400_000 ||
      !sameFrontendJson(body.messages.slice(0, -1), this.clientHistory)
    )
      throw new Error('Unsupported or stale goal input.');
    const last = body.messages.at(-1);
    if (
      !last?.id ||
      last.id.length > 256 ||
      this.history.some(({ id }) => id === last.id)
    )
      throw new Error('Expected one new goal message.');
    const pending = this.pending;
    let next: Message;
    let unsuccessful = false;
    let lostClaim = false;
    let clientMessage: Message;
    if (pending) {
      if (body.parentRunId !== pending.scope.runId)
        throw new Error('Unmatched parent run.');
      if (last.role !== 'tool' || typeof last.content !== 'string')
        throw new Error('Expected a serialized tool result.');
      const submitted = FrontendResultSchema.parse(JSON.parse(last.content));
      const result = this.resultOf(pending, last, submitted);
      unsuccessful = result.status !== 'applied';
      lostClaim = unsuccessful && submitted.status === 'applied';
      next = {
        id: last.id,
        role: 'tool',
        toolCallId: pending.scope.toolCallId,
        content: JSON.stringify(result),
        ...(unsuccessful ? { error: result.status } : {}),
      };
      clientMessage = unsuccessful
        ? next
        : {
            ...next,
            content: JSON.stringify(
              FrontendResultSchema.parse({
                ...pending.scope,
                status: 'applied',
                requestId: result.requestId,
                effect: 'view',
                screen: result.status === 'applied' ? result.screen : [],
              }),
            ),
          };
    } else {
      if (
        body.parentRunId !== undefined ||
        last.role !== 'user' ||
        typeof last.content !== 'string' ||
        !last.content.trim() ||
        last.content.length > 8_000
      )
        throw new Error('Expected one new user goal.');
      this.goalRuns = 0;
      next = { id: last.id, role: 'user', content: last.content };
      clientMessage = next;
    }
    if (++this.goalRuns > 20)
      throw new Error('Goal continuation budget exhausted.');
    this.active = true;
    this.runs.add(body.runId);
    this.pending = undefined;
    try {
      const input: RunAgentInput = {
        threadId: this.threadId,
        runId: body.runId,
        parentRunId: body.parentRunId,
        messages: [...this.history, next],
        tools: [applyWorkspaceTool],
        state: null,
        context: [],
      };
      const run = await readFrontendRun(
        await this.transport(structuredClone(input), signal),
        input,
        signal,
      );
      signal.throwIfAborted();
      if (
        this.stopped ||
        run.callIds.some((id) => this.calls.has(id)) ||
        this.calls.size + run.callIds.length > 200
      )
        throw new Error('Retired or duplicate goal call.');
      for (const id of run.callIds) this.calls.add(id);
      if (run.pending) {
        if (unsuccessful)
          throw new Error(
            'No new work after uncertain or refused application.',
          );
        if (this.goalRuns === 20 || this.runs.size === 200)
          throw new Error('No continuation run remains for this operation.');
        const args = ApplyWorkspaceInput.parse(run.pending.input);
        this.pending = { scope: run.pending.scope, ...args };
      }
      this.history = run.messages;
      if (unsuccessful) this.stop();
      if (lostClaim)
        throw new Error('The application did not confirm the browser claim.');
      // Keep the browser's submitted tool claim in its own transcript. Only the
      // authenticated upstream sees the independently reconstructed result.
      this.clientHistory = [
        ...this.clientHistory,
        clientMessage,
        ...run.messages.slice(input.messages.length),
      ];
      // The upstream snapshot may contain trusted receipts absent from the
      // browser transcript. Carry its reconciled identities on the tool events.
      const parents = new Map(
        run.messages
          .slice(input.messages.length)
          .flatMap((message) =>
            message.role === 'assistant'
              ? (message.toolCalls ?? []).map(
                  (call) => [call.id, message.id] as const,
                )
              : [],
          ),
      );
      return run.events
        .filter((event) => event.type !== 'MESSAGES_SNAPSHOT')
        .map((event) => {
          if (event.type === 'TOOL_CALL_START' && !event.parentMessageId)
            return { ...event, parentMessageId: parents.get(event.toolCallId) };
          if (event.type === 'RUN_FINISHED') {
            const { result: _result, ...finished } = event;
            return finished;
          }
          return event;
        });
    } catch (error) {
      this.stop();
      throw error;
    } finally {
      this.active = false;
    }
  }
}
