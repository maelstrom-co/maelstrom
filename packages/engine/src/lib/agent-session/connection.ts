import {
  AGENT_WIRE_VERSION,
  type AgentEvent,
  type AssistantInjectionMessage,
  AssistantInjectionMessageSchema,
  type SessionHistoryEntry,
  type SessionId,
} from '@maelstrom-co/protocol';

import { assertNever } from '../assert-never.js';
import type { Logger } from '../logger.js';
import type { ResolvedAgentConfig } from './agent-config.js';
import type { DiagnosticObservers } from './agent-diagnostics.js';
import { type AgentRunQueue, createAgentRunQueue } from './agent-run-queue.js';
import type { AgentRunClock } from './agent-run.js';
import {
  createHistoryThrottle,
  HISTORY_THROTTLE_MS,
} from './history-throttle.js';
import { createInputAdmission } from './input-admission.js';
import {
  createOrderedEmitter,
  type OrderedEmitter,
} from './ordered-emitter.js';
import type { ScreenChangeAuthority } from './screen-change-authority.js';
import {
  createScreenChangeQueue,
  type ScreenChangeQueue,
} from './screen-change-queue.js';
import type { SessionPlanner } from './session-planner.js';
import { createToolResultStore } from './tool-result-store.js';
import {
  createTranscript,
  type InjectedMessageOutcome,
  type Transcript,
  TRANSCRIPT_MAX_CHARS,
} from './transcript.js';
import { createUiOnlyRuns } from './ui-only-run.js';

/**
 * Server-owned context and clock for one connection. Never supplied to the Planner.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface OpenConnectionOptions {
  /** Session the host authorized before opening this connection. */
  readonly sessionId: SessionId;
  /** Host-authenticated principal, opaque to the UI-only route. Use null for anonymous applications. */
  readonly user: unknown;
  /** Optional application credential. Provider API keys do not belong here. */
  readonly token?: string;
  /** Browser capability manifest, opaque until Client Tools are configured. */
  readonly capabilities?: unknown;
  /** Monotonic millisecond clock for measuring run duration. Defaults to performance.now. */
  readonly clock?: () => number;
  /** Wall-clock milliseconds stamped on history turns. Defaults to `Date.now`. */
  readonly wallClock?: () => number;
  /**
   * Schedules a callback after a delay in milliseconds and returns a function
   * that cancels it. On both routes the Screen Change queue uses it for the
   * planning timeout and the acknowledgement timeout, and the connection
   * uses it to pace `history` events of a streamed reply. Agent connections
   * also use it for Agent Run deadlines and the batch fill timeout. Defaults to
   * `globalThis.setTimeout`, cancelled with `globalThis.clearTimeout`.
   */
  readonly scheduleTimeout?: AgentRunClock['scheduleTimeout'];
  /**
   * Maximum wait in milliseconds for the browser to acknowledge a UI change
   * with `ui_applied`. Defaults to 30,000. Must be a positive integer no
   * greater than 2,147,483,647, or opening the connection throws. On a
   * UI-only connection, an utterance timeout sends an `error` event and ends
   * that run with `ui_ack_timeout`. An independent queued utterance can still
   * proceed. A client-dispatched Chart request timeout cancels queued work
   * and stops admission on that connection. A `change_screen` change of
   * an Agent Run waits as long, then its goals that depend on the change
   * answer `unknown`, a goal with a clarification verdict keeps
   * `needs_clarification`, and the next queued Screen Change starts on the
   * last acknowledged Chart.
   */
  readonly acknowledgementTimeoutMs?: number;
}

