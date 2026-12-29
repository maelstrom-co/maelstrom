import {
  AGENT_WIRE_VERSION,
  type AgentErrorEvent,
  type AgentEvent,
  type AgentFinishedEvent,
  AgentInputMessage,
  AgentInputSchema,
  type AgentUiChangeEvent,
  type ChangeId,
  type AgentUiAppliedInput,
  type ChartRequestMessage,
  MessageId,
  type RunId,
  toError,
} from '@maelstrom-co/protocol';

import type { IntentResponse } from '../../orchestrator/intent-scheduler.types.js';
import {
  agreesWithDiagnostic,
  type ApplicationSettlement,
} from '../application-settlement.js';
import {
  applicationFenceError,
  chartRequestDiscards,
  chartRequestTerminals,
  type EngineConnector,
  recordChartRequestPreparationFailure,
  WireEngineError,
} from '../connector.types.js';
import {
  closeNativeChartResponse,
  nativeChartSendOwner,
  trackNativeChartResponse,
} from '../native-chart-response.js';

type Pending = {
  message: ChartRequestMessage;
  goalIds: readonly string[];
  owner: ReturnType<typeof nativeChartSendOwner>;
  response: ReturnType<typeof deferred<IntentResponse>>;
  terminal: ReturnType<typeof deferred<void>>;
  agentResult: ReturnType<typeof deferred<AgentFinishedEvent | undefined>>;
  timer: ReturnType<typeof setTimeout>;
  runId?: RunId;
  diagnostic?: AgentErrorEvent;
  change?: AgentUiChangeEvent;
  deliveredResponse?: IntentResponse;
  acknowledgment?: AgentUiAppliedInput;
  failure?: Error;
  releaseAbort?: () => void;
};

// Orchestrator owns admission. This exchange holds only the correlation and
// acknowledgment for its one active request; it never queues or replays work.
export class NativeAgentExchange {
  #pending?: Pending;
  #stopped?: Error;
  readonly #endedRuns = new Set<RunId>();
  readonly #endedInputs = new Set<MessageId>();
  readonly #seenChanges = new Set<ChangeId>();

  constructor(
    private readonly timeout: number,
    private readonly prepareSend: (message: AgentInputMessage) => () => void,
  ) {}

