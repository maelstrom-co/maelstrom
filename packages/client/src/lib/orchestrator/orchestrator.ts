import {
  type ActionExecution,
  type ActionName,
  type CapabilityOptionOmission,
  type CapabilitySnapshot,
  ChartDimensionsSchema,
  type ChartRequest,
  ChartRequestMessage,
  ChartRequestSchema,
  type ChartResizeReason,
  describeDuplicateTilingLeaf,
  findFirstDuplicateTilingLeaf,
  type InstanceId,
  isTilingSplit,
  type LayoutMode,
  MAX_SPLIT_CHILDREN,
  MAX_SPLIT_WEIGHT,
  type MaelstromResponse,
  MessageId,
  parseTilingSplitToken,
  readCapabilitySnapshot,
  type SessionHistoryEntry,
  type SessionId,
  type TilingLayout,
  TilingLayoutSchema,
  tilingLeafInstanceId,
  toError,
  type UpdateReason,
  UpdateReasonSchema,
  type VariantName,
  type VesselMutationReason,
} from '@maelstrom-co/protocol';
import { operationalKinds } from '@maelstrom-co/telemetry/integration';

import { ChartManager } from '../chart-manager/chart-manager.js';
import type {
  ActionRecord,
  BatchExecutionResult,
} from '../command-processor/action-runner.types.js';
import type { CommandBatchResult } from '../command-processor/command-batch-result.js';
import { CommandProcessor } from '../command-processor/command-processor.js';
import type { ApplicationActionOutcome } from '../connection-manager/application-settlement.js';
import { ConnectionManager } from '../connection-manager/connection-manager.js';
import type {
  AssistantMessage,
  AssistantMessageOutcome,
  EngineConnector,
  PushConnector,
} from '../connection-manager/connector.types.js';
import {
  chartRequestDiscards,
  consumeChartRequestPreparationFailure,
  chartRequestTerminals,
  isAcknowledgedAssistantConnector,
  WireEngineError,
} from '../connection-manager/connector.types.js';
import { nativeChartResponseSource } from '../connection-manager/native-chart-response.js';
import { DiagnosticChannel } from '../diagnostic-channel.js';
import type { Unsubscribe } from '../types.js';
import { UpdateCoordinator } from '../update-coordination/update-coordinator.js';
import { Logger } from '../utils/logger.js';
import { VesselManager } from '../vessel-management/vessel-manager.js';
import {
  readStructuralSnapshot,
  type UIStructuralSnapshot,
} from '../voice-session/ui-structural-snapshot.js';
import {
  AgentConversation,
  type SettledAgentChange,
} from './agent-conversation.js';
import { AgentHistoryTracker } from './agent-history-tracker.js';
import { AgentRunTracker } from './agent-run-tracker.js';
import { ApplicationAcknowledgment } from './application-acknowledgment.js';
import { buildChartRequest } from './build-chart-request.js';
import { ConnectorSupersededError } from './connector-superseded-error.js';
import type {
  AgentMessageSubmission,
  OrchestratorAgent,
  SendMessageOptions,
} from './conversation-event.types.js';
import { IntentScheduler } from './intent-scheduler.js';
import type {
  EnqueueIntentOptions,
  IntentResponse,
  IntentResult,
  IntentSchedulerView,
  IntentScope,
  IntentSubmission,
} from './intent-scheduler.types.js';
import { operationalFailure } from './operational-outcome.js';
import type {
  OrchestratorOptions,
  OrchestratorViewState,
  ResolvedOrchestratorOptions,
} from './orchestrator.types.js';
import { resolveOrchestratorOptions } from './orchestrator.types.js';
import { RequestCoordinator } from './request-coordinator.js';
import { RequestInFlightError } from './request-in-flight-error.js';
import { RequestOutcomeRecorder } from './request-outcome-recorder.js';
import type { RequestOutcomeView } from './request-outcome.types.js';

// Disposal and a connector swap both fence, but they are not the same event to
// a caller: teardown is expected and its response is still the caller's own,
// while a swap means the response speaks for a connector this Orchestrator no
// longer uses.
type FenceReason = 'disposed' | 'superseded';

type AgentChangeEvidence = {
  dispatchAttempted: boolean;
  chart?: ChartRequest;
  screen?: UIStructuralSnapshot;
};

type FencedSend =
  | { readonly kind: 'ok'; readonly response: MaelstromResponse }
  | {
      readonly kind: 'stale';
      readonly reason: FenceReason;
      readonly response: MaelstromResponse;
    }
  | {
      readonly kind: 'rejected';
      readonly reason: FenceReason;
      readonly error: Error;
    };

/**
 * Composition root that creates, wires, and coordinates all microkernels.
 *
 * The Orchestrator owns **zero private state** and emits no events of its own
 * beyond the agent conversation events exposed through `agent`. All other
 * events stay on the microkernel emitters.
 * It sequences calls across microkernels in the right order.
 * Consumers interact with microkernels directly for domain operations.
 *
 * @example
 * ```ts
 * const connector = new WebSocketConnector({ url: 'wss://api.example.com/ws' });
 * const orchestrator = new Orchestrator(connector, { debug: true });
 *
 * await orchestrator.connect();
 * const response = await orchestrator.processIntent('show me sales data');
 *
 * // Listen for events via microkernels directly:
 * orchestrator.requestCoordinator.events.on('processing_completed', (e) => { ... });
 * orchestrator.chartManager.setDimensions({ columns: 10, rows: 6 });
 * ```
 *
 * @throws If `options.initialLayout` is not a tiling layout (a grid layout
 * only repositions instances that already exist, and none do at
 * construction).
 * @throws If `options.initialLayout` is present and `options.layoutMode` is
 * `'grid'` — the seed's type and the mode must agree.
 * @throws If `options.initialLayout` declares the same `instanceId` twice.
 * @throws If an `options.initialLayout` tree contains a split token whose
 * weight suffix is malformed — anything an engine response would have
 * repaired, such as `"V:1,5000"` or `"V:01,1"`. A seed is rejected rather
 * than repaired: the lenient-LLM / strict-developer asymmetry means the
 * author is told, instead of being handed geometry they did not write.
 * @throws If an `options.initialLayout` tree names the same instance in two
 * leaves. An instance renders as exactly one tile; weight the split token
 * instead of repeating the leaf.
 * @throws If an `options.initialLayout` tree leaf is not declared in its
 * `instances`, or a declared instance is referenced by no tree leaf.
 * @throws If an `options.initialLayout` instance names a vessel that is not
 * registered via `options.vessels`, or a variant that vessel does not
 * declare.
 */
export class Orchestrator {
  /** Optional diagnostic observation, isolated from application operations. */
  readonly diagnostics: DiagnosticChannel;
  #connector: EngineConnector;
  // Not `readonly`: a setter replaces this object rather than writing through
  // it, so every field can stay `readonly` and the compiler rejects the
  // second, unguarded write path a mutable field would leave open.
  #config: ReturnType<typeof resolveOrchestratorOptions>;
  readonly #logger: Logger;

  // Composed microkernels
  readonly #connectionManager: ConnectionManager;
  readonly #commandProcessor: CommandProcessor;
  readonly #updateCoordinator: UpdateCoordinator;
  readonly #vesselManager: VesselManager;
  readonly #chartManager: ChartManager;
  readonly #requestCoordinator: RequestCoordinator;
  readonly #agentConversation: AgentConversation;
  readonly #agentRuns: AgentRunTracker;
  readonly #agentHistory: AgentHistoryTracker;
  readonly #agent: OrchestratorAgent;

  readonly #intentScheduler: IntentScheduler;
  readonly #requestOutcomes: RequestOutcomeRecorder;
  #automaticPending = false;
  // Once an immediate response is delivered, new waiters belong to buffered work.
  #immediateResponseDelivered = false;
  #localActions = 0;
  #isDisposed = false;
  #pendingDisconnects = 0;
  #unsubscribers: (() => void)[] = [];
  // Held apart from #unsubscribers: a connector swap must detach this one
  // subscription without touching the three that belong to internal
  // microkernels and outlive any connector.
  #unsubPush: (() => void) | null = null;
  #connectorEpoch = 0;
  #applicationAcknowledgment: ApplicationAcknowledgment;
  // Vessel mutations invoked while disconnected/reconnecting are held here
  // instead of flushed into a closed connector; replayed once
  // 'connection_status_changed' reports 'connected' (mirrors ChartManager's
  // pendingResize pattern).
  #pendingMutations: VesselMutationReason[] = [];
  #optionOmissionWarned = false;

  constructor(connector: EngineConnector, options: OrchestratorOptions = {}) {
    this.#connector = connector;
    this.#config = resolveOrchestratorOptions(options);
    this.#applicationAcknowledgment = new ApplicationAcknowledgment(
      this.#config.applicationAcknowledgmentTimeoutMs,
    );
    this.diagnostics = new DiagnosticChannel(this.#config.sessionId);
    this.#logger = new Logger(this.#config.debug, 'Orchestrator');
    this.#requestOutcomes = new RequestOutcomeRecorder(this.#logger);
    this.#intentScheduler = new IntentScheduler(options.intentQueue ?? {}, {
      ready: () =>
        !this.#applicationAcknowledgment.error &&
        this.#localActions === 0 &&
        this.#commandProcessor.store.state.status === 'idle' &&
        this.#commandProcessor.queueLength === 0,
      run: (intent, live, ticketId) =>
        this.#runQueuedIntent(intent, live, ticketId),
      onAdmit: (ticket, intent) => this.#requestOutcomes.admit(ticket, intent),
      onActiveDeadline: () =>
        this.#requestCoordinator.resolveFlushPromises(null),
      automatic: () => {
        if (
          !this.#automaticPending ||
          !ChartDimensionsSchema.safeParse(this.#chartManager.getDimensions())
            .success
        )
          return;
        this.#automaticPending = false;
        void this.flushUpdates().catch((error) => {
          this.#logger.error('Automatic flush failed', error);
        });
      },
    });