/**
 * One connection's ordered Agent Session event stream.
 *
 * Capacity is bounded per connection:
 * - Client-dispatched Chart requests require an idle UI-only connection. They preserve the supplied request and wait for acknowledgement even on a no-op. Uncertain application or timeout stops that connection and cancels queued work.
 * - At most 32 runs are pending, including the one being planned or
 *   awaiting acknowledgement. A further utterance receives an `error` event
 *   with code `queue_full` and is not remembered, so it can be sent again.
 * - At most 4,096 input IDs are remembered, with no eviction, so a repeated
 *   input is always ignored. After that, a new utterance receives an `error`
 *   event with code `session_capacity`. The host must open a new connection
 *   to continue.
 * - At most 4,096 injected assistant message IDs are remembered, with no
 *   eviction, so a repeated message always answers `deduped`. After that,
 *   {@link AgentConnection.addAssistantMessage} refuses a new message ID with
 *   code `session_capacity`.
 * - Each UI change waits for acknowledgement for at most
 *   {@link OpenConnectionOptions.acknowledgementTimeoutMs}, 30 seconds by
 *   default. For a UI-only utterance a timeout fails only that run and the
 *   next queued utterance is planned. On an agent connection a timeout of a
 *   `change_screen` change answers the goals that depend on it `unknown`,
 *   leaves a goal with a clarification verdict at `needs_clarification`, and
 *   lets the next queued Screen Change start.
 * - Each Planner call for a UI change may run for at most 30 seconds. On the
 *   UI-only route the run then fails with code `planning_timeout`.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export interface AgentConnection {
  /**
   * Accepts untrusted input. An accepted planning input resolves when its run finishes, on
   * either route. A UI change keeps it pending until `ui_applied` or the
   * acknowledgement timeout, and a UI-only run with no change finishes once
   * its plan settled. Sends queued behind earlier work can also remain
   * pending. Input sent after `close()` is dropped without an event or
   * a diagnostic.
   */
  send(input: unknown): Promise<void>;
  /** Observes future events in emission order. Returns an unsubscribe function; there is no replay. */
  subscribe(listener: (event: AgentEvent) => void): () => void;
  /**
   * Reads the conversation of this connection, oldest first: one `turn` per
   * utterance or Chart request that started, and one `injection` per injected
   * assistant message, within the transcript bound. Acceptance alone adds no
   * turn. A resize-only Chart request can start a turn with an empty
   * `userIntent`. Empty until the first turn or injection, and after `close()`.
   * Never carries tool payloads, identity or Instance content.
   *
   * A `history` event publishes entry updates, including input, reply text,
   * closing messages, UI change lines and injections. A settled Chart
   * request's `uiOutcome` appears both in `history` and in this query.
   */
  getHistory(): Promise<readonly SessionHistoryEntry[]>;
  /**
   * Adds a developer-written assistant message to the conversation. It
   * appears in {@link getHistory} and, as assistant content, in the prompt of
   * the next Agent Run. A repeated message id answers `deduped` and adds
   * nothing. After `close()` it answers `connection_closed`. A message that
   * fails {@link AssistantInjectionMessageSchema}, or whose content is longer
   * than the transcript bound, answers `ValidationError`, and a message for
   * another session answers `session_mismatch`. At most 4,096 message ids
   * are remembered, with no eviction, so once they are used up a new id
   * answers `session_capacity` while a remembered id still answers
   * `deduped`. A refused message adds nothing.
   */
  addAssistantMessage(
    message: AssistantInjectionMessage,
  ): Promise<AssistantMessageOutcome>;
  /** Aborts pending work and releases listeners. Idempotent; no later events are emitted. */
  close(): void;
}

/**
 * The answer to {@link AgentConnection.addAssistantMessage}.
 *
 * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
 */
export type AssistantMessageOutcome =
  | {
      readonly ok: true;
      /** `inserted` for a new message id, `deduped` for a repeated one. */
      readonly outcome: 'inserted' | 'deduped';
    }
  | {
      readonly ok: false;
      /**
       * `ValidationError` for a malformed message or over-size content,
       * `session_capacity` once too many message ids were remembered,
       * `session_mismatch` for a message of another session, and
       * `connection_closed` after `close()`.
       */
      readonly code:
        | 'ValidationError'
        | 'session_capacity'
        | 'session_mismatch'
        | 'connection_closed';
      /** User-safe description of the refusal. */
      readonly error: string;
    };

/** What the Engine wires into each {@link AgentConnection}. */
export interface AgentConnectionDependencies {
  /** Plans every UI change of the connection, on either route. */
  readonly planner: SessionPlanner;
  /**
   * Receives diagnostic observations of each run and change, and those that
   * belong to no run: ignored and rejected inputs and acknowledgements for an
   * unknown change.
   */
  readonly diagnostics: DiagnosticObservers;
  /** Receives delivered events and run failures. */
  readonly logger: Logger;
  /** The resolved agent slot. Without it every utterance takes the UI-only route. */
  readonly agent?: ResolvedAgentConfig;
}

