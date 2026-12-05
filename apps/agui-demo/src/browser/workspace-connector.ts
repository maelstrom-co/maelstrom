import { AguiWorkspaceClient } from '@maelstrom-co/agui';
import {
  AgentWireUnsupportedError,
  type ApplicationSettlement,
  type AssistantMessage,
  type ConnectorEvent,
  type EngineConnector,
  type Orchestrator,
} from '@maelstrom-co/client';
import { getVisibleInstanceIds } from '@maelstrom-co/protocol';
import type {
  ChartRequestMessage,
  MaelstromResponse,
  SessionId,
} from '@maelstrom-co/protocol';

import type { WorkspaceExchange } from '../contracts';
import { PLAN_REFUSED } from '../goal-contract';

export class WorkspaceConnector implements EngineConnector {
  readonly capabilities = { voice: false, streaming: false, stateful: true };
  onEvent() {
    return () => {};
  }
  async sendInput(): Promise<void> {
    throw new AgentWireUnsupportedError(
      'The goal runtime owns conversation input.',
    );
  }
  readonly workspace = new AguiWorkspaceClient(55_000);
  private readonly listeners = new Set<(event: ConnectorEvent) => void>();
  private readonly lifetime = new AbortController();
  private binding?: SessionId;
  private currentTool?: {
    id: string;
    intent: string;
    orchestrator: Orchestrator;
    ticketId?: string;
    requestId?: string;
    settlement?: ApplicationSettlement;
    refused?: true;
  };
  private requestToolId?: string;
  private observation?: ApplicationSettlement['chartRequest'];
  private plan?: MaelstromResponse;
  private claimed = new Set<number>();

  constructor(
    private readonly exchange: (
      input: WorkspaceExchange,
      signal: AbortSignal,
    ) => Promise<readonly unknown[]>,
  ) {}

  async connect(sessionId: SessionId) {
    if (this.lifetime.signal.aborted)
      throw new Error('Workspace binding retired.');
    if (this.binding) {
      if (this.binding !== sessionId)
        throw new Error('Workspace binding changed.');
      return;
    }
    this.binding = sessionId;
    this.workspace.open((frame) => {
      const input = {
        frame,
        toolCallId: this.requestToolId,
        observation: this.observation,
      };
      const signal = AbortSignal.any([
        this.lifetime.signal,
        AbortSignal.timeout(55_000),
      ]);
      void this.exchange(input, signal)
        .then((events) => {
          if (signal.aborted) return;
          for (const event of events) {
            const tool = this.currentTool;
            if (
              tool?.requestId &&
              event &&
              typeof event === 'object' &&
              'name' in event &&
              event.name === PLAN_REFUSED &&
              'value' in event &&
              event.value === tool.requestId
            ) {
              tool.refused = true;
              this.stop();
              return;
            }
            this.workspace.receive(JSON.stringify(event), true);
          }
        })
        .catch(() => this.stop());
    }, sessionId);
  }

  private stop() {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort();
    this.workspace.disconnect();
    for (const listener of this.listeners)
      listener({
        type: 'disconnected',
        clean: false,
        retryable: false,
        message: 'Workspace stopped. Reconcile before continuing.',
      });
  }

  async disconnect() {
    this.stop();
  }