    const { initialLayout } = options;
    // Rejected before any microkernel exists: the static type says
    // TilingLayout, but nothing stops an untyped (JS) caller, or an `as`
    // escape hatch, from handing us a non-tiling layout at runtime. A grid
    // layout can only reposition instances that already exist — none do at
    // construction — so applying one would drop every position (one
    // console.warn each, from applyGridLayout) while still writing the now
    // instance-less layout into the store.
    if (initialLayout && initialLayout.type !== 'tiling') {
      if (initialLayout.type !== 'grid') {
        throw new Error(
          `initialLayout.type must be "tiling", received "${initialLayout.type}".`,
        );
      }
      // Under layoutMode: 'grid' the generic "seed with a tiling layout"
      // advice walks the caller straight into the mismatch throw below, so
      // the remediation tracks the resolved mode.
      const gridModeAdvice =
        this.#config.layoutMode === 'grid'
          ? ` There is no way to seed a first screen under layoutMode: 'grid' — drop initialLayout or switch to layoutMode: 'tiling'.`
          : '';
      throw new Error(
        `initialLayout cannot be a grid layout: a grid layout only repositions instances that already exist, and none exist yet at construction. Seed with a tiling layout instead.${gridModeAdvice}`,
      );
    }
    // Rejected up front, but for a different reason than the layout-type
    // guard above: this is not a wedge, it is a silent discard.
    // buildChartRequest resynthesizes a fresh, empty layout of
    // `layoutMode`'s own type whenever the stored layout's type disagrees
    // with it — so a mismatched seed would apply, then have its arranged
    // tree thrown away on the very first request.
    //
    // Fatal here even though invalid `vessels` below are only reported, and
    // even though setLayoutMode tolerates the same disagreement at runtime,
    // because neither case is this one:
    //   - `vessels` is a collection; skipping one entry costs that vessel
    //     and keeps the rest. `initialLayout` is a single whole value with
    //     no partial application, so non-fatal would mean dropping the
    //     entire feature the caller asked for, with nothing in the return
    //     surface to notice it in.
    //   - setLayoutMode tolerates the disagreement because there the layout
    //     was arranged under the mode in force at the time, and resynthesis
    //     is the deliberate cost of a later mode change. At construction
    //     there is no prior valid state — the seed was never coherent with
    //     the mode it shipped alongside.
    if (initialLayout && initialLayout.type !== this.#config.layoutMode) {
      const layoutType = initialLayout.type;
      throw new Error(
        `initialLayout.type is "${layoutType}" but layoutMode is "${this.#config.layoutMode}". Pass an initialLayout of type "${this.#config.layoutMode}", or construct with layoutMode: "${layoutType}".`,
      );
    }