export function createAgentConnection(
  options: OpenConnectionOptions,
  { planner, diagnostics, logger, agent }: AgentConnectionDependencies,
): AgentConnection {
  const clock = options.clock ?? (() => performance.now());
  const acknowledgementTimeoutMs = options.acknowledgementTimeoutMs ?? 30_000;
  if (
    !Number.isSafeInteger(acknowledgementTimeoutMs) ||
    acknowledgementTimeoutMs <= 0 ||
    acknowledgementTimeoutMs > MAX_TIMER_DELAY_MS
  )
    throw new Error(
      'acknowledgementTimeoutMs must be a positive timer duration.',
    );
  const controller = new AbortController();
  const factory = agent?.screenChangeAuthority;
  let authority: ScreenChangeAuthority | undefined;
  if (factory) {
    try {
      authority = factory({
        user: options.user,
        token: options.token,
        sessionId: options.sessionId,
        signal: controller.signal,
      });
      if (typeof authority?.prepare !== 'function')
        throw new Error(
          'Screen Change authority did not resolve this connection.',
        );
    } catch (error) {
      controller.abort();
      throw error;
    }
  }
  const events = createOrderedEmitter<AgentEvent>({
    onDeliver: (event) =>
      logger.debug(
        `agent.${event.type}`,
        eventLogData(options.sessionId, event),
      ),
  });
  const admission = createInputAdmission(agent === undefined);
  const scheduleTimeout = options.scheduleTimeout ?? scheduleGlobalTimeout;
  const wallClock = options.wallClock ?? Date.now;
  const transcript = createTranscript({ maxChars: TRANSCRIPT_MAX_CHARS });
  const historyThrottle = createHistoryThrottle({
    intervalMs: HISTORY_THROTTLE_MS,
    scheduleTimeout,
    send: (key) => {
      const entry = transcript.readHistoryEntry(options.sessionId, key);
      if (entry !== undefined)
        events.emit({ type: 'history', version: AGENT_WIRE_VERSION, entry });
    },
  });
  const stopHistoryEvents = transcript.onHistoryChange((key, change) =>
    historyThrottle.change(key, change),
  );
  const screenChanges = createScreenChangeQueue({
    planner,
    authority,
    events,
    diagnostics,
    recordScreenNote: (runId, turnId, text) =>
      transcript.recordScreenNote(runId, turnId, text),
    recordUiChange: (runId, turnId, text) =>
      transcript.recordUiChange(runId, turnId, text),
    logger,
    scheduleTimeout,
    acknowledgementTimeoutMs,
  });
  const runs =
    agent === undefined
      ? createUiOnlyRuns({
          screenChanges,
          events,
          observe: diagnostics.run,
          clock,
          wallClock,
          transcript,
        })
      : createAgentRoute({
          options,
          agent,
          diagnostics,
          logger,
          events,
          clock,
          wallClock,
          scheduleTimeout,
          screenChanges,
          transcript,
        });
  return {
    subscribe: (listener) => events.subscribe(listener),
    getHistory: () =>
      Promise.resolve(
        controller.signal.aborted
          ? []
          : transcript.readHistory(options.sessionId),
      ),
    addAssistantMessage(message) {
      if (controller.signal.aborted)
        return Promise.resolve(refusal('connection_closed'));
      const parsed = AssistantInjectionMessageSchema.safeParse(message);
      if (!parsed.success)
        return Promise.resolve(
          refusal('ValidationError', INVALID_ASSISTANT_MESSAGE_TEXT),
        );
      const { sessionId, id, content, timestamp } = parsed.data;
      if (sessionId !== options.sessionId)
        return Promise.resolve(refusal('session_mismatch'));
      return Promise.resolve(
        outcomeOf(transcript.recordInjectedMessage({ id, content, timestamp })),
      );
    },
    close() {
      if (controller.signal.aborted) return;
      stopHistoryEvents();
      historyThrottle.close();
      events.close();
      controller.abort();
      runs.close();
      admission.forget();
    },
    async send(raw) {
      if (controller.signal.aborted) return;
      const admitted = admission.admit(raw, () => ({
        closed: controller.signal.aborted,
        pendingInputs: runs.pendingRuns(),
        stopped: 'isStopped' in runs && runs.isStopped(),
      }));
      if (admitted.kind === 'closed' || controller.signal.aborted) return;
      switch (admitted.kind) {
        case 'rejected': {
          const { code, inputId } = admitted.event;
          diagnostics.session('engine.agent.input.rejected', {
            code,
            ...(inputId === undefined ? {} : { inputId }),
          });
          if (admitted.terminal) events.emit(admitted.event, admitted.terminal);
          else events.emit(admitted.event);
          return;
        }
        case 'ignored':
          diagnostics.session('engine.agent.input.ignored', {
            inputId: admitted.inputId,
            reason: 'duplicate_input',
          });
          return;
        case 'acknowledgement':
          runs.acknowledge(admitted.input);
          return;
        case 'run':
          if (admitted.input.type === 'utterance')
            await runs.enqueue(admitted.input);
          else if ('enqueueChart' in runs)
            await runs.enqueueChart(admitted.input);
          return;
        default:
          assertNever(admitted, 'agent input admission');
      }
    },
  };
}