  assertAvailable(): void {
    if (this.#stopped) throw this.#stopped;
  }

  resetCompleted(): void {
    this.#endedRuns.clear();
    this.#endedInputs.clear();
    this.#seenChanges.clear();
  }

  interrupt(error: Error): void {
    if (this.#pending) this.stop(error);
  }

  wireError(requestId: MessageId | undefined, error: Error): void {
    const pending = this.#pending;
    if (
      pending &&
      (requestId === undefined ||
        requestId === pending.message.id ||
        requestId === pending.acknowledgment?.acknowledgmentId)
    )
      this.stop(error);
  }

  stop(error: Error, terminal?: AgentFinishedEvent): void {
    this.#stopped ??= applicationFenceError(error);
    const pending = this.#pending;
    if (!pending) return;
    pending.failure = error;
    this.#clear(pending);
    pending.agentResult.resolve(terminal);
    pending.response.reject(error);
    pending.terminal.reject(error);
  }

  process(
    request: ChartRequestMessage,
    connector: EngineConnector,
  ): Promise<IntentResponse> {
    this.assertAvailable();
    if (this.#endedInputs.has(request.id))
      throw new Error('Native agent input ID has already been retired');
    if (this.#pending) throw new Error('Native agent request already active');
    const message = { ...request };
    const pending: Pending = {
      message,
      goalIds: [],
      owner: nativeChartSendOwner(request, connector),
      response: deferred<IntentResponse>(),
      terminal: deferred<void>(),
      agentResult: deferred<AgentFinishedEvent | undefined>(),
      timer: setTimeout(() => {
        const diagnostic =
          pending.runId === undefined ? pending.diagnostic : undefined;
        this.stop(
          diagnostic
            ? new WireEngineError(diagnostic.error, diagnostic.code)
            : new Error('Native agent planning timed out'),
        );
      }, this.timeout),
    };
    // A terminal may arrive while Actions still run, before the hook can await it.
    void pending.terminal.promise.catch(() => {});
    this.#pending = pending;
    let send: () => void;
    try {
      const input = AgentInputSchema.parse({
        type: 'chart_request',
        version: AGENT_WIRE_VERSION,
        inputId: message.id,
        request: message.request,
      });
      if (input.type !== 'chart_request')
        throw new Error('Expected a Chart request');
      pending.goalIds = input.request.context.updateReasons.flatMap((reason) =>
        reason.type === 'user_intent' && reason.id !== undefined
          ? [reason.id]
          : [],
      );
      send = this.prepareSend(
        AgentInputMessage({
          sessionId: message.sessionId,
          id: message.id,
          input,
        }),
      );
    } catch (error) {
      if (this.#pending === pending) {
        const refusal = toError(error);
        recordChartRequestPreparationFailure(message, refusal);
        this.#rejectRequest(pending, refusal);
      }
      return pending.response.promise;
    }
    try {
      if (this.#pending === pending) send();
    } catch (error) {
      this.stop(toError(error));
    }
    return pending.response.promise.then((response) => {
      if (pending.failure) throw pending.failure;
      return response;
    });
  }

  async settle(
    settlement: ApplicationSettlement,
    signal?: AbortSignal,
  ): Promise<void> {
    this.assertAvailable();
    const pending = this.#pending;
    if (
      !pending?.change ||
      pending.message.id !== settlement.requestId ||
      pending.acknowledgment
    ) {
      const error = new Error(
        'Native agent settlement does not match the active UI change',
      );
      this.stop(error);
      throw error;
    }
    if (pending.deliveredResponse)
      closeNativeChartResponse(pending.deliveredResponse);
    try {
      const { chartRequest, result, actions } = settlement;
      const plan = pending.change.response.executionPlan;
      if (
        !chartRequest ||
        actions.length > plan.length ||
        (result.status === 'applied' && actions.length !== plan.length) ||
        actions.some(
          (action, index) =>
            action.instanceId !== plan[index].instanceId ||
            action.action !== plan[index].action,
        )
      )
        throw new Error(
          'Native agent settlement requires a full Chart and ordered Action evidence',
        );
      const abort = () =>
        this.stop(
          new Error(
            'Native agent acknowledgment cancelled; outcome is uncertain',
          ),
        );
      if (signal?.aborted) {
        abort();
        return await pending.terminal.promise;
      }
      signal?.addEventListener('abort', abort, { once: true });
      pending.releaseAbort = () => signal?.removeEventListener('abort', abort);
      const id = MessageId();
      const input = AgentInputSchema.parse({
        type: 'ui_applied',
        version: AGENT_WIRE_VERSION,
        acknowledgmentId: id,
        changeId: pending.change.changeId,
        status: result.status,
        chart: chartRequest,
        actionOutcomes: actions.map((action) => ({ ok: action.succeeded })),
      });
      if (input.type !== 'ui_applied')
        throw new Error('Expected an acknowledgment');
      const acknowledgment = AgentInputMessage({
        sessionId: pending.message.sessionId,
        id,
        input,
      });
      const send = this.prepareSend(acknowledgment);
      if (this.#pending === pending) {
        pending.acknowledgment = input;
        send();
      }
    } catch (error) {
      if (this.#pending === pending) this.stop(toError(error));
    }
    return pending.terminal.promise;
  }

  receive(event: AgentEvent): void {
    if (this.#stopped) return;
    const pending = this.#pending;
    // Finished runs own no admission. Late duplicates cannot apply a UI change.
    if (!pending) return;
    if ('runId' in event && event.runId && this.#endedRuns.has(event.runId)) {
      if ('inputId' in event && event.inputId === pending.message.id)
        this.stop(new Error('Native agent reused a completed run identity'));
      return;
    }
    if (
      'inputId' in event &&
      event.inputId &&
      this.#endedInputs.has(event.inputId)
    )
      return;
    const invalid = () =>
      this.stop(new Error(`Unexpected native agent ${event.type} event`));
    switch (event.type) {
      case 'placeholder':
        if (event.inputId !== pending.message.id) invalid();
        return;
      case 'accepted':
        if (
          event.inputId !== pending.message.id ||
          event.disposition !== 'ui_only' ||
          !event.runId ||
          (pending.runId && pending.runId !== event.runId)
        ) {
          invalid();
          return;
        }
        pending.runId = event.runId;
        return;
      case 'ui_change':
        if (
          !pending.runId ||
          pending.diagnostic ||
          event.runId !== pending.runId ||
          event.response.requestId !== pending.message.id
        ) {
          invalid();
          return;
        }
        if (pending.change) {
          if (JSON.stringify(event) !== JSON.stringify(pending.change))
            invalid();
          return;
        }
        if (this.#seenChanges.has(event.changeId)) {
          invalid();
          return;
        }
        this.#seenChanges.add(event.changeId);
        pending.change = structuredClone(event);
        clearTimeout(pending.timer);
        // This budget includes application, as does the server's acknowledgment budget.
        pending.timer = setTimeout(
          () =>
            this.stop(
              new Error(
                'Native agent application acknowledgment timed out; outcome is uncertain',
              ),
            ),
          this.timeout,
        );
        pending.deliveredResponse = Object.defineProperty(
          { ...event.response },
          'agentResult',
          {
            value: pending.agentResult.promise,
          },
        );
        trackNativeChartResponse(
          pending.owner,
          pending.deliveredResponse,
          pending.agentResult.promise,
        );
        chartRequestDiscards.set(pending.deliveredResponse, () => {
          if (this.#pending === pending)
            this.stop(
              new Error('Native agent response discarded before application'),
            );
        });
        pending.response.resolve(pending.deliveredResponse);
        return;
      case 'finished': {
        const terminal = event.uiSettlement;
        if (
          event.runId !== pending.runId ||
          terminal?.inputId !== pending.message.id ||
          !matchesSettlement(pending, event, terminal)
        ) {
          invalid();
          return;
        }
        const error = new WireEngineError(
          pending.diagnostic?.error ??
            event.error ??
            'Native agent application outcome is uncertain',
          event.code,
          event,
        );
        if (pending.deliveredResponse)
          chartRequestTerminals.set(pending.deliveredResponse, event);
        if (terminal.continuation === 'fenced') this.stop(error, event);
        else if (terminal.application.status === 'not_dispatched')
          this.#rejectRequest(pending, error, event);
        else {
          this.#clear(pending);
          pending.agentResult.resolve(event);
          pending.terminal.resolve();
        }
        return;
      }
      case 'refused':
        if (
          event.inputId === pending.message.id &&
          pending.runId === undefined &&
          (event.continuation === 'safe' || event.continuation === 'fenced') &&
          (!pending.diagnostic || pending.diagnostic.code === event.code)
        ) {
          this.#endedInputs.add(event.inputId);
          const error = new WireEngineError(event.error, event.code, event);
          if (event.continuation === 'safe')
            this.#rejectRequest(pending, error);
          else this.stop(error);
        } else invalid();
        return;
      case 'error':
        if (
          event.runId !== pending.runId ||
          (event.inputId !== pending.message.id &&
            event.inputId !== undefined) ||
          (pending.runId === undefined &&
            event.inputId !== pending.message.id) ||
          (pending.change === undefined &&
            event.inputId === undefined &&
            event.changeId === undefined) ||
          (pending.runId === undefined && event.changeId !== undefined) ||
          (pending.change !== undefined &&
            event.changeId !== pending.change.changeId) ||
          (pending.diagnostic &&
            JSON.stringify(event) !== JSON.stringify(pending.diagnostic))
        ) {
          this.stop(new WireEngineError(event.error, event.code));
          return;
        }
        pending.diagnostic = event;
        return;
      case 'message':
        if (event.runId !== pending.runId) invalid();
        return;
      case 'started':
      case 'tool_call':
      case 'tool_result':
        // An accepted UI-only run cannot start or use a model loop.
        if (event.runId === pending.runId) invalid();
        return;
      case 'history':
        return;
    }
  }

  #rejectRequest(
    pending: Pending,
    error: Error,
    terminal?: AgentFinishedEvent,
  ): void {
    this.#clear(pending);
    pending.agentResult.resolve(terminal);
    pending.response.reject(error);
    pending.terminal.resolve();
  }

  #clear(pending: Pending): void {
    clearTimeout(pending.timer);
    pending.releaseAbort?.();
    if (pending.deliveredResponse) {
      closeNativeChartResponse(pending.deliveredResponse);
      chartRequestDiscards.delete(pending.deliveredResponse);
    }
    if (pending.runId) {
      this.#endedRuns.add(pending.runId);
      this.#endedInputs.add(pending.message.id);
    }
    this.#pending = undefined;
  }
}

function matchesSettlement(
  pending: Pending,
  event: AgentFinishedEvent,
  terminal: NonNullable<AgentFinishedEvent['uiSettlement']>,
): boolean {
  const { application, goals, continuation } = terminal;
  if (
    pending.diagnostic &&
    !agreesWithDiagnostic(event, pending.diagnostic.code)
  )
    return false;
  if (event.ok && (event.reason !== 'completed' || event.screenUnconfirmed))
    return false;

  let preceding = -1;
  const reported = new Set<string>();
  for (const { verdict } of goals) {
    const at = pending.goalIds.indexOf(verdict.id, preceding + 1);
    if (at === -1 || reported.has(verdict.id)) return false;
    reported.add(verdict.id);
    preceding = at;
  }
  if (event.ok && goals.some(({ verdict }) => verdict.status === 'failed'))
    return false;

  if (application.status === 'not_dispatched')
    return (
      !pending.change &&
      !event.ok &&
      (pending.diagnostic?.changeId === undefined || continuation === 'fenced')
    );
  if (
    pending.change?.changeId !== application.changeId ||
    (event.ok && application.status !== 'applied')
  )
    return false;
  const echoed = application.acknowledgment;
  if (!echoed)
    return application.status === 'unknown' && continuation === 'fenced';
  const sent = pending.acknowledgment;
  return (
    sent !== undefined &&
    application.status === sent.status &&
    echoed.id === sent.acknowledgmentId &&
    echoed.actions.length === sent.actionOutcomes.length &&
    echoed.actions.every((ok, index) => ok === sent.actionOutcomes[index]?.ok)
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