    // Create microkernels
    this.#connectionManager = new ConnectionManager(connector, {
      debug: this.#config.debug,
      sessionId: this.#config.sessionId,
      ...this.#config.connection,
    });
    this.#commandProcessor = new CommandProcessor({
      debug: this.#config.debug,
      defaultActionWaitTimeoutMs: this.#config.readyTimeoutMs,
      // Read lazily, so the VesselManager assigned below is in place by the
      // first Action.
      resolveVessel: (vesselId) => this.#vesselManager.get(vesselId),
    });
    this.#updateCoordinator = new UpdateCoordinator({
      debounceDelayMs: this.#config.debounceDelayMs,
      maxWaitMs: this.#config.maxWaitMs,
      debug: this.#config.debug,
    });
    this.#vesselManager = new VesselManager({
      debug: this.#config.debug,
    });
    // Registered before `initialLayout` is validated below, so a seed can
    // reference these vessels — the registry starts out empty otherwise.
    const invalidVesselIssues = new Map<string, string>();
    if (options.vessels) {
      for (const vessel of options.vessels) {
        const result = this.#vesselManager.registerVessel(vessel);
        if (!result.valid) {
          invalidVesselIssues.set(
            vessel.id,
            result.issues.map((issue) => issue.message).join('; '),
          );
        }
      }
    }
    this.#chartManager = new ChartManager({
      debug: this.#config.debug,
    });
    this.#requestCoordinator = new RequestCoordinator(connector, {
      debug: this.#config.debug,
    });

    // Validated ahead of #setupSubscriptions(): that call installs a push
    // subscription on the caller-supplied connector (see #attachPushSubscription),
    // which outlives this constructor even if it throws. Every throwing check
    // must run before it, or a rejected construction leaves that subscription
    // attached to a connector whose Orchestrator never came into being.
    //
    // The seed-to-registry reference resolves at runtime because it cannot
    // resolve at compile time: `vesselId` / `variant` are opaque protocol
    // brands, so no literal-type inference from the `vessels` array can
    // reach them, and `VesselDefinition.id` is plain `string` on the other
    // side of the join.
    if (initialLayout) {
      validateTilingSeedInvariants(initialLayout);
      for (const instance of initialLayout.instances) {
        const vessel = this.#vesselManager.get(instance.vesselId);
        if (!vessel) {
          const failureReason = invalidVesselIssues.get(instance.vesselId);
          throw new Error(
            failureReason
              ? `initialLayout seeds instance "${instance.instanceId}" with vessel "${instance.vesselId}", which failed vessel validation: ${failureReason}.`
              : `initialLayout seeds instance "${instance.instanceId}" with vessel "${instance.vesselId}", which is not registered. Register it via the "vessels" option before construction.`,
          );
        }
        if (!Object.hasOwn(vessel.variants, instance.variant)) {
          throw new Error(
            `initialLayout seeds instance "${instance.instanceId}" with variant "${instance.variant}", which vessel "${instance.vesselId}" does not declare.`,
          );
        }
      }
    }

    // setLayout writes straight into the store with no registry check of its
    // own; the validation above already guaranteed every seeded instance
    // resolves, so this cannot fail. Applied before #setupSubscriptions()
    // attaches a push subscription: the `PushConnector` interface makes no
    // ordering promise, so the seed goes first to stay a proposal a
    // replayed response can overwrite.
    if (initialLayout) {
      this.#commandProcessor.setLayout(initialLayout);
    }

    this.#agentConversation = new AgentConversation({
      currentConnector: () => this.#connector,
      buildChart: () => this.#buildChart([]),
      dispatchChange: (response) => this.#dispatchAgentChange(response),
      captureFence: (subject) => this.#captureFence(subject),
      logger: this.#logger,
      agentRunStaleTimeoutMs: this.#config.agentRunStaleTimeoutMs,
      diagnostics: this.diagnostics,
      now: () => performance.now(),
      receiveHistory: (entry) => this.#agentHistory.receive(entry),
    });
    this.#agentRuns = new AgentRunTracker(
      this.#agentConversation.events,
      this.#logger,
    );
    this.#agentHistory = new AgentHistoryTracker(
      () => this.#connector.getHistory(this.#config.sessionId),
      this.#logger,
    );
    this.#agent = Object.freeze({
      events: this.#agentConversation.events,
      runs: this.#agentRuns.store,
      history: this.#agentHistory.store,
    });

    this.#setupSubscriptions();
    this.#setupDiagnostics();
  }

  // ==========================================================================
  // Microkernel accessors
  // ==========================================================================

  get connectionManager(): ConnectionManager {
    return this.#connectionManager;
  }

  get commandProcessor(): CommandProcessor {
    return this.#commandProcessor;
  }

  get vesselManager(): VesselManager {
    return this.#vesselManager;
  }

  get chartManager(): ChartManager {
    return this.#chartManager;
  }

  get requestCoordinator(): RequestCoordinator {
    return this.#requestCoordinator;
  }

  /**
   * The Agent Session conversation carried by the current connector.
   *
   * `runs` holds the Agent Run state of every input sent through
   * {@link sendMessage}, capped at the 20 latest inputs. It is folded from the
   * same events, so it never misses one that arrived before a component
   * subscribed. Events for inputs not sent through {@link sendMessage} are
   * ignored by the store. An error thrown by a store subscriber is logged and
   * affects neither the send nor the settlement of any `result`.
   *
   * `history` holds the conversation of this Orchestrator's session in the
   * shape {@link getHistory} returns, with a load `status`. It reads the
   * history once the connection is connected and the store has a
   * subscriber, reads it again on every reconnect and clears it when
   * {@link setConnector} replaces the connector. Between reads it applies the
   * entries the agent pushes as its transcript grows, so a turn shows its
   * user input as soon as the Agent Run starts and its reply as it streams.
   * Pushed entries do not appear on `events`. A failed read keeps the
   * entries it had and reports `status: 'error'`.
   *
   * `events` delivers the raw events. Every payload is the protocol object
   * the agent sent, unchanged,
   * except `accepted`, `ui_change`, `terminal_unconfirmed` and `conversation_lost`, which the
   * Orchestrator builds itself.
   *
   * - `accepted`: the agent accepts an input. It carries the `inputId` that
   *   {@link sendMessage} returned, the `runId` of the Agent Run that handles
   *   it, which is `null` for the `noise` disposition, and the agent's `ack`.
   * - `ui_change`: the Orchestrator finished applying a UI change the agent
   *   sent. It carries the `runId`, the `changeId` and the outcome of each
   *   Action, the same outcomes the `ui_applied` acknowledgement carries.
   * - `placeholder`: the agent sends text to show while it works on an input.
   * - `message`: the agent streams part of a conversational reply.
   * - `finished`: an Agent Run ends, whatever the reason.
   * - `terminal_unconfirmed`: the terminal did not confirm the outcome of
   *   the named run. Late local Action evidence does not reopen that run.
   * - `error`: the agent reports a failure that is not an Agent Run's own
   *   ending, such as an admission rejection. It carries the `inputId` when
   *   the failure relates to an input. It also reports a failed loop-driven UI
   *   change of an Agent Run, named by `runId` and `changeId`, which can
   *   arrive mid-run or after that run's `finished`.
   * - `conversation_lost`: the conversation can no longer continue. Fires once
   *   when the transport closes, cleanly or not, or when {@link setConnector}
   *   replaces the connector, and only while a conversation exists, meaning at
   *   least one input was sent or one agent event arrived since the last loss.
   *   Also fires with reason `stale_run` when an input or Agent Run stays
   *   silent for the `agentRunStaleTimeoutMs` window, naming the `runId`, or
   *   the `inputId` when no run was accepted yet. Time the client spends
   *   applying a UI change does not count as silence. Events that arrive for
   *   that run afterwards are still delivered here, but the stale loss starts
   *   a new session, so a `ui_applied` for a change still being applied is
   *   dropped. After the other reasons no further events arrive.
   *
   * UI changes the agent sends are applied and acknowledged internally, and a
   * `ui_change` event reports each one after it was applied, whether or not
   * its acknowledgement could be sent. A change still applying when the
   * conversation is lost to `disconnected` or `connector_replaced` is applied
   * but reports no `ui_change`. Listeners cannot alter the apply or the
   * acknowledgement. Subscribing to `events` after {@link dispose} throws.
   * {@link dispose} reports `conversation_lost` with reason `disconnected`
   * first, so pending results settle.
   *
   * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
   */
  get agent(): OrchestratorAgent {
    return this.#agent;
  }

  // ==========================================================================
  // Configuration
  // ==========================================================================

  getConfig(): ResolvedOrchestratorOptions {
    return this.#config;
  }

  getViewState(): OrchestratorViewState {
    return {
      isProcessing: this.#requestCoordinator.isProcessing,
      isConnected:
        this.#connectionManager.store.state.connectionStatus === 'connected',
      sessionId: this.#config.sessionId,
      layoutMode: this.#config.layoutMode,
    };
  }

  /** Structural-only UI snapshot for grounding + `get_ui_state` pulls. */
  getStructuralSnapshot(): UIStructuralSnapshot {
    return readStructuralSnapshot(this);
  }

  /**
   * Change the layout mode for subsequent engine requests.
   *
   * The mode is read fresh on every request and view-state read — it is
   * never captured at construction — so this takes effect on the next
   * request with no rebuild and no session teardown. The client does not
   * lay anything out itself; the mode is forwarded to the engine, which
   * decides.
   *
   * This does not touch the stored layout. If the stored layout's own
   * `type` no longer agrees with `mode`, `buildChartRequest` resynthesizes
   * a fresh, empty layout of the requested type at request-build time
   * instead of forwarding the stale one — see the comment there for why
   * that has to happen at build time rather than here. That resynthesis
   * costs the arranged board, so this warns when it commits to it: the
   * same combination the constructor rejects outright is merely lossy
   * here, and the loss is otherwise invisible.
   */
  setLayoutMode(mode: LayoutMode): void {
    if (this.#isDisposed) {
      this.#logger.warn('setLayoutMode called after dispose; ignoring');
      return;
    }
    const stored = this.#commandProcessor.store.state.layout;
    if (stored && stored.type !== mode) {
      this.#logger.warn(
        `setLayoutMode("${mode}") leaves a stored "${stored.type}" layout that can no longer be sent: the next chart request carries a fresh, empty "${mode}" layout instead, discarding the arranged board.`,
      );
    }
    this.#config = { ...this.#config, layoutMode: mode };
  }

  /** Capability catalog (vessels, variants, actions) for `get_capabilities` pulls. */
  getCapabilitySnapshot(): CapabilitySnapshot {
    const { snapshot, optionOmissions } = readCapabilitySnapshot(
      this.#vesselManager.getAll(),
    );
    this.#reportOptionOmissions(optionOmissions);
    return snapshot;
  }

  /**
   * Subscribe to the render-settled signal.
   *
   * Fires whenever the CommandProcessor's command queue drains back to
   * idle — the moment a batch of layout + action commands has fully
   * applied. Both settle sources required by grounding reach this
   * transition: an engine response dispatched via `processIntent` /
   * `flushUpdates` (`set_layout` + `execute_actions` as one atomic batch),
   * and direct manipulation (a user click / variant change, which reaches
   * the processor through `commandProcessor.executeActions()` the same way
   * a React `executeAction` call does). Neither path bypasses the queue, so
   * a single subscription to the queue-idle transition grounds both.
   *
   * This is the grounding-push trigger only — it is NOT how speak-after-render
   * is sequenced. That flow awaits a specific intent's own
   * `commandProcessor.waitForIdle()` after `processIntent` resolves, so it
   * correlates to that intent's response rather than racing this global signal.
   *
   * May fire more than once per logical settle (each queue-drain-to-idle
   * transition invokes it); downstream consumers that only want the latest
   * state should debounce.
   */
  onSettled(cb: () => void): Unsubscribe {
    const isIdle = () =>
      this.#commandProcessor.store.state.status === 'idle' &&
      this.#commandProcessor.queueLength === 0;

    let wasIdle = isIdle();
    const subscription = this.#commandProcessor.store.subscribe(() => {
      const idleNow = isIdle();
      if (idleNow && !wasIdle) {
        cb();
      }
      wasIdle = idleNow;
    });

    return () => subscription.unsubscribe();
  }

  // ==========================================================================
  // Request lifecycle (sequencing only — no state)
  // ==========================================================================

  /**
   * Send a user intent to the engine and apply the response it plans.
   *
   * Any updates buffered by the UpdateCoordinator ride along in the same
   * request, so an intent typed right after a resize or a vessel mutation
   * asks the engine to plan against what the board actually looks like. The
   * response is dispatched as one atomic batch — layout first, then actions
   * — before the legacy response/flush promises resolve. These promises do not
   * certify action success. Use {@link enqueueIntent} for exact-batch outcomes.
   * On native dispatch, await the response's `agentResult` for the correlated
   * terminal. Aggregate goal failure can accompany a confirmed application.
   *
   * Single-flight includes response application and active local commands, not
   * just network time. Older accepted users also take priority. This rejects
   * with {@link RequestInFlightError} rather than queueing, and its admission
   * lock remains held through command settlement after this promise resolves.
   *
   * REJECTS WITH:
   * - `RequestInFlightError` — a request is already in flight; retry when
   *   the shared scheduler and command processor become idle.
   * - `ConnectorSupersededError` — a concurrent {@link setConnector} replaced
   *   the connector while this request was in flight. The response was
   *   deliberately never applied locally. Server-side effects may be uncertain;
   *   do not automatically retry.
   * - the transport's own error — either an ordinary send failure, or the
   *   failure a swap itself caused when the outgoing connector was
   *   disconnected out from under this request. Both shapes mean the intent
   *   may have effects; do not automatically retry uncertain work.
   * - `Error('Orchestrator is disposed')` — called after {@link dispose}.
   * - the acknowledgment error — a previous application acknowledgment failed
   *   or expired. Install a different connector before planning again; never
   *   automatically replay the uncertain intent.
   *
   * INVARIANTS:
   * - Whenever a fenced outcome discards the response, the updates that rode
   *   along are requeued for the next flush — but the intent itself is not.
   *   Re-issuing it is the caller's call to make.
   * - A response that arrives after {@link dispose} still resolves here: the
   *   request was legitimately issued, it simply is never dispatched into a
   *   torn-down CommandProcessor.
   */
  async processIntent(intent: string): Promise<IntentResponse> {
    if (this.#isDisposed) {
      throw new Error('Orchestrator is disposed');
    }
    if (this.#applicationAcknowledgment.error)
      throw this.#applicationAcknowledgment.error;
    if (!this.#intentScheduler.acquire()) {
      throw new RequestInFlightError();
    }
    const epoch = this.#connectorEpoch;
    let applying = false;
    try {
      const pendingUpdates = this.#updateCoordinator.takeCoalesced();
      this.#automaticPending = false;
      const updates: UpdateReason[] = [
        ...pendingUpdates,
        { type: 'user_intent', intent },
      ];

      this.#logger.info(
        `Processing intent with ${updates.length} batched updates`,
      );

      const request = this.#newRequest(updates);
      const isFenced = this.#captureFence(`Response ${request.id}`);
      // Recovery replays `pendingUpdates`, NOT `updates` — the synthetic
      // `user_intent` reason this call appended is the caller's to re-issue,
      // and replaying it would re-ask the engine for an intent nobody repeated.
      const outcome = await this.#sendFenced(request, pendingUpdates);
      // A fenced rejection keeps its original identity so consumers matching on
      // the transport error still see it.
      if (outcome.kind === 'rejected') throw outcome.error;
      if (outcome.kind === 'stale') {
        // Disposal is teardown, not failure: the request was legitimately issued
        // under a connector that still speaks for this session, so the caller
        // keeps its response — it simply is never dispatched into a torn-down
        // CommandProcessor. A swap is the opposite: the response describes a
        // board this Orchestrator never moved, and returning it would be
        // indistinguishable from an applied one.
        if (outcome.reason === 'superseded')
          throw new ConnectorSupersededError();
        return outcome.response;
      }
      this.#intentScheduler.applying();
      const reason = isFenced('application notification completed');
      if (reason) {
        this.#discardResponse(request.id, reason, outcome.response);
        this.#recoverFencedRequest(pendingUpdates);
        if (reason === 'superseded') throw new ConnectorSupersededError();
        return outcome.response;
      }
      const acknowledgment = this.#applicationAcknowledgment;
      const hasHook = this.#connector.applicationSettled !== undefined;
      const settlement = this.#dispatchSettledResponse(
        outcome.response,
        request.id,
      );
      applying = true;
      this.#immediateResponseDelivered = true;
      const resolveJoined =
        hasHook && !isFenced()
          ? this.#requestCoordinator.takeFlushResolvers()
          : undefined;
      const cancelJoined = () => resolveJoined?.(null);
      if (resolveJoined) {
        if (acknowledgment.signal.aborted) cancelJoined();
        else
          acknowledgment.signal.addEventListener('abort', cancelJoined, {
            once: true,
          });
      }
      void settlement.finally(() => {
        acknowledgment.signal.removeEventListener('abort', cancelJoined);
        resolveJoined?.(
          acknowledgment.error || isFenced() ? null : outcome.response,
        );
        this.#immediateResponseDelivered = false;
        this.#intentScheduler.release();
      });
      if (!hasHook && !isFenced())
        this.#requestCoordinator.resolveFlushPromises(outcome.response);
      return outcome.response;
    } catch (error) {
      if (!this.#isDisposed && epoch === this.#connectorEpoch)
        this.#requestCoordinator.rejectFlushPromises(toError(error));
      throw error;
    } finally {
      if (!applying) this.#intentScheduler.release();
    }
  }

  /**
   * Send a message the user typed or said to the agent, with a Chart snapshot
   * of the board as it stands now.
   *
   * Returns at once with the message's `inputId` and a `result` promise. The
   * input appears in `agent.runs` as `pending` right before the frame is
   * handed to the connector. The agent answers through {@link agent}, and UI
   * changes it plans are applied as they arrive, Layout first, then Actions.
   *
   * `result` settles exactly once and never rejects. It carries the input's
   * Agent Run state at the moment it settled, which later events may still
   * change in `agent.runs`:
   * - `finished`, `ignored` or `failed`: the agent handled the input.
   * - `lost`: the outcome is unknown and the agent may have acted, so do not
   *   automatically resend it. Any `conversation_lost` settles every open
   *   input, and `send_failed` reports that the transport refused the frame.
   * - `not_submitted`: the message never left the client, because the
   *   Orchestrator is disposed or not connected, or the connector cannot carry
   *   agent inputs, as with `HttpConnector`.
   * An acknowledged UI-only run can include its own detached structural screen
   * under `outcome.settledScreen`. Later changes do not update that snapshot.
   *
   * INVARIANTS:
   * - Never throws and never reports busy. It does not wait for an intent, a
   *   flush, or command application.
   * - Does not touch updates buffered for the next engine request. They stay
   *   queued for {@link processIntent} or {@link flushUpdates}.
   * - The returned `inputId` is the one the agent's `placeholder`,
   *   `accepted` and `error` events for this message carry.
   * - Tracks `result` independently of the store's cap, so it settles even
   *   after newer inputs evicted the run from `agent.runs`.
   * - Starts the `agentRunStaleTimeoutMs` silence window for the message.
   *   If the agent neither accepts nor answers it in time, or the accepted
   *   Agent Run goes silent before `finished`, {@link agent} emits
   *   `conversation_lost` with reason `stale_run`. Pass `Infinity` for the
   *   option to disable this.
   *
   * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
   */
  sendMessage(
    text: string,
    options?: SendMessageOptions,
  ): AgentMessageSubmission {
    const inputId = MessageId();
    const result = this.#agentRuns.track(inputId);
    const notSubmitted = (message: string): AgentMessageSubmission => {
      this.#agentRuns.notSubmitted(inputId, { message });
      return { inputId, result };
    };
    if (this.#isDisposed) return notSubmitted('Orchestrator is disposed');
    if (
      this.#pendingDisconnects > 0 ||
      this.#connectionManager.store.state.connectionStatus !== 'connected'
    ) {
      return notSubmitted('Orchestrator is not connected');
    }
    void this.#agentConversation
      .sendMessage(inputId, text, options, () =>
        this.#agentRuns.sending(inputId),
      )
      .then((outcome) => {
        if (outcome.status === 'not_sent')
          this.#agentRuns.notSubmitted(inputId, {
            message: outcome.error.message,
          });
        else if (outcome.status === 'failed')
          this.#agentRuns.sendFailed(inputId);
      });
    return { inputId, result };
  }

  /** Shared admission state; network telemetry alone does not imply readiness. */
  get intentScheduler(): IntentSchedulerView {
    return this.#intentScheduler;
  }

  /**
   * Per-request outcomes for submitted intents, keyed by ticket id. Each
   * outcome describes only its own request's settled response batch, so
   * Actions invoked directly by the application never appear in it.
   */
  get requestOutcomes(): RequestOutcomeView {
    return this.#requestOutcomes;
  }

  /**
   * Accept into the bounded FIFO synchronously. Request snapshots are built at
   * dispatch, after earlier response application settles. Operational failures
   * resolve the ticket result; unknown outcomes must not be automatically retried.
   * Throws only for a scope belonging to another Orchestrator.
   */
  enqueueIntent(
    intent: string,
    options?: EnqueueIntentOptions,
  ): IntentSubmission {
    return this.#intentScheduler.enqueue(intent, options);
  }

  /** Create a lifetime that retires only its pending intents, never active work. */
  createIntentScope(): IntentScope {
    return this.#intentScheduler.createScope();
  }

  async #runQueuedIntent(
    intent: string,
    live: () => boolean,
    ticketId: string,
  ): Promise<IntentResult> {
    const epoch = this.#connectorEpoch;
    if (!live())
      return {
        status: 'unknown',
        error: new Error('Intent retired before dispatch'),
      };
    const pendingUpdates = this.#updateCoordinator.takeCoalesced();
    this.#automaticPending = false;
    let requestId: MessageId | undefined;
    let received: MaelstromResponse | undefined;
    try {
      const request = this.#newRequest([
        ...pendingUpdates,
        { type: 'user_intent', intent },
      ]);
      requestId = request.id;
      const isFenced = this.#captureFence(`Response ${request.id}`);
      let outcome: FencedSend;
      try {
        outcome = await this.#sendFenced(request, pendingUpdates);
      } catch (error) {
        if (
          error instanceof WireEngineError &&
          error.agentOutcome?.type === 'refused' &&
          error.agentOutcome.inputId === request.id
        ) {
          if (live() && !isFenced())
            this.#requestCoordinator.rejectFlushPromises(error);
          return { status: 'failed', error, agentOutcome: error.agentOutcome };
        }
        throw error;
      }
      if (outcome.kind !== 'rejected') received = outcome.response;
      if (outcome.kind !== 'ok' || !live()) {
        if (outcome.kind === 'ok') {
          this.#discardResponse(request.id, 'retired', outcome.response);
          this.#recoverFencedRequest(pendingUpdates);
        }
        const error =
          outcome.kind === 'rejected'
            ? outcome.error
            : new Error('Intent response fenced');
        return {
          status: 'unknown',
          error,
          ...nativeOutcome(error, requestId, received),
        };
      }
      this.#intentScheduler.applying();
      const reason = isFenced('application notification completed');
      if (reason || !live()) {
        this.#discardResponse(
          request.id,
          reason ?? 'retired',
          outcome.response,
        );
        this.#recoverFencedRequest(pendingUpdates);
        const error = new Error('Intent response fenced');
        return {
          status: 'unknown',
          error,
          ...nativeOutcome(error, requestId, received),
        };
      }
      this.#requestOutcomes.planned(ticketId, outcome.response.executionPlan);
      const plannedReason = isFenced('request outcome notification completed');
      if (plannedReason || !live()) {
        this.#discardResponse(
          request.id,
          plannedReason ?? 'retired',
          outcome.response,
        );
        this.#recoverFencedRequest(pendingUpdates);
        const error = new Error('Intent response fenced');
        return {
          status: 'unknown',
          error,
          ...nativeOutcome(error, requestId, received),
        };
      }
      const settlement = await this.#dispatchSettledResponse(
        outcome.response,
        request.id,
        'request',
        (result) => this.#requestOutcomes.settled(ticketId, result.actions),
      );
      if (
        live() &&
        !isFenced('application acknowledgment completed') &&
        !this.#applicationAcknowledgment.error
      )
        this.#requestCoordinator.resolveFlushPromises(outcome.response);
      if (settlement.status === 'applied')
        return { status: 'applied', response: outcome.response };
      return {
        ...settlement,
        ...nativeOutcome(settlement.error, requestId, received),
      };
    } catch (error) {
      const failure = toError(error);
      if (live() && !this.#isDisposed && epoch === this.#connectorEpoch)
        this.#requestCoordinator.rejectFlushPromises(failure);
      return {
        status: 'unknown',
        error: failure,
        ...nativeOutcome(failure, requestId, received),
      };
    }
  }

  scheduleUpdate(reason: ChartResizeReason | VesselMutationReason): void {
    this.#updateCoordinator.schedule(reason);
  }

  /**
   * Send whatever the UpdateCoordinator has buffered now, instead of waiting
   * for its debounce to fire, and apply the response the same way
   * {@link processIntent} does.
   *
   * Use it when something must reach the engine at a known moment — a test, a
   * teardown, a UI gesture that should not sit out the debounce window. If a
   * request is already in flight this coalesces with it rather than sending a
   * second one: the buffered updates are put back and the returned promise
   * settles with that request's outcome. After an immediate intent has delivered
   * its response, new flushes wait for the next engine turn even if that intent's
   * actions are still settling.
   *
   * RESOLVES `null` — deliberately the same value for every "nothing landed"
   * case, because none of them is a failure the caller can act on:
   * - the Orchestrator is disposed;
   * - the current or an earlier application acknowledgment failed or expired;
   * - nothing was buffered;
   * - the Chart has no usable dimensions yet; buffered updates wait for recovery;
   * - disconnect removed buffered work waiting for a future engine turn;
   * - a concurrent {@link setConnector} superseded the response, which was
   *   therefore never applied (the updates are requeued for the next flush);
   * - the send itself failed *because* of that swap — the transport error is
   *   swallowed rather than thrown, and logged at warn with the epoch that
   *   fenced it, which is the only thing distinguishing it from a request
   *   that was never sent.
   *
   * REJECTS with the transport's error when a send fails under the current
   * connector — an ordinary failure, not a fenced one, is never swallowed.
   */
  async flushUpdates(): Promise<MaelstromResponse | null> {
    if (this.#isDisposed || this.#applicationAcknowledgment.error) return null;

    if (!this.#updateCoordinator.hasPending()) return null;
    if (
      !ChartDimensionsSchema.safeParse(this.#chartManager.getDimensions())
        .success
    ) {
      this.#automaticPending = true;
      return null;
    }
    if (!this.#intentScheduler.acquire()) {
      this.#automaticPending = true;
      this.#intentScheduler.wake();
      return this.#requestCoordinator.queueFlush();
    }
    this.#automaticPending = false;
    const epoch = this.#connectorEpoch;
    const updates = this.#updateCoordinator.takeCoalesced();
    try {
      const request = this.#newRequest(updates);
      const isFenced = this.#captureFence(`Response ${request.id}`);
      const outcome = await this.#sendFenced(request, updates);
      if (outcome.kind !== 'ok') return null;
      this.#intentScheduler.applying();
      const reason = isFenced('application notification completed');
      if (reason) {
        this.#discardResponse(request.id, reason, outcome.response);
        this.#recoverFencedRequest(updates);
        return null;
      }
      try {
        await this.#dispatchSettledResponse(outcome.response, request.id);
      } catch (error) {
        this.#logger.error('Timer-flush dispatch failed', error);
        throw error;
      }
      if (
        isFenced('application acknowledgment completed') ||
        this.#applicationAcknowledgment.error
      )
        return null;
      this.#requestCoordinator.resolveFlushPromises(outcome.response);
      return outcome.response;
    } catch (error) {
      if (!this.#isDisposed && epoch === this.#connectorEpoch)
        this.#requestCoordinator.rejectFlushPromises(toError(error));
      throw error;
    } finally {
      this.#intentScheduler.release();
    }
  }

  // ==========================================================================
  // Local action invocation
  // ==========================================================================

  /**
   * Invoke a vessel action locally — the client-authoritative path for actions
   * a user triggers directly in the UI (e.g. a button click), as opposed to
   * actions the engine returns in an execution plan.
   *
   * WHAT it does, in order:
   * 1. Validates that `instanceId` exists and that `action` is declared on the
   *    instance's **current** variant. If either check fails it logs a warning
   *    and no-ops — it never throws, so it is safe to call straight from a
   *    render callback.
   * 2. If the action declares a `transitionsTo` variant that exists on the
   *    vessel, it updates the store's variant **synchronously, before the
   *    runner runs** — the store is authoritative and the UI reflects the new
   *    variant immediately (no optimistic-override-then-rollback dance).
   * 3. Runs the action's registered runner through the same CommandProcessor /
   *    ActionManager machinery as engine-plan actions (runner-readiness wait,
   *    execution timeout, `action_error` emission).
   * 4. If the runner fails (error result, throw, or timeout), reverts the
   *    variant — but only if the store variant is still the one this call set,
   *    so a newer transition or an engine layout that landed in between wins.
   *    An action that does not run at all, because no runner registered or
   *    the runner has no handler for it, reverts the same way unless it is
   *    declared effect `'none'`, which needs no handler.
   * 5. When (and only when) a transition actually happened in step 2, schedules
   *    a `vessel_mutation` update so the engine can re-plan layout. Bursts are
   *    coalesced by the UpdateCoordinator's debounce.
   *
   * WHY: vessels declare their own state machines, so a locally-invoked action
   * with a `transitionsTo` is a fact the client already knows — applying it
   * locally makes the client the authority instead of waiting on an engine
   * round-trip.
   *
   * INVARIANTS:
   * - Never throws; invalid input warns and no-ops.
   * - The variant transition is applied before the runner is awaited.
   * - A revert never clobbers a variant a later write already changed.
   * - Only an action declared effect `'none'` keeps its transition without a
   *   handler.
   * - No `transitionsTo`, or no effective variant change → no engine update.
   *
   * @param instanceId - The instance to act on; must exist in the store.
   * @param action - The action name; must be declared on the current variant.
   * @param params - Optional parameter object passed to the runner verbatim.
   *
   * @example
   * ```ts
   * // In a vessel's render callback:
   * <button onClick={() => orchestrator.invokeAction(instanceId, 'expand')}>
   *   Expand
   * </button>
   * ```
   */
  invokeAction(
    instanceId: InstanceId,
    action: ActionName,
    params?: Record<string, unknown>,
  ): void {
    if (this.#isDisposed) {
      this.#logger.warn('invokeAction called after dispose; ignoring');
      return;
    }

    const instance =
      this.#commandProcessor.store.state.instances.get(instanceId);
    if (!instance) {
      this.#logger.warn(`invokeAction: unknown instance "${instanceId}"`);
      return;
    }

    const vessel = this.#vesselManager.get(instance.vesselId);
    if (!vessel) {
      this.#logger.warn(
        `invokeAction: no vessel definition for "${instance.vesselId}"`,
      );
      return;
    }

    const currentVariant = instance.variant;
    const actionDef = vessel.variants[currentVariant]?.actions.find(
      (a) => a.name === action,
    );
    if (!actionDef) {
      this.#logger.warn(
        `invokeAction: action "${action}" is not available on variant "${currentVariant}" of instance "${instanceId}"`,
      );
      return;
    }

    this.#localActions += 1;
    // Transition first: apply the declared variant change locally so the UI
    // updates before the (async) runner runs.
    let transition: { from: VariantName; to: VariantName } | null = null;
    const target = actionDef.transitionsTo;
    if (target !== undefined && target !== currentVariant) {
      if (!Object.hasOwn(vessel.variants, target)) {
        this.#logger.warn(
          `invokeAction: action "${action}" transitionsTo unknown variant "${target}"; running without transition`,
        );
      } else if (
        this.#commandProcessor.setVariantIfCurrent(
          instanceId,
          currentVariant,
          target,
        )
      ) {
        transition = { from: currentVariant, to: target };
        let paramsSuffix = '';
        if (params && Object.keys(params).length > 0) {
          try {
            // params are app-provided and unvalidated; cap the serialized
            // projection so a large value can't bloat the engine prompt.
            // (A validated/redacted projection is a separate concern.)
            const serialized = JSON.stringify(params);
            const MAX_PARAMS_CHARS = 200;
            paramsSuffix = ` with ${
              serialized.length > MAX_PARAMS_CHARS
                ? `${serialized.slice(0, MAX_PARAMS_CHARS)}…`
                : serialized
            }`;
          } catch {
            // params may be circular or contain a BigInt — fall back to no
            // suffix rather than let JSON.stringify throw and abort the
            // (already-applied) transition.
            paramsSuffix = '';
          }
        }
        this.#scheduleMutation({
          type: 'vessel_mutation',
          instanceId,
          changes: `user invoked "${action}"${paramsSuffix}: variant ${currentVariant} → ${target}`,
        });
      }
    }

    const execution: ActionExecution = { instanceId, action, params };
    const needsHandler = actionDef.effect !== 'none';
    void this.#runLocalAction(execution, transition, needsHandler).finally(
      () => {
        this.#localActions -= 1;
        this.#intentScheduler.wake();
      },
    );
  }

  // ==========================================================================
  // Connection lifecycle
  // ==========================================================================

  async connect(): Promise<void> {
    await this.#connectionManager.connect();
  }

  async disconnect(): Promise<void> {
    this.#pendingDisconnects++;
    try {
      await this.#disconnect();
    } finally {
      this.#pendingDisconnects--;
    }
  }

  async #disconnect(): Promise<void> {
    this.#intentScheduler.setConnected(false);
    this.#agentConversation.reportDisconnected();
    // Preserve unflushed vessel_mutations across the disconnect so a click that
    // hasn't reached the wire replays on reconnect instead of vanishing.
    // takeCoalesced() drains + clears the coordinator (buffer + timers) like
    // clear() did, but returns the pending updates so mutations can be retained.
    for (const update of this.#updateCoordinator.takeCoalesced()) {
      if (update.type === 'vessel_mutation')
        this.#pendingMutations.push(update);
    }
    // Preserve waiters only while the active turn still owes them an outcome.
    // Immediate application can remain locked after delivering that outcome.
    if (
      this.#intentScheduler.store.state.phase === 'idle' ||
      this.#immediateResponseDelivered
    ) {
      this.#requestCoordinator.resolveFlushPromises(null);
    }
    await this.#connectionManager.disconnect();
  }

  // ==========================================================================
  // Cross-cutting (needs config + connector)
  // ==========================================================================

  async addAssistantMessage(message: string): Promise<void> {
    this.#logger.info('Injecting assistant message');
    const assistantMessage: AssistantMessage = {
      id: MessageId(),
      message,
    };
    await this.#connector.addAssistantMessage(assistantMessage);
  }

  /**
   * Insert an assistant message into engine history and report whether the
   * engine stored it or recognized it as a duplicate.
   *
   * Used by greeting flows that must prove persistence before speech and must
   * not speak twice for one session: `'inserted'` means this call created the
   * record; `'deduped'` means an equal `id` already existed.
   *
   * Requires an active connector that implements
   * {@link AcknowledgedAssistantConnector}.
   *
   * @param args.id - Stable message id; identity for engine-side dedupe.
   * @param args.message - Exact assistant text to persist.
   * @throws If called after {@link dispose}.
   * @throws If the active connector lacks acknowledged-assistant support.
   * @throws Propagates connector transport, engine, close, and timeout failures.
   */
  async addAssistantMessageAcknowledged(args: {
    id: MessageId;
    message: string;
  }): Promise<AssistantMessageOutcome> {
    if (this.#isDisposed) {
      throw new Error('Orchestrator is disposed');
    }
    if (!isAcknowledgedAssistantConnector(this.#connector)) {
      throw new Error(
        'Active connector does not support acknowledged assistant messages',
      );
    }
    return this.#connector.addAssistantMessageAcknowledged(args);
  }

  /**
   * Fetch the engine-recorded history for the given session.
   *
   * Use this to rehydrate a conversation after a refresh, on a new device,
   * or in a parallel tab — anywhere a developer has persisted a session id
   * and wants to seed UI state from the server. The session id is passed
   * explicitly (rather than read from the orchestrator's own
   * `config.sessionId`) so callers can fetch any session they have an id
   * for, including a session that predates this orchestrator instance.
   *
   * Errors from the connector (transport failure, engine error) propagate
   * as thrown `Error`s — same shape as `addAssistantMessage` and
   * `processIntent`.
   */
  async getHistory(
    sessionId: SessionId,
  ): Promise<readonly SessionHistoryEntry[]> {
    if (this.#isDisposed) {
      throw new Error('Orchestrator is disposed');
    }
    return this.#connector.getHistory(sessionId);
  }

  /**
   * Replace the connector on a live Orchestrator, preserving the session.
   *
   * Use this when the transport changes but the session does not — re-auth is
   * the motivating case. The arranged board, vessel registry, and chart
   * dimensions all survive; only the transport is swapped.
   *
   * Any request already in flight is *fenced*, not cancelled: `EngineConnector`
   * exposes no abort, so the old request runs to completion and its response
   * is discarded rather than applied. The guarantee is scoped to dispatch: a
   * response computed under superseded credentials is never handed to the
   * CommandProcessor, so it cannot reach the UI — but it has already been
   * committed to `requestCoordinator.lastResponse` and emitted as
   * `processing_completed` by the time the fence runs, so anything subscribed
   * to those two surfaces still observes it.
   *
   * A caller's pending {@link processIntent} always *rejects* under a swap,
   * in one of two shapes: {@link ConnectorSupersededError} when the response
   * arrived after the swap, or the transport's own error when the swap made
   * the send itself fail (the outgoing connector was disconnected out from
   * under it). Either way the intent took no effect and must be re-issued.
   * A pending {@link flushUpdates} resolves `null` for both shapes instead —
   * its updates are requeued, so there is nothing for the caller to redo.
   */
  setConnector(next: EngineConnector): void {
    if (this.#isDisposed) {
      // dispose() early-returns on a second call, so a push subscription
      // attached past this point would never be torn down — the incoming
      // connector would keep the whole disposed graph reachable.
      this.#logger.warn('setConnector called after dispose; ignoring');
      return;
    }
    if (Object.is(next, this.#connector)) return;

    this.#unsubPush?.();
    this.#unsubPush = null;

    this.#requestCoordinator.resolveFlushPromises(null);
    this.#connector = next;
    this.#connectorEpoch += 1;
    this.#intentScheduler.retire('connector_replaced');
    this.#applicationAcknowledgment.retire(
      new Error('Application acknowledgment retired'),
    );
    this.#applicationAcknowledgment = new ApplicationAcknowledgment(
      this.#config.applicationAcknowledgmentTimeoutMs,
    );
    this.#connectionManager.setConnector(next);
    this.#requestCoordinator.setConnector(next);

    this.#attachPushSubscription();
    this.#agentConversation.replaceConnector();
    this.#agentHistory.reset();
    this.#refreshDiagnosticConnector();
  }

  // ==========================================================================
  // Disposal
  // ==========================================================================

  /**
   * Retire scheduled updates and request error reporting before transport shutdown.
   * Coalesced flushes resolve to `null` because their response cannot be applied.
   * In-flight intents still settle with their transport outcome.
   */
  async dispose(): Promise<void> {
    if (this.#isDisposed) return;

    this.#isDisposed = true;
    this.#intentScheduler.retire('disposed');
    this.#applicationAcknowledgment.retire(
      new Error('Application acknowledgment retired'),
    );
    for (const [requestId, phase] of this.#diagnosticPending)
      this.diagnostics.emit(
        phase === 'request'
          ? operationalKinds.clientRequestFailed
          : phase === 'received'
            ? operationalKinds.clientResponseDiscarded
            : 'client.response.abandoned',
        {
          reason: 'disposed',
          phase,
          ...(phase === 'request' ? { outcome: 'cancelled' } : {}),
        },
        undefined,
        requestId,
      );
    this.#diagnosticPending.clear();
    this.diagnostics.emit('client.disposed');
    for (const unsub of this.#unsubscribers) {
      unsub();
    }
    this.#unsubscribers = [];
    this.#unsubPush?.();
    this.#unsubPush = null;
    this.#agentConversation.dispose();
    this.#agentHistory.dispose();

    this.#updateCoordinator.dispose();
    this.#requestCoordinator.resolveFlushPromises(null);
    this.#requestCoordinator.dispose();
    await this.#connectionManager.dispose();
    this.#chartManager.dispose();
    this.#vesselManager.dispose();
    this.#commandProcessor.dispose();
    this.#pendingMutations = [];
    this.diagnostics.dispose();
  }

  // ==========================================================================
  // Private methods
  // ==========================================================================

  #setupSubscriptions(): void {
    // Wire chart dimension changes → schedule resize updates
    const unsubDimensions = this.#chartManager.events.on(
      'dimensions_changed',
      (event) => {
        if (
          event.planningChanged &&
          this.#connectionManager.store.state.connectionStatus === 'connected'
        ) {
          this.scheduleUpdate(event.resize);
        }
        if (
          this.#automaticPending &&
          ChartDimensionsSchema.safeParse(event.current).success
        )
          this.#intentScheduler.wake();
      },
    );
    this.#unsubscribers.push(unsubDimensions);

    let connectionStatus = this.#connectionManager.store.state.connectionStatus;
    const connectionSubscription = this.#connectionManager.store.subscribe(
      () => {
        const status = this.#connectionManager.store.state.connectionStatus;
        if (status === connectionStatus) return;
        connectionStatus = status;
        this.#intentScheduler.setConnected(status === 'connected');
        if (status === 'connected') this.#agentHistory.connected();
        else this.#agentHistory.disconnected();
      },
    );
    this.#unsubscribers.push(() => connectionSubscription.unsubscribe());

    // Wire connection status → flush pending resize on connect
    const unsubConnection = this.#connectionManager.events.on(
      'connection_status_changed',
      (event) => {
        if (event.status === 'connected') {
          const pendingResize = this.#chartManager.getPendingResize();
          if (pendingResize) {
            this.scheduleUpdate(pendingResize);
            this.#chartManager.clearPendingResize();
          }

          if (this.#pendingMutations.length > 0) {
            const drained = this.#pendingMutations;
            this.#pendingMutations = [];
            for (const m of drained) this.scheduleUpdate(m);
          }
        }
      },
    );
    this.#unsubscribers.push(unsubConnection);

    const commandSubscription = this.#commandProcessor.store.subscribe(() => {
      if (this.#commandProcessor.store.state.status === 'idle')
        this.#intentScheduler.wake();
    });
    this.#unsubscribers.push(() => commandSubscription.unsubscribe());

    const unsubFlush = this.#updateCoordinator.events.on(
      'updates_flushed',
      (event) => {
        if (this.#isDisposed) return;
        this.#updateCoordinator.retain(event.updates);
        this.#automaticPending = true;
        this.#intentScheduler.wake();
      },
    );
    this.#unsubscribers.push(unsubFlush);

    this.#attachPushSubscription();
    this.#agentConversation.attach();
  }

  #attachPushSubscription(): void {
    if (!('onPushMessage' in this.#connector)) return;
    const isFenced = this.#captureFence('Push message');
    this.#unsubPush = (this.#connector as PushConnector).onPushMessage(
      (response: MaelstromResponse) => {
        // Logged before the fence, not after: the discarded case drops an
        // entire engine-authored layout, so it must be at least as visible as
        // the applied one.
        this.#logger.info('Received push message');
        const requestId = MessageId();
        const reason = isFenced();
        this.diagnostics.emit(
          reason
            ? operationalKinds.clientResponseDiscarded
            : operationalKinds.clientResponseReceived,
          { source: 'push', reason: reason ?? null },
          () => response,
          requestId,
        );
        if (reason) return;
        this.#dispatchResponse(response, requestId);
      },
    );
  }

  // A response can outlive the state it was meant to update: the transport has
  // no cancellation, so dispose() cannot stop an in-flight request, and
  // setConnector cannot cancel a request already sent to the old connector.
  // Applying either anyway throws from the torn-down CommandProcessor as an
  // unhandled rejection, or worse, lands a layout computed under a connector
  // that no longer speaks for this session.
  //
  // The epoch is captured here, when the work is issued, and read back through
  // the live field only inside the returned check: a caller that captured it
  // itself could pass a value read after an await, leaving a fence that
  // compares the field to itself and silently never trips.
  //
  // The check logs when it trips because discarding is legitimate here — the
  // log is the only evidence it happened, and without it "my intent did
  // nothing after re-auth" is indistinguishable from a request never sent.
  // A swap drops work someone asked for (warn); teardown is expected (debug).
  #captureFence(subject: string): (detail?: string) => FenceReason | null {
    const epoch = this.#connectorEpoch;
    return (detail?: string) => {
      let reason: FenceReason | null = null;
      if (this.#isDisposed) reason = 'disposed';
      else if (epoch !== this.#connectorEpoch) reason = 'superseded';
      if (reason === null) return null;

      const message = `${subject} discarded (${reason}); epoch ${epoch} → ${this.#connectorEpoch}${detail ? `; ${detail}` : ''}`;
      if (reason === 'disposed') this.#logger.debug(message);
      else this.#logger.warn(message);
      return reason;
    };
  }

  // Fencing a request costs more than dropping its response, because the
  // request already carried these updates out of the coordinator — nothing
  // else replays them, so without requeuing they are gone for good instead of
  // riding the next flush. The connector swap or disposal already retired the
  // old flush waiters. Any current waiters belong to the new connector.
  #recoverFencedRequest(ownedUpdates: readonly UpdateReason[]): void {
    // Debug, not warn: the fence itself already warned, and this is the
    // recovery it triggered rather than a second thing going wrong.
    this.#logger.debug(
      `Recovering fenced request: requeued ${ownedUpdates.length} update reason(s)`,
    );
    const newerUpdates = this.#updateCoordinator.takeCoalesced();
    for (const update of [...ownedUpdates, ...newerUpdates])
      this.#updateCoordinator.schedule(update);
  }

  // A swap supersedes an in-flight request two ways, not one: the old
  // connector may still resolve (nothing cancels it), or it may reject
  // because ConnectionManager disconnected it out from under the request.
  // Both are the same event, so both fence — reading the epoch once, on
  // whichever exit the send takes, is what stops those shapes drifting apart.
  //
  // The try wraps only the send: a throw raised by the fence path itself must
  // not be caught by its own handler. A failure under the CURRENT epoch is an
  // ordinary transport error and rethrows untouched.
  async #sendFenced(
    request: ChartRequestMessage,
    ownedUpdates: readonly UpdateReason[],
  ): Promise<FencedSend> {
    const isFenced = this.#captureFence(`Request ${request.id}`);
    let response: MaelstromResponse;
    try {
      response = await this.#requestCoordinator.send(request);
    } catch (err) {
      const error = toError(err);
      const reason = isFenced(`send rejected: ${error.message}`);
      if (!reason) {
        if (consumeChartRequestPreparationFailure(request, error)) {
          // The intent belongs to its caller. Preserve valid background reasons
          // without scheduling another attempt or displacing newer updates.
          this.#updateCoordinator.retain(
            ownedUpdates.filter(
              (update) =>
                update.type !== 'user_intent' &&
                UpdateReasonSchema.safeParse(update).success,
            ),
          );
        }
        throw err;
      }
      this.#recoverFencedRequest(ownedUpdates);
      return { kind: 'rejected', reason, error };
    }
    const reason = isFenced('response arrived after the fence closed');
    if (reason) {
      this.#discardResponse(request.id, reason, response);
      this.#recoverFencedRequest(ownedUpdates);
      return { kind: 'stale', reason, response };
    }
    return { kind: 'ok', response };
  }

  async #runLocalAction(
    execution: ActionExecution,
    transition: { from: VariantName; to: VariantName } | null,
    needsHandler: boolean,
  ): Promise<void> {
    const outcome = await this.#commandProcessor.runLocalAction(execution);
    // A skip means no handler ran. An effect `none` transition has nothing to
    // run or undo, so it stands. Any other action never did its work, so its
    // transition must not stand either.
    const reverts =
      outcome === 'failed' || (outcome === 'skipped' && needsHandler);
    if (reverts && transition) {
      // Guarded revert: only undo when our transition still stands.
      const reverted = this.#commandProcessor.setVariantIfCurrent(
        execution.instanceId,
        transition.to,
        transition.from,
      );
      if (reverted) {
        // The original transition mutation may have already flushed to the
        // engine before this (slow) runner failed — tell it about the
        // rollback too, or it keeps believing the stale target variant.
        this.#scheduleMutation({
          type: 'vessel_mutation',
          instanceId: execution.instanceId,
          changes: `action "${execution.action}" ${outcome === 'failed' ? 'failed' : 'did not run'}; reverted variant ${transition.to} → ${transition.from}`,
        });
      }
    }
  }

  // Routes a vessel_mutation through the live engine notification path when
  // connected, or holds it when disconnected/reconnecting so a click against
  // a closed connector isn't silently lost (mirrors ChartManager's
  // pendingResize pattern for chart_resize).
  #scheduleMutation(reason: VesselMutationReason): void {
    if (this.#connectionManager.store.state.connectionStatus === 'connected') {
      this.scheduleUpdate(reason);
    } else {
      this.#pendingMutations.push(reason);
    }
  }

  // The snapshot only tells the model that values are missing; the vessel
  // author gets no signal at all unless it surfaces here. Warn once — a
  // snapshot is read on every `get_capabilities` pull, so warning each time
  // would flood the console — and keep repeats at debug level so the detail
  // is still recoverable with debug logging on.
  #reportOptionOmissions(omissions: readonly CapabilityOptionOmission[]): void {
    if (omissions.length === 0) return;
    const message = `capability snapshot omitted declared option values for ${omissions.length} parameter(s)`;
    if (this.#optionOmissionWarned) {
      this.#logger.debug(message, omissions);
    } else {
      this.#optionOmissionWarned = true;
      this.#logger.warn(message, omissions);
    }
  }

  #dispatchSettledResponse(
    response: MaelstromResponse,
    requestId?: MessageId,
    source: 'request' | 'push' = 'request',
    onActionsCompleted?: (result: BatchExecutionResult) => void,
    agentChange?: AgentChangeEvidence,
  ): Promise<CommandBatchResult> {
    const connector = this.#connector;
    const epoch = this.#connectorEpoch;
    const acknowledgment = this.#applicationAcknowledgment;
    const retireAcknowledgment = (error: Error) => {
      acknowledgment.retire(error);
      if (!this.#isDisposed && epoch === this.#connectorEpoch)
        this.#requestCoordinator.resolveFlushPromises(null);
    };
    if (source === 'request' && acknowledgment.error)
      return Promise.resolve<CommandBatchResult>({
        status: 'unknown',
        error: acknowledgment.error,
      });
    const layoutCommand = {
      kind: 'set_layout' as const,
      layout: response.layout,
      requestId,
    };
    const actionsCommand = {
      kind: 'execute_actions' as const,
      executionPlan: response.executionPlan,
      requestId,
    };
    if (this.diagnostics.locallyObserved) {
      if (requestId) this.#diagnosticPending.set(requestId, 'commands');
      this.diagnostics.emit('client.response.queued', {}, undefined, requestId);
      let failures = 0;
      let skipped = 0;
      let started: number | undefined;
      const releases: (() => void)[] = [];
      const finish = () => {
        if (requestId) this.#diagnosticPending.delete(requestId);
        for (const release of releases) {
          try {
            release();
          } catch {
            /* Release every diagnostic subscription. */
          }
        }
      };
      releases.push(
        this.#commandProcessor.events.on('command_start', (e) => {
          if (e.command === layoutCommand) started = performance.now();
        }),
        this.#commandProcessor.events.on('actions_completed', (e) => {
          if (e.command === actionsCommand) {
            failures = e.result.failureCount;
            skipped = e.result.skippedCount;
          }
        }),
        this.#commandProcessor.events.on('processing_error', (e) => {
          if (e.command === layoutCommand || e.command === actionsCommand) {
            this.diagnostics.emit(
              operationalKinds.clientResponseFailed,
              {
                errorCategory: 'application',
                ...(started === undefined
                  ? {}
                  : { durationMs: performance.now() - started }),
              },
              () => ({ error: e.error.message }),
              requestId,
            );
            finish();
          }
        }),
        this.#commandProcessor.events.on('command_complete', (e) => {
          if (e.command === actionsCommand) {
            this.diagnostics.emit(
              operationalKinds.clientResponseApplied,
              {
                actionFailures: failures,
                skippedActions: skipped,
                ...(started === undefined
                  ? {}
                  : { durationMs: performance.now() - started }),
              },
              () => this.getStructuralSnapshot(),
              requestId,
            );
            finish();
          }
        }),
      );
    }
    const notifyApplicationSettled =
      source === 'request' && requestId
        ? connector.applicationSettled?.bind(connector)
        : undefined;
    let actions: ApplicationActionOutcome[] = [];
    let chart: UIStructuralSnapshot | undefined;
    let chartRequest: ChartRequest | undefined;
    let captureError: Error | undefined;
    let captured = false;
    const capture = () => {
      // A throwing Actions command emits both processing_error and command_complete.
      if (captured) return;
      captured = true;
      try {
        if (notifyApplicationSettled) {
          const snapshot = this.getStructuralSnapshot();
          chart = {
            ...snapshot,
            layoutMode: snapshot.layout?.type ?? snapshot.layoutMode,
          };
        }
        chartRequest = this.#captureObservedChart();
      } catch (error) {
        captureError = toError(error);
      }
      if (agentChange) agentChange.chart = chartRequest;
      if (agentChange && chartRequest) {
        try {
          const snapshot = this.getStructuralSnapshot();
          const screen = structuredClone({
            ...snapshot,
            layoutMode: snapshot.layout?.type ?? snapshot.layoutMode,
          });
          freezeSnapshot(screen);
          agentChange.screen = screen;
        } catch (error) {
          this.#logger.warn(
            'Agent application screen summary unavailable',
            error,
          );
        }
      }
    };
    const dispatch = (): Promise<CommandBatchResult> => {
      const releases: Unsubscribe[] = [];
      const release = () => {
        for (const unsubscribe of releases) unsubscribe();
      };
      const events = this.#commandProcessor.events;
      try {
        if (notifyApplicationSettled || onActionsCompleted) {
          releases.push(
            events.on('actions_completed', (event) => {
              if (event.command !== actionsCommand) return;
              if (notifyApplicationSettled)
                actions = event.result.actions.map((action) => ({
                  instanceId: action.instanceId,
                  action: action.action,
                  succeeded: !action.skipped && action.result.ok,
                }));
              onActionsCompleted?.(event.result);
            }),
          );
        }
        if (notifyApplicationSettled || agentChange) {
          releases.push(
            events.on('command_complete', (event) => {
              if (event.command === actionsCommand) capture();
            }),
            events.on('processing_error', (event) => {
              if (
                event.command === layoutCommand ||
                event.command === actionsCommand
              )
                capture();
            }),
          );
        }
        if (agentChange) agentChange.dispatchAttempted = true;
        const batch = this.#commandProcessor.dispatchSettled(
          layoutCommand,
          actionsCommand,
        );
        if (releases.length) void batch.then(release, release);
        return batch;
      } catch (error) {
        release();
        throw error;
      }
    };
    const withCaptureOutcome = (
      batch: CommandBatchResult,
    ): CommandBatchResult =>
      captureError ? { status: 'unknown', error: captureError } : batch;
    if (!notifyApplicationSettled || !requestId) {
      const batch = dispatch();
      return agentChange ? batch.then(withCaptureOutcome) : batch;
    }
    const settle = async (): Promise<CommandBatchResult> => {
      try {
        const result = withCaptureOutcome(await dispatch());
        if (this.#isDisposed || epoch !== this.#connectorEpoch) {
          return {
            status: 'unknown',
            error: new Error('Application settlement retired'),
          };
        }
        if (!chart) {
          const error =
            captureError ?? new Error('Application settlement missing');
          retireAcknowledgment(error);
          return { status: 'unknown', error };
        }
        const settlement = { requestId, result, actions, chart, chartRequest };
        await acknowledgment.wait(async (signal) => {
          try {
            await notifyApplicationSettled(settlement, signal);
          } catch (error) {
            throw captureError ?? error;
          }
          if (captureError) throw captureError;
        });
        if (this.#isDisposed || epoch !== this.#connectorEpoch) {
          return {
            status: 'unknown',
            error: new Error('Application acknowledgment retired'),
          };
        }
        if (result.status === 'unknown') retireAcknowledgment(result.error);
        return result;
      } catch (error) {
        const failure = toError(error);
        retireAcknowledgment(failure);
        return { status: 'unknown', error: failure };
      }
    };
    return settle();
  }

  async #dispatchAgentChange(
    response: MaelstromResponse,
  ): Promise<SettledAgentChange> {
    if (this.#isDisposed) {
      return {
        batch: {
          status: 'unknown',
          error: new Error('Orchestrator is disposed'),
        },
        actions: undefined,
        chart: undefined,
      };
    }
    let actions: readonly ActionRecord[] | undefined;
    const evidence: AgentChangeEvidence = { dispatchAttempted: false };
    try {
      const batch = await this.#dispatchSettledResponse(
        response,
        response.requestId,
        'push',
        (result) => {
          actions = result.actions;
        },
        evidence,
      );
      return { batch, actions, chart: evidence.chart, screen: evidence.screen };
    } catch (error) {
      let failure = toError(error);
      // Listener setup can fail synchronously before dispatch. Only then can
      // the current Chart stand for the unchanged batch at refusal.
      if (!evidence.dispatchAttempted) {
        this.#diagnosticPending.delete(response.requestId);
        try {
          evidence.chart = this.#captureObservedChart();
        } catch (captureError) {
          failure = toError(captureError);
        }
      }
      return {
        batch: { status: 'unknown', error: failure },
        actions,
        chart: evidence.chart,
      };
    }
  }

  #dispatchResponse(response: MaelstromResponse, requestId?: MessageId): void {
    void this.#dispatchSettledResponse(response, requestId, 'push');
  }

  #discardResponse(
    requestId: MessageId,
    reason: string,
    response: MaelstromResponse,
  ): void {
    chartRequestDiscards.get(nativeChartResponseSource(response))?.();
    if (this.#diagnosticPending.get(requestId) !== 'received') return;
    this.#diagnosticPending.delete(requestId);
    this.diagnostics.emit(
      operationalKinds.clientResponseDiscarded,
      { reason },
      undefined,
      requestId,
    );
  }

  #releaseDiagnosticConnector?: (retirementEpoch?: number) => void;
  #diagnosticConnectorEpoch = 0;
  #diagnosticSourceOwner?: symbol;
  #diagnosticCapture = false;
  #diagnosticPending = new Map<
    MessageId,
    'request' | 'received' | 'commands'
  >();
  #clearDiagnosticConnector(): number {
    const epoch = ++this.#diagnosticConnectorEpoch;
    const release = this.#releaseDiagnosticConnector;
    this.#releaseDiagnosticConnector = undefined;
    try {
      release?.(epoch);
    } catch {
      /* Optional cleanup cannot prevent connector replacement. */
    }
    return epoch;
  }

  #refreshDiagnosticConnector(source = this.#diagnosticSourceOwner): void {
    if (source !== this.#diagnosticSourceOwner) return;
    const epoch = this.#clearDiagnosticConnector();
    if (
      epoch !== this.#diagnosticConnectorEpoch ||
      source !== this.#diagnosticSourceOwner
    )
      return;
    const connector = this.#connector as EngineConnector & {
      subscribeDiagnostics?: (
        listener: (
          event: import('@maelstrom-co/protocol').DiagnosticEvent,
        ) => void,
      ) => () => void;
      setDiagnosticContent?: (enabled: boolean) => void;
    };
    if (
      !this.diagnostics.diagnosticsObserved ||
      !connector.subscribeDiagnostics
    )
      return;
    try {
      const releaseListener = connector.subscribeDiagnostics((event) => {
        if (
          epoch !== this.#diagnosticConnectorEpoch ||
          source !== this.#diagnosticSourceOwner ||
          !this.diagnostics.diagnosticsObserved
        )
          return;
        this.diagnostics.emitDiagnostic(
          event.kind,
          { ...event.metadata, serverAt: event.at },
          () => event.content,
          event.requestId,
          event.runId,
        );
      });
      const release = (retirementEpoch = epoch) =>
        combineReleases([
          releaseListener,
          () => {
            if (retirementEpoch === this.#diagnosticConnectorEpoch)
              connector.setDiagnosticContent?.(false);
          },
        ])();
      if (
        epoch !== this.#diagnosticConnectorEpoch ||
        source !== this.#diagnosticSourceOwner ||
        !this.diagnostics.diagnosticsObserved
      ) {
        release();
        return;
      }
      this.#releaseDiagnosticConnector = release;
      connector.setDiagnosticContent?.(this.#diagnosticCapture);
    } catch (error) {
      if (
        epoch === this.#diagnosticConnectorEpoch &&
        source === this.#diagnosticSourceOwner
      )
        this.#clearDiagnosticConnector();
      this.diagnostics.emit(
        'client.diagnostics.unavailable',
        { source: 'server' },
        () => ({ error: toError(error).message }),
      );
    }
  }

  #setupDiagnostics(): void {
    this.diagnostics.addDiagnosticSource(() => {
      const source = Symbol();
      this.#diagnosticSourceOwner = source;
      const releaseControl = this.diagnostics.observeControls((event) => {
        if (
          source !== this.#diagnosticSourceOwner ||
          event.kind !== 'devtools.capture.changed'
        )
          return;
        this.#diagnosticCapture = event.metadata.enabled === true;
        const connector = this.#connector as EngineConnector & {
          setDiagnosticContent?: (enabled: boolean) => void;
        };
        try {
          connector.setDiagnosticContent?.(this.#diagnosticCapture);
        } catch (error) {
          if (source === this.#diagnosticSourceOwner)
            this.#clearDiagnosticConnector();
          this.diagnostics.emit(
            'client.diagnostics.unavailable',
            { source: 'server' },
            () => ({ error: toError(error).message }),
          );
        }
      });
      this.#refreshDiagnosticConnector(source);
      return combineReleases([
        releaseControl,
        () => {
          if (source !== this.#diagnosticSourceOwner) return;
          this.#diagnosticSourceOwner = undefined;
          this.#clearDiagnosticConnector();
        },
      ]);
    });
    this.diagnostics.addLocalSource(() => {
      const requests = this.#requestCoordinator.events;
      const commands = this.#commandProcessor.events;
      return combineReleases([
        () => this.#diagnosticPending.clear(),
        requests.on('processing_started', (e) => {
          this.#diagnosticPending.set(e.requestId, 'request');
          this.diagnostics.emit(
            operationalKinds.clientRequestStarted,
            {},
            () => e.message,
            e.requestId,
          );
        }),
        requests.on('processing_completed', (e) => {
          if (
            this.#isDisposed ||
            this.#diagnosticPending.get(e.requestId) !== 'request'
          )
            return;
          this.#diagnosticPending.set(e.requestId, 'received');
          this.diagnostics.emit(
            operationalKinds.clientResponseReceived,
            { durationMs: e.durationMs, source: 'request' },
            () => e.response,
            e.requestId,
          );
        }),
        requests.on('error', (e) => {
          if (
            this.#isDisposed ||
            this.#diagnosticPending.get(e.requestId) !== 'request'
          )
            return;
          this.#diagnosticPending.delete(e.requestId);
          this.diagnostics.emit(
            operationalKinds.clientRequestFailed,
            { durationMs: e.durationMs, ...operationalFailure(e.error) },
            () => ({ error: e.error.message }),
            e.requestId,
          );
        }),
        commands.on('action_progress', (e) =>
          this.diagnostics.emit(
            `client.action.${e.progress.phase}`,
            { ...e.progress },
            undefined,
            e.command.requestId,
          ),
        ),
        commands.on('command_queued', (e) =>
          this.diagnostics.emit(
            'client.command.queued',
            { command: e.command.kind },
            () => e.command,
            e.command.requestId,
          ),
        ),
        commands.on('command_start', (e) =>
          this.diagnostics.emit(
            'client.command.started',
            { command: e.command.kind },
            undefined,
            e.command.requestId,
          ),
        ),
        commands.on('command_complete', (e) =>
          this.diagnostics.emit(
            'client.command.completed',
            { command: e.command.kind, durationMs: e.duration },
            () => this.getStructuralSnapshot(),
            e.command.requestId,
          ),
        ),
        commands.on('processing_error', (e) =>
          this.diagnostics.emit(
            'client.command.failed',
            { command: e.command.kind },
            () => ({ error: e.error.message }),
            e.command.requestId,
          ),
        ),
        commands.on('batch_abandoned', (e) =>
          this.diagnostics.emit(
            'client.batch.abandoned',
            { count: e.abandoned.length },
            () => e.abandoned,
            e.failed.requestId,
          ),
        ),
        commands.on('actions_completed', (e) => {
          for (const action of e.result.actions)
            this.diagnostics.emit(
              operationalKinds.clientActionCompleted,
              {
                instanceId: action.instanceId,
                action: action.action,
                ...(action.skipped
                  ? { outcome: 'skipped', errorCategory: action.errorCategory }
                  : action.result.ok
                    ? { outcome: 'succeeded' }
                    : {
                        outcome: 'failed',
                        errorCategory: action.errorCategory,
                      }),
                durationMs: action.duration,
              },
              () =>
                action.result.ok
                  ? undefined
                  : { error: action.result.error.message },
              e.command.requestId,
            );
        }),
        this.#connectionManager.events.on('connection_status_changed', (e) =>
          this.diagnostics.emit('client.connection.changed', {
            status: e.status,
          }),
        ),
        this.#connectionManager.events.on('connection_attempt', (event) =>
          this.diagnostics.emit('client.connection.attempt', { ...event }),
        ),
        this.#connectionManager.events.on('connection_error', (event) =>
          this.diagnostics.emit(
            'client.connection.failed',
            { attempt: event.attempt },
            () => ({ error: event.error.message }),
          ),
        ),
        this.#connectionManager.events.on('circuit_opened', (event) =>
          this.diagnostics.emit('client.connection.circuit_opened', {
            ...event,
          }),
        ),
        this.#connectionManager.events.on('circuit_closed', () =>
          this.diagnostics.emit('client.connection.circuit_closed'),
        ),
        this.#connectionManager.events.on('circuit_half_open', () =>
          this.diagnostics.emit('client.connection.circuit_half_open'),
        ),
        this.#chartManager.events.on('dimensions_changed', () =>
          this.diagnostics.emit(
            'client.chart.resized',
            {},
            () => this.#chartManager.store.state.chartDimensions,
          ),
        ),
        this.#vesselManager.events.on('vessel_registered', () =>
          this.diagnostics.emit('client.vessel.registered'),
        ),
        this.#vesselManager.events.on('vessel_unregistered', () =>
          this.diagnostics.emit('client.vessel.unregistered'),
        ),
      ]);
    });
  }

  #newRequest(updates: UpdateReason[]): ChartRequestMessage {
    return ChartRequestMessage({
      sessionId: this.#config.sessionId,
      id: MessageId(),
      request: this.#buildChart(updates),
    });
  }

  #buildChart(updates: UpdateReason[]): ChartRequest {
    return buildChartRequest({
      updates,
      instances: this.#commandProcessor.store.state.instances,
      chartDimensions: this.#chartManager.store.state.chartDimensions,
      layout: this.#commandProcessor.store.state.layout,
      vessels: this.#vesselManager.getAll(),
      config: { layoutMode: this.#config.layoutMode },
    });
  }

  #captureObservedChart(): ChartRequest {
    const { layout, instances } = this.#commandProcessor.store.state;
    const dimensions = this.#chartManager.getDimensions();
    // Use transport JSON semantics for opaque Vessel values before saving evidence.
    const chart = buildChartRequest({
      updates: [],
      instances,
      chartDimensions:
        ChartDimensionsSchema.safeParse(dimensions).data ??
        this.#chartManager.getLastUsableDimensions() ??
        dimensions,
      layout,
      vessels: this.#vesselManager.getAll(),
      config: { layoutMode: layout?.type ?? this.#config.layoutMode },
    });
    return ChartRequestSchema.parse(JSON.parse(JSON.stringify(chart)));
  }
}