function createAgentRoute({
  options,
  agent,
  diagnostics,
  logger,
  events,
  clock,
  wallClock,
  scheduleTimeout,
  screenChanges,
  transcript,
}: {
  readonly options: OpenConnectionOptions;
  readonly agent: ResolvedAgentConfig;
  readonly diagnostics: DiagnosticObservers;
  readonly logger: Logger;
  readonly events: OrderedEmitter<AgentEvent>;
  readonly clock: () => number;
  readonly wallClock: () => number;
  readonly scheduleTimeout: AgentRunClock['scheduleTimeout'];
  readonly screenChanges: ScreenChangeQueue;
  readonly transcript: Transcript;
}): AgentRunQueue {
  return createAgentRunQueue({
    agent,
    identity: {
      user: options.user,
      ...(options.token === undefined ? {} : { token: options.token }),
    },
    events,
    observe: diagnostics.run,
    logger,
    clock,
    wallClock,
    scheduleTimeout,
    screenChanges,
    transcript,
    toolResults: createToolResultStore(),
  });
}

const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** The timer functions used to schedule the deadline. */
export interface DeadlineTimers {
  readonly setTimeout: (callback: () => void, ms: number) => unknown;
  readonly clearTimeout: (handle: never) => void;
}

/**
 * Runs `callback` after `ms`, chaining timers when the delay exceeds the
 * platform limit. A non-finite delay never fires. Returns a cancel function.
 */
export function scheduleGlobalTimeout(
  callback: () => void,
  ms: number,
  timers: DeadlineTimers = globalThis,
): () => void {
  if (!Number.isFinite(ms)) return () => undefined;
  let remaining = Math.max(0, ms);
  let handle: unknown;
  const arm = (): void => {
    const step = Math.min(remaining, MAX_TIMER_DELAY_MS);
    remaining -= step;
    handle = timers.setTimeout(remaining > 0 ? arm : callback, step);
  };
  arm();
  return () => timers.clearTimeout(handle as never);
}

type AssistantMessageRefusal = Extract<
  AssistantMessageOutcome,
  { readonly ok: false }
>;

const REFUSAL_TEXT: Record<AssistantMessageRefusal['code'], string> = {
  ValidationError: 'The assistant message is too long.',
  session_capacity: 'This connection cannot accept more assistant messages.',
  session_mismatch: 'The assistant message belongs to another session.',
  connection_closed: 'The connection is closed.',
};

const INVALID_ASSISTANT_MESSAGE_TEXT = 'The assistant message is not valid.';

function refusal(
  code: AssistantMessageRefusal['code'],
  error: string = REFUSAL_TEXT[code],
): AssistantMessageRefusal {
  return { ok: false, code, error };
}

function outcomeOf(outcome: InjectedMessageOutcome): AssistantMessageOutcome {
  switch (outcome) {
    case 'inserted':
    case 'deduped':
      return { ok: true, outcome };
    case 'too_long':
      return refusal('ValidationError');
    case 'capacity_reached':
      return refusal('session_capacity');
    default:
      return assertNever(outcome, 'injected message outcome');
  }
}

function eventLogData(
  sessionId: SessionId,
  event: AgentEvent,
): Record<string, unknown> {
  const fields = [
    'inputId',
    'runId',
    'changeId',
    'disposition',
    'reason',
    'ok',
    'code',
  ];
  const data: Record<string, unknown> = { sessionId };
  for (const [key, value] of Object.entries(event))
    if (value !== undefined && fields.includes(key)) data[key] = value;
  return data;
}