  subscribe(listener: (event: ConnectorEvent) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async addAssistantMessage(_message: AssistantMessage) {
    throw new Error('The goal runtime owns conversation history.');
  }

  async getHistory() {
    return [];
  }

  async process(message: ChartRequestMessage) {
    const intents = message.request.context.updateReasons.filter(
      (reason) => reason.type === 'user_intent',
    );
    const tool = this.currentTool;
    if (
      intents.length &&
      (!tool ||
        intents.length !== 1 ||
        intents[0].intent !== tool.intent ||
        tool.orchestrator.intentScheduler.store.state.currentTicketId !==
          tool.ticketId ||
        tool.requestId)
    ) {
      this.stop();
      throw new Error('Unmatched workspace intent.');
    }
    this.requestToolId = intents.length ? tool?.id : undefined;
    if (intents.length && tool) tool.requestId = message.id;
    try {
      const response = await this.workspace.process(message);
      this.plan = response;
      this.claimed.clear();
      return response;
    } catch (error) {
      this.stop();
      throw error;
    }
  }

  claimAction(instanceId: string, action: string) {
    if (this.lifetime.signal.aborted || !this.plan)
      throw new Error('No active application plan.');
    const index = this.plan.executionPlan.findIndex(
      (item, index) =>
        !this.claimed.has(index) &&
        item.instanceId === instanceId &&
        item.action === action,
    );
    if (index < 0)
      throw new Error('Action was not issued or was already executed.');
    this.claimed.add(index);
    return { requestId: this.plan.requestId, index };
  }

  async applicationSettled(
    settlement: ApplicationSettlement,
    signal?: AbortSignal,
  ) {
    if (
      this.plan?.requestId !== settlement.requestId ||
      !settlement.chartRequest
    ) {
      this.stop();
      throw new Error('Missing canonical application observation.');
    }
    this.observation = settlement.chartRequest;
    try {
      await this.workspace.applicationSettled(settlement, signal);
      if (
        this.lifetime.signal.aborted ||
        signal?.aborted ||
        this.workspace.snapshot()
      )
        throw new Error('Workspace application stopped.');
      if (this.currentTool?.requestId === settlement.requestId)
        this.currentTool.settlement = structuredClone(settlement);
      this.plan = undefined;
      this.requestToolId = undefined;
    } catch (error) {
      this.stop();
      throw error;
    } finally {
      this.observation = undefined;
    }
  }

  async apply(orchestrator: Orchestrator, callId: string, intent: string) {
    if (this.currentTool || this.lifetime.signal.aborted)
      throw new Error('Workspace is unavailable.');
    const outcome = await this.applyOperation(orchestrator, callId, intent);
    if (outcome.status === 'applied') return outcome.settlement;
    throw new Error(
      'Workspace outcome is not confirmed. Do not retry automatically.',
    );
  }

  async applyOperation(
    orchestrator: Orchestrator,
    callId: string,
    intent: string,
  ) {
    if (this.currentTool || this.lifetime.signal.aborted)
      return { status: 'failed', reason: 'not_submitted' } as const;
    const scope = orchestrator.createIntentScope();
    const tool: NonNullable<WorkspaceConnector['currentTool']> = {
      id: callId,
      intent,
      orchestrator,
    };
    this.currentTool = tool;
    try {
      const ticket = orchestrator.enqueueIntent(intent, { scope });
      if (!ticket.accepted)
        return { status: 'failed', reason: 'not_submitted' } as const;
      tool.ticketId = ticket.id;
      const result = await ticket.result;
      if (
        result.status !== 'applied' ||
        !tool.settlement ||
        tool.settlement.requestId !== result.response.requestId ||
        this.lifetime.signal.aborted
      ) {
        this.stop();
        return tool.refused
          ? ({
              status: 'failed',
              reason: 'refused',
              requestId: tool.requestId,
            } as const)
          : result.status === 'not_submitted' && !tool.requestId
            ? ({ status: 'failed', reason: 'not_submitted' } as const)
            : ({
                status: 'unknown',
                reason: 'unconfirmed',
                requestId: tool.requestId,
              } as const);
      }
      const visible = getVisibleInstanceIds(
        tool.settlement.chartRequest?.layout ?? null,
      );
      return {
        status: 'applied',
        settlement: tool.settlement,
        requestId: tool.settlement.requestId,
        effect: 'view',
        screen:
          tool.settlement.chartRequest?.instances
            .filter(({ instanceId }) => visible.has(instanceId))
            .map(({ instanceId, vesselId, variant }) => ({
              instanceId,
              vesselId,
              variant,
            })) ?? [],
      } as const;
    } catch {
      this.stop();
      return {
        status: 'unknown',
        reason: 'unconfirmed',
        requestId: tool.requestId,
      } as const;
    } finally {
      this.currentTool = undefined;
      scope.retire();
    }
  }
}