function nativeOutcome(
  error: Error,
  requestId: MessageId | undefined,
  response: MaelstromResponse | undefined,
): Pick<Extract<IntentResult, { error: Error }>, 'agentOutcome'> {
  if (requestId === undefined) return {};
  const terminal =
    (response &&
      chartRequestTerminals.get(nativeChartResponseSource(response))) ??
    (error instanceof WireEngineError ? error.agentOutcome : undefined);
  const inputId =
    terminal?.type === 'refused'
      ? terminal.inputId
      : terminal?.uiSettlement?.inputId;
  return terminal && inputId === requestId ? { agentOutcome: terminal } : {};
}

function freezeSnapshot(value: unknown): void {
  if (value === null || typeof value !== 'object') return;
  Object.freeze(value);
  for (const child of Object.values(value)) freezeSnapshot(child);
}

// Mirrors the two tiling-tree invariants ChartRequestSchema's superRefine
// enforces on every chart_request (packages/protocol/src/lib/request.ts):
// duplicate instance ids, and tree leaves that don't resolve to a declared
// instance. A seed that violates either would pass construction, get stored,
// and then keep failing that same check on every subsequent
// chart_resize/intent request until some later layout write — an engine
// response, or a programmatic commandProcessor.setLayout — replaces it.
//
// The reverse membership check has no counterpart on the wire: a
// declared-but-untreed instance is legal there (the engine places it later),
// but in a seed it is a tile the developer asked for and will never see.
function validateTilingSeedInvariants(layout: TilingLayout): void {
  // The bespoke checks below index into `tree` and `instances` directly. The
  // static type promises both exist; an untyped caller, an `as` cast, or a
  // deserialized layout does not, and the branded ids are compile-time only,
  // so an empty-string instanceId would otherwise ride through to the wire.
  const shape = TilingLayoutSchema.safeParse(layout);
  if (!shape.success) {
    const issues = shape.error.issues
      .map(
        (issue) =>
          `${issue.path.join('.') || 'initialLayout'}: ${issue.message}`,
      )
      .join('; ');
    throw new Error(`initialLayout is not a valid tiling layout — ${issues}.`);
  }

  const seenIds = new Set<InstanceId>();
  for (const instance of layout.instances) {
    if (seenIds.has(instance.instanceId)) {
      throw new Error(
        `initialLayout.instances contains duplicate instanceId "${instance.instanceId}".`,
      );
    }
    seenIds.add(instance.instanceId);
  }

  // Malformed weight suffixes are repaired everywhere else in the system,
  // because a model's typo must still render something. A seed is a
  // developer's literal, and the lenient-LLM / strict-developer doctrine says
  // a strict site rejects what a lenient one repairs: silently rewriting
  // "V:1,0,2" to "V:1,1,2" would hand an author geometry they never asked for
  // with nothing in the layout to point at.
  for (const [index, node] of layout.tree.entries()) {
    if (!isTilingSplit(node)) continue;
    const parsed = parseTilingSplitToken(node);
    if (parsed.repaired || parsed.discardedChildCount > 0) {
      throw new Error(
        `initialLayout.tree[${index}] is the malformed split token "${node}". Weights must be a comma-separated list of two to ${MAX_SPLIT_CHILDREN} integers from 1 to ${MAX_SPLIT_WEIGHT}, e.g. "V:1,1,1"; bare "H"/"V" mean an even two-way split.`,
      );
    }
  }

  const duplicateLeaf = findFirstDuplicateTilingLeaf(layout.tree);
  if (duplicateLeaf !== undefined) {
    throw new Error(
      `initialLayout.tree ${describeDuplicateTilingLeaf(duplicateLeaf)}`,
    );
  }

  const treedIds = new Set<InstanceId>();
  for (const node of layout.tree) {
    const instanceId = tilingLeafInstanceId(node);
    if (instanceId === null) continue;
    if (!seenIds.has(instanceId)) {
      throw new Error(
        `initialLayout.tree references instance "${instanceId}", which is not declared in initialLayout.instances.`,
      );
    }
    treedIds.add(instanceId);
  }

  for (const instance of layout.instances) {
    if (!treedIds.has(instance.instanceId)) {
      throw new Error(
        `initialLayout.instances declares "${instance.instanceId}", which no initialLayout.tree leaf references — it would be created but never rendered. Add it as a tree leaf, or drop it from instances.`,
      );
    }
  }
}

function combineReleases(releases: (() => void)[]): () => void {
  return () => {
    for (const release of releases) {
      try {
        release();
      } catch {
        /* Release every independent diagnostic subscription. */
      }
    }
  };
}
