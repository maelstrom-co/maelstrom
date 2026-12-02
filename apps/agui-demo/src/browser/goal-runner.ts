import type { Message, RunAgentInput } from '@ag-ui/core';
import { createFrontendToolHandler, readFrontendRun } from '@maelstrom-co/agui';
import { FrontendResultSchema } from '@maelstrom-co/agui-protocol';
import type { Orchestrator } from '@maelstrom-co/client';

import {
  ApplyWorkspaceInput,
  applyWorkspaceTool,
  goalSnapshotOptions,
  GoalSummary,
} from '../goal-contract';
import type { WorkspaceConnector } from './workspace-connector';

export interface GoalOutcome {
  status: 'completed' | 'incomplete' | 'unknown';
  message: string;
  applications: string[];
}

export type WorkspaceRequest = (
  path: string,
  body: unknown,
  signal?: AbortSignal,
) => Promise<Response>;

export class GoalRunner {
  private history: Message[] = [];
  private active = false;
  private readonly lifetime = new AbortController();
  private readonly handleTool;

  constructor(
    private readonly threadId: string,
    private readonly request: WorkspaceRequest,
    private readonly connector: WorkspaceConnector,
    private readonly orchestrator: Orchestrator,
  ) {
    this.handleTool = createFrontendToolHandler(
      threadId,
      this.lifetime.signal,
      async (call) => {
        const { intent } = ApplyWorkspaceInput.parse(call.input);
        const outcome = await this.connector.applyOperation(
          this.orchestrator,
          call.call.id,
          intent,
        );
        if (outcome.status !== 'applied') return outcome;
        const { settlement: _settlement, ...result } = outcome;
        return result;
      },
    );
  }

  async stop(notify = true) {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort();
    await this.connector.disconnect();
    if (notify)
      void Promise.resolve()
        .then(() =>
          this.request('/api/workspace/stop', {}, AbortSignal.timeout(3_000)),
        )
        .catch(() => undefined);
  }

  async run(
    goal: string,
    onProgress?: (message: string) => void,
  ): Promise<GoalOutcome> {
    if (this.active || this.lifetime.signal.aborted)
      throw new Error('A goal is running or the workspace is stopped.');
    this.active = true;
    const applications: string[] = [];
    let next: Message = {
      id: crypto.randomUUID(),
      role: 'user',
      content: goal,
    };
    let parentRunId: string | undefined;
    let unsettled: 'failed' | 'unknown' | undefined;
    try {
      for (let step = 0; step < 20; step++) {
        const runId = crypto.randomUUID();
        onProgress?.(
          unsettled
            ? 'Reporting the application outcome…'
            : step
              ? 'Continuing from confirmed application…'
              : 'Planning your goal…',
        );
        const input: RunAgentInput = {
          threadId: this.threadId,
          runId,
          parentRunId,
          messages: [...this.history, next],
          tools: [applyWorkspaceTool],
          context: [],
          state: null,
        };
        const response = await this.request(
          '/api/goal',
          input,
          this.lifetime.signal,
        );
        const run = await readFrontendRun(
          response,
          input,
          this.lifetime.signal,
          goalSnapshotOptions,
        );
        this.history = run.messages;
        this.lifetime.signal.throwIfAborted();
        if (!run.pending) {
          const summary =
            run.result === undefined
              ? {
                  status: 'completed' as const,
                  message:
                    run.text.trim() || 'The agent ended the conversation.',
                }
              : GoalSummary.parse(run.result);
          if (unsettled === 'unknown') {
            await this.stop();
            return {
              status: 'unknown',
              message: `Application was not confirmed. Inspect the records and reconcile before continuing. ${summary.message}`,
              applications,
            };
          }
          if (unsettled === 'failed')
            return {
              status: 'incomplete',
              message: summary.message,
              applications,
            };
          return {
            ...summary,
            applications,
          };
        }
        if (unsettled)
          throw new Error('No new work after an unconfirmed operation.');
        if (step === 19)
          throw new Error('No continuation run remains for this operation.');
        onProgress?.(run.pending.input.intent);
        const message = await this.handleTool(run.pending);
        if (typeof message.content !== 'string')
          throw new Error('Expected a serialized tool result.');
        const result = FrontendResultSchema.parse(JSON.parse(message.content));
        if (result.status === 'applied') applications.push(result.requestId);
        else unsettled = result.status;
        next = message;
        parentRunId = runId;
      }
      throw new Error('Goal continuation budget exhausted.');
    } catch {
      await this.stop();
      return {
        status: 'unknown',
        message:
          'The goal stopped. Some changes may already be saved. Inspect the records and reconcile before continuing.',
        applications,
      };
    } finally {
      this.active = false;
    }
  }
}
