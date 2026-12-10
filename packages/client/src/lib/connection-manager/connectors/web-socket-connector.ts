import {
  classifyCloseCode,
  HEARTBEAT_PING_FRAME,
  isHeartbeatPongFrame,
} from '@maelstrom-co/connectors';
import type {
  AgentEvent,
  AgentInput,
  ChartRequestMessage,
  DiagnosticEvent,
  EnvelopeError,
  MaelstromResponse,
  MessageId as MessageIdType,
  SessionHistoryEntry,
  SessionId,
} from '@maelstrom-co/protocol';
import {
  AcknowledgedAssistantMessage,
  AgentInputMessage,
  AssistantInjectionMessage,
  decodeServerEnvelope,
  encodeEnvelope,
  HistoryGetMessage,
  isErr,
  MessageId,
  toError,
} from '@maelstrom-co/protocol';

import type { Unsubscribe } from '../../types.js';
import { RequestCorrelator } from '../../utils/request-correlator.js';
import type { ApplicationSettlement } from '../application-settlement.js';
import {
  type AcknowledgedAssistantConnector,
  AgentWireUnsupportedError,
  type AssistantMessage,
  type AssistantMessageOutcome,
  type ConnectorCapabilities,
  ConnectorError,
  type ConnectorEvent,
  WireEngineError,
} from '../connector.types.js';
import { NativeAgentExchange } from './native-agent-exchange.js';

// A ping is "missed" if its interval elapses with no pong seen since. Two
// consecutive misses are required before the socket is closed: one miss is
// tolerated outright (a single delayed pong under load must not trip a
// reconnect), and confirming a second requires the interval to elapse twice
// more after the last good pong — so detection lands roughly two to three
// heartbeat intervals after the tunnel actually went quiet. That is still
// well inside RequestCorrelator's per-request timeout, so at most a couple of
// in-flight requests fail before the reconnect machinery takes over, rather
// than every request failing individually until a human notices.
const MAX_MISSED_HEARTBEATS = 2;

/**
 * Configuration options for WebSocket connector.
 */
export interface WebSocketConnectorOptions {
  /** WebSocket URL (ws:// or wss://) */
  url: string;
  /**
   * Native wire route. Defaults to legacy Chart request/response. Agent mode
   * requires version-4 AgentConnection support and Orchestrator settlement.
   * It admits one UI-only request at a time and permanently stops on uncertain
   * application. Replace the connector after reconciling uncertain effects.
   * A matching `connection_busy` refusal before acceptance rejects only that
   * request. A later dispatch captures a fresh Chart; no request is replayed.
   * Agent mode owns all agent events and rejects direct `sendInput` calls.
   * Use the default mode for `Orchestrator.sendMessage` conversations.
   */
  protocol?: 'legacy' | 'agent';
  /** Request timeout in milliseconds (default: 30000). In agent mode also bounds application plus terminal acknowledgment, starting at UI delivery. */
  timeout?: number;
  /** Connection establishment timeout in milliseconds (default: 10000) */
  connectTimeoutMs?: number;
  /**
   * Invoked once, synchronously, right after the socket opens and before
   * connect() resolves. Lets a consumer send a transport-level frame ahead
   * of the first protocol message (e.g. a host-specific auth handshake).
   * `send` bypasses envelope encoding — callers must produce valid JSON
   * text. Omitted entirely for consumers that don't need one; the connector
   * behaves exactly as it does today with no `onOpen` configured.
   */
  onOpen?: (send: (data: string) => void, sessionId: SessionId) => void;
  /**
   * Invoked for each inbound text frame before envelope decoding. Return
   * `true` to consume the frame — it will not reach subscribers or the
   * decode path. Return `false` to let it through unchanged.
   *
   * The counterpart to `onOpen`: together they let a consumer own a
   * transport-level sub-protocol (a host-specific handshake and its
   * server-initiated follow-ups) without this package knowing anything
   * about it. `send` bypasses envelope encoding — callers must produce
   * valid JSON text.
   *
   * Heartbeat pongs are consumed by the connector before this runs, so a
   * consumer cannot accidentally break liveness detection.
   *
   * `isCurrentConnection` reports whether the receiving socket is still
   * current at delivery. Late frames can still be handled and replied to on
   * their originating socket; consumers updating current connection state
   * should ignore frames where this value is `false`.
   */
  onFrame?: (
    raw: string,
    send: (data: string) => void,
    sessionId: SessionId,
    isCurrentConnection?: boolean,
  ) => boolean;
  /**
   * If set, sends `{"type":"heartbeat.ping"}` on this interval while
   * connected. Needed by transports that treat an open-but-silent connection
   * as dead. Under Durable Objects the runtime answers these pings itself via
   * `setWebSocketAutoResponse` without waking the object, so the interval
   * costs nothing server-side and serves purely as client-side liveness
   * detection. Omitted: no heartbeat is sent (local dev default). The
   * connector consumes the server's `heartbeat.pong` replies itself — they
   * never reach subscribers or the envelope decode path.
   *
   * Must be a finite positive number when provided — the constructor throws
   * otherwise. `0`, a negative value, and `NaN` would otherwise reach
   * `setInterval` as an effectively-immediate timer (flooding pings at the
   * server), and `Infinity` would silently never fire.
   */
  heartbeatIntervalMs?: number;
}

/** Optional application acknowledgment provided by agent mode or a subclass. */
// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- An emitted field would shadow legacy subclass hooks; the merged method is optional.
export interface WebSocketConnector {
  /** Agent-mode acknowledgment of canonical application, followed by the run's terminal event. */
  applicationSettled?(
    settlement: ApplicationSettlement,
    signal?: AbortSignal,
  ): Promise<void>;
}

/**
 * WebSocket connector for real-time bidirectional communication.
 *
 * This connector is a thin wrapper around the WebSocket API. It:
 * - Opens/closes WebSocket connections
 * - Sends/receives messages with request/response correlation
 * - Reports transport events via `subscribe()`
 *
 * State management, retry logic, and circuit breaker patterns are handled
 * by ConnectionManager which consumes the transport events.
 *
 * @example
 * ```typescript
 * import { ConnectionManager, WebSocketConnector } from '@maelstrom-co/client';
 *
 * const connector = new WebSocketConnector({
 *   url: 'wss://api.example.com/ws',
 * });
 *
 * const manager = new ConnectionManager(store, connector);
 * await manager.connect(); // ConnectionManager handles state & retries
 * ```
 */
export class WebSocketConnector implements AcknowledgedAssistantConnector {
  readonly #url: string;
  readonly #timeout: number;
  readonly #connectTimeoutMs: number;
  readonly #onOpen:
    | ((send: (data: string) => void, sessionId: SessionId) => void)
    | undefined;
  readonly #onFrame: WebSocketConnectorOptions['onFrame'];
  readonly #heartbeatIntervalMs: number | undefined;
  readonly #agent?: NativeAgentExchange;

  readonly capabilities: ConnectorCapabilities = {
    voice: false,
    streaming: true,
    stateful: true,
  };

  #ws: WebSocket | null = null;
  // Tracks an in-flight connect() so a second call while CONNECTING reuses
  // it instead of constructing another socket. Cleared once that attempt
  // settles, success or failure — but only by the attempt still holding this
  // field, never by one a later connect() has already superseded.
  #connectPromise: Promise<void> | null = null;
  // Identifies the socket a close event is allowed to act on. Unlike `#ws`
  // (which `disconnect()` nulls immediately, before the browser's close
  // event for that same socket has actually fired), this is only ever
  // reassigned by `connect()` -- so `disconnect()`'s own close event is
  // still recognized as live and reaches subscribers, while a *replaced*
  // socket's belated close (the StrictMode double-mount case below) is
  // still correctly ignored.
  #liveSocket: WebSocket | null = null;
  #sessionId: SessionId | null = null;
  #diagnosticListeners = new Set<(event: DiagnosticEvent) => void>();
  #diagnosticContent = false;
  /** Observes optional server traces and enables forwarding only while subscribed. */
  subscribeDiagnostics(listener: (event: DiagnosticEvent) => void): () => void {
    this.#diagnosticListeners.add(listener);
    this.#sendDiagnosticSubscription();
    return () => {
      this.#diagnosticListeners.delete(listener);
      this.#sendDiagnosticSubscription();
    };
  }
  /** Enables server content forwarding only for an explicit local capture. */
  setDiagnosticContent(enabled: boolean): void {
    this.#diagnosticContent = enabled;
    this.#sendDiagnosticSubscription();
  }
  #sendDiagnosticSubscription(): void {
    if (this.#ws?.readyState !== WebSocket.OPEN || !this.#sessionId) return;
    try {
      this.#ws.send(
        JSON.stringify({
          type: 'client.diagnostics.subscribe',
          id: crypto.randomUUID(),
          sessionId: this.#sessionId,
          enabled: this.#diagnosticListeners.size > 0,
          includeContent: this.#diagnosticContent,
        }),
      );
    } catch {
      /* A closed diagnostic subscription cannot change transport behavior. */
    }
  }
  #correlator = new RequestCorrelator();
  // Separate correlator so getHistory replies (typed as SessionHistoryEntry[]) cannot
  // collide with chart_request replies (typed as MaelstromResponse) on the
  // shared MessageId space, and so each correlator stays strongly typed.
  #historyCorrelator = new RequestCorrelator<readonly SessionHistoryEntry[]>();
  #assistantCorrelator = new RequestCorrelator<AssistantMessageOutcome>();
  #handlers = new Set<(event: ConnectorEvent) => void>();
  #engineEventHandlers = new Set<(event: AgentEvent) => void>();
  #heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  // Pings sent since the last pong was seen. Reset to 0 whenever a pong
  // arrives; checked (and incremented) on every heartbeat tick.
  #missedHeartbeats = 0;

  constructor(options: WebSocketConnectorOptions) {
    this.#url = options.url;
    this.#timeout = options.timeout ?? 30000;
    if (options.protocol === 'agent') {
      if (
        !Number.isFinite(this.#timeout) ||
        this.#timeout <= 0 ||
        this.#timeout > 2 ** 31 - 1
      )
        throw new Error(
          'WebSocketConnector: agent timeout must be finite and positive',
        );
      const agent = new NativeAgentExchange(this.#timeout, (message) => {
        if (
          this.#ws?.readyState !== WebSocket.OPEN ||
          message.sessionId !== this.#sessionId
        )
          throw new Error('Native agent transport is unavailable');
        const socket = this.#ws;
        const frame = encodeEnvelope(message);
        return () => socket.send(frame);
      });
      this.#agent = agent;
      this.applicationSettled = (settlement, signal) =>
        agent.settle(settlement, signal);
    }
    this.#connectTimeoutMs = options.connectTimeoutMs ?? 10_000;
    this.#onOpen = options.onOpen;
    this.#onFrame = options.onFrame;
    if (
      options.heartbeatIntervalMs !== undefined &&
      !(
        Number.isFinite(options.heartbeatIntervalMs) &&
        options.heartbeatIntervalMs > 0
      )
    ) {
      // Guards a footgun in exported API, not a live incident: no current
      // caller passes anything but a hardcoded 30_000 or undefined. Left
      // unvalidated, 0/negative/NaN get handed straight to setInterval,
      // which coerces them to an effectively-immediate timer (flooding pings
      // at the server), and Infinity never fires at all.
      throw new Error(
        `WebSocketConnector: heartbeatIntervalMs must be a finite positive number or undefined, got ${options.heartbeatIntervalMs}`,
      );
    }
    this.#heartbeatIntervalMs = options.heartbeatIntervalMs;
  }

  /**
   * Establishes WebSocket connection.
   * Throws on failure — ConnectionManager will handle retries.
   *
   * Idempotent only for the SAME `sessionId`: a second call for that session
   * while a socket is already open or connecting is a no-op (open) or joins
   * the in-flight attempt (connecting) instead of constructing another
   * `WebSocket`, since the underlying socket assignment below does not
   * itself guard against overwriting a live one. A call with a DIFFERENT
   * `sessionId` is never idempotent — it always reassigns `#sessionId` and
   * dials a fresh socket, even over one that is open or connecting, because
   * silently keeping the old session would leave `#sessionId` (embedded in
   * outbound envelopes such as `assistant_message`) pointing at a session
   * this call was explicitly asked to move away from.
   */
  async connect(sessionId: SessionId): Promise<void> {
    this.#agent?.assertAvailable();
    if (this.#sessionId === sessionId) {
      if (this.#ws?.readyState === WebSocket.OPEN) return;
      if (
        this.#ws?.readyState === WebSocket.CONNECTING &&
        this.#connectPromise
      ) {
        return this.#connectPromise;
      }
    }

    this.#agent?.interrupt(
      new Error('Native agent connection replaced with unfinished work'),
    );
    this.#agent?.assertAvailable();
    this.#sessionId = sessionId;
    const attempt = new Promise<void>((resolve, reject) => {
      try {
        this.#ws = new WebSocket(this.#url);
        const socket = this.#ws;
        this.#liveSocket = this.#ws;
        this.#agent?.resetCompleted();

        const timeoutId = setTimeout(() => {
          cleanup();
          socket.close();
          if (this.#ws === socket) this.#ws = null;
          reject(
            new Error(
              `WebSocket connection timed out after ${this.#connectTimeoutMs}ms`,
            ),
          );
        }, this.#connectTimeoutMs);

        const onOpen = () => {
          cleanup();
          if (this.#ws !== socket) {
            socket.close();
            if (this.#agent)
              reject(new Error('WebSocket connection superseded'));
            else resolve();
            return;
          }
          try {
            this.#onOpen?.((data) => socket.send(data), sessionId);
            if (this.#diagnosticListeners.size)
              this.#sendDiagnosticSubscription();
          } catch (err) {
            // cleanup() already tore down the open/error/close listeners, so a
            // throw here has no other path back to the promise — without this
            // catch, connect() hangs in 'connecting' forever instead of
            // rejecting.
            socket.close();
            if (this.#ws === socket) this.#ws = null;
            reject(toError(err));
            return;
          }
          this.#setupEventHandlers();
          this.#startHeartbeat();
          resolve();
        };

        const onError = () => {
          cleanup();
          reject(new Error('WebSocket connection error'));
        };

        const onClose = () => {
          cleanup();
          reject(new Error('WebSocket closed during connection'));
        };

        const cleanup = () => {
          clearTimeout(timeoutId);
          socket.removeEventListener('open', onOpen);
          socket.removeEventListener('error', onError);
          socket.removeEventListener('close', onClose);
        };

        this.#ws.addEventListener('open', onOpen);
        this.#ws.addEventListener('error', onError);
        this.#ws.addEventListener('close', onClose);
      } catch (err) {
        reject(toError(err));
      }
    });

    // Only the attempt that still owns the field may clear it. A call for a
    // different session dials fresh over an in-flight one (never idempotent,
    // per the contract above), so an unconditional clear would let the
    // superseded attempt's settle erase the live attempt's join point — and
    // the CONNECTING branch above would then fall through and construct
    // another socket over `#ws`. The callback runs after `settled` is
    // initialised, so the self-reference is safe.
    const settled: Promise<void> = attempt.finally(() => {
      if (this.#connectPromise === settled) this.#connectPromise = null;
    });
    this.#connectPromise = settled;
    return settled;
  }

  /**
   * Closes the WebSocket connection and rejects all pending requests.
   */
  async disconnect(): Promise<void> {
    this.#stopHeartbeat();
    const disconnected = new Error('Disconnected');
    this.#agent?.interrupt(disconnected);
    this.#correlator.rejectAll(disconnected);
    this.#historyCorrelator.rejectAll(disconnected);
    this.#assistantCorrelator.rejectAll(disconnected);
    if (this.#ws) {
      // Explicit 1000, not a bare close(): closing without a status code
      // sends an empty close frame, and the resulting close event reports
      // 1005 ("no status received"). Now that this socket's own close
      // reaches subscribers, that would surface an intentional disconnect
      // as `clean: false` — the shape reserved for a connection that died
      // on its own, and the one auto-reconnect keys off.
      this.#ws.close(1000);
      this.#ws = null;
    }
  }

  /**
   * Insert an assistant message and wait for the correlated
   * {@link AssistantMessageOutcome} from `engine.assistant_message.result`.
   *
   * Unlike {@link addAssistantMessage}, this sends the opt-in
   * `client.assistant_message.acknowledged` envelope. A server that predates
   * that envelope may reject it with a correlated `engine.error` or stay
   * silent; those paths reject promptly or at the bounded timeout rather than
   * being mistaken for successful persistence.
   *
   * Correlation uses `message.id` as `requestId` and times out after the
   * connector `timeout` (default 30s).
   *
   * @throws If the WebSocket is disconnected or the session is not yet
   *   established, or if construction rejects malformed message content.
   * @throws If `WebSocket.send` fails while enqueueing the frame; the pending
   *   correlator is cleared before the returned promise rejects.
   * @throws {WireEngineError} If the engine reports a correlated
   *   `engine.error`.
   * @throws If the socket closes before the result arrives, or if the
   *   acknowledgement times out.
   */
  async addAssistantMessageAcknowledged(
    message: AssistantMessage,
  ): Promise<AssistantMessageOutcome> {
    if (!this.#ws || this.#ws.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket not connected');
    }
    if (this.#sessionId === null) {
      throw new Error(
        'WebSocketConnector.addAssistantMessageAcknowledged called before connect() completed',
      );
    }
    const promise = this.#assistantCorrelator.create(message.id, this.#timeout);
    try {
      this.#ws.send(
        encodeEnvelope(
          AcknowledgedAssistantMessage({
            sessionId: this.#sessionId,
            content: message.message,
            id: message.id,
          }),
        ),
      );
    } catch (error) {
      // Reject the correlator (and return its promise) so a send failure does
      // not strand a pending entry until timeout or leave an unhandled
      // rejection beside a thrown error.
      this.#assistantCorrelator.reject(message.id, toError(error));
      return promise;
    }
    return promise;
  }

  /**
   * Send one {@link AgentInput} as a `client.agent.input` frame for the
   * connected session. Resolves once the socket accepted the frame and does
   * not wait for any {@link AgentEvent}.
   *
   * @throws {ConnectorError} With kind `transport` when the socket is not
   *   open or no session is established yet.
   * @throws {AgentWireUnsupportedError} In client-dispatched agent mode.
   * @throws If `WebSocket.send` fails.
   *
   * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
   */
  async sendInput(input: AgentInput): Promise<void> {
    if (this.#agent)
      throw new AgentWireUnsupportedError(
        'Client-dispatched agent mode requires Orchestrator intent requests',
      );
    if (!this.#ws || this.#ws.readyState !== WebSocket.OPEN) {
      throw new ConnectorError('transport', 'WebSocket not connected');
    }
    if (this.#sessionId === null) {
      throw new ConnectorError(
        'transport',
        'WebSocketConnector.sendInput called before connect() completed',
      );
    }
    this.#ws.send(
      encodeEnvelope(
        AgentInputMessage({
          sessionId: this.#sessionId,
          id: input.type === 'ui_applied' ? input.acknowledgmentId : undefined,
          input,
        }),
      ),
    );
  }

  /**
   * Subscribe to {@link AgentEvent}s the engine sends over this socket.
   * Only events from the currently connected socket are delivered, so events
   * from a replaced or disconnected socket are dropped. A throwing handler is
   * logged and does not affect other handlers. Client-dispatched agent mode
   * consumes request events internally. History still reaches these handlers.
   *
   * @experimental The agent loop is experimental in 0.3 and may change in any minor release.
   */
  onEvent(handler: (event: AgentEvent) => void): Unsubscribe {
    this.#engineEventHandlers.add(handler);
    return () => {
      this.#engineEventHandlers.delete(handler);
    };
  }

  /**
   * Subscribe to transport-level events (disconnected, error).
   */
  subscribe(handler: (event: ConnectorEvent) => void): Unsubscribe {
    this.#handlers.add(handler);
    return () => {
      this.#handlers.delete(handler);
    };
  }

  /**
   * Sends a chart_request envelope and waits for the correlated response.
   *
   * In agent mode, the socket retires completed and safely refused input IDs.
   * A later explicit request needs a fresh input ID and a fresh Chart
   * snapshot. Reusing a retired ID rejects locally without sending.
   */
  async process(message: ChartRequestMessage): Promise<MaelstromResponse> {
    this.#agent?.assertAvailable();
    if (!this.#ws || this.#ws.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket not connected');
    }

    if (this.#agent) {
      if (message.sessionId !== this.#sessionId)
        throw new Error('Native agent request belongs to a different session');
      return this.#agent.process(message, this);
    }
    const promise = this.#correlator.create(message.id, this.#timeout);
    this.#ws.send(encodeEnvelope(message));
    return promise;
  }

  /**
   * Sends an assistant message to the server.
   * Fire-and-forget: sends the legacy `assistant_message` envelope, for which
   * the server sends no result frame, and resolves after the socket accepts the
   * send. Use {@link addAssistantMessageAcknowledged} when persistence must be
   * confirmed before a dependent side effect.
   * Throws if the WebSocket is not connected, construction rejects malformed
   * content, or the socket cannot accept the send. Later Engine insertion
   * failures are intentionally unobservable on this legacy path.
   *
   * Translates the connector-facing {@link AssistantMessage} into the real
   * `assistant_message` envelope via {@link AssistantInjectionMessage} so the
   * frame goes through the same codec as every other send. The smart
   * constructor stamps a `Date.now()` epoch timestamp — the previous bespoke
   * frame used `performance.now()` (a monotonic clock offset from an arbitrary
   * origin), which is not a wall-clock time. A compatible server sends no frame
   * for insertion success or failure, so this method cannot observe either.
   */
  async addAssistantMessage(message: AssistantMessage): Promise<void> {
    if (!this.#ws || this.#ws.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket not connected');
    }
    if (this.#sessionId === null) {
      throw new Error(
        'WebSocketConnector.addAssistantMessage called before connect() completed',
      );
    }

    this.#ws.send(
      encodeEnvelope(
        AssistantInjectionMessage({
          sessionId: this.#sessionId,
          content: message.message,
          id: message.id,
        }),
      ),
    );
  }

  /**
   * Sends a `client.history.get` request and waits for the correlated
   * `engine.history.response`. Correlation goes through `#historyCorrelator`
   * (typed for `SessionHistoryEntry[]`) so the response can't be misrouted
   * to `process()`'s `MaelstromResponse` correlator even if the freshly
   * generated request id happens to collide with an in-flight chart request.
   */
  async getHistory(
    sessionId: SessionId,
  ): Promise<readonly SessionHistoryEntry[]> {
    if (!this.#ws || this.#ws.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket not connected');
    }
    const requestId = MessageId();
    const promise = this.#historyCorrelator.create(requestId, this.#timeout);
    this.#ws.send(
      encodeEnvelope(HistoryGetMessage({ sessionId, id: requestId })),
    );
    return promise;
  }

  #startHeartbeat(): void {
    if (this.#heartbeatIntervalMs === undefined) return;
    this.#stopHeartbeat();
    this.#heartbeatTimer = setInterval(() => {
      if (this.#ws?.readyState !== WebSocket.OPEN) return;

      if (this.#missedHeartbeats >= MAX_MISSED_HEARTBEATS) {
        // readyState still reports OPEN and no onclose has fired on its
        // own — exactly the failure this heartbeat exists to catch (a
        // network path that drops silently: no TCP FIN reaches the
        // browser). Closing it ourselves is what makes the existing
        // onclose → `disconnected` → auto-reconnect path run at all;
        // without this, pings fire into the void forever and every intent
        // sits in RequestCorrelator until its own 30s timeout.
        this.#ws.close();
        return;
      }

      this.#missedHeartbeats++;
      this.#ws.send(HEARTBEAT_PING_FRAME);
    }, this.#heartbeatIntervalMs);
  }

  #stopHeartbeat(): void {
    if (this.#heartbeatTimer) {
      clearInterval(this.#heartbeatTimer);
      this.#heartbeatTimer = null;
    }
    this.#missedHeartbeats = 0;
  }

  #setupEventHandlers(): void {
    if (!this.#ws) return;
    // Captured by identity, not read back through `this.#ws`: if this
    // connector ever holds two sockets in sequence (React StrictMode's dev
    // double-mount shares a memoized connector between a disposed and
    // replacement Orchestrator), a delayed close event from the superseded
    // socket must not be able to act on the live one just because `this.#ws`
    // has moved on by the time the event fires.
    const socket = this.#ws;
    // Captured for the same reason as `socket`, and it has to be both: a
    // later connect() with a DIFFERENT session overwrites `#sessionId` too,
    // so answering over the right socket with the wrong session id is just a
    // subtler version of the same bug. A host handshake replying with the
    // newer session would re-key the older connection to a session it does
    // not belong to. Assigned by connect() before this method runs.
    const sessionId = this.#sessionId;

    socket.onmessage = (event) => {
      // `socket`/`sessionId`, not the live fields: a frame must be answered
      // over the connection that delivered it, as the connection it was.
      this.#handleMessage(event, socket, sessionId);
    };

    socket.onclose = (event) => {
      // Ignore a close event from a socket a later connect() has already
      // replaced — without this, a superseded socket's delayed close would
      // clear the live socket's heartbeat, reject the live socket's pending
      // requests, and emit a spurious `disconnected` that drives an
      // unnecessary reconnect. Checked against `#liveSocket`, not `#ws`:
      // `disconnect()` nulls `#ws` synchronously, before this socket's own
      // close event fires, so comparing against `#ws` here would also
      // swallow every intentional disconnect's `disconnected` notification.
      if (socket !== this.#liveSocket) return;

      // An unexpected close leaves ConnectionManager's auto-reconnect
      // pending; stop here so the timer doesn't keep firing sends at a
      // socket that's already gone.
      this.#stopHeartbeat();
      const closed = new Error('WebSocket closed');
      this.#agent?.interrupt(closed);
      this.#correlator.rejectAll(closed);
      this.#historyCorrelator.rejectAll(closed);
      this.#assistantCorrelator.rejectAll(closed);
      // The close-code taxonomy lives in @maelstrom-co/connectors so the
      // server side closes with codes whose meaning the client actually
      // assumes — one shared mapping instead of two that can drift.
      const classification = classifyCloseCode(event.code);
      this.#handlers.forEach((h) => {
        h({
          type: 'disconnected',
          clean: classification.clean,
          message: event.reason || `Connection closed with code ${event.code}`,
          ...(classification.retryable ? {} : { retryable: false }),
        });
      });
    };

    socket.onerror = () => {
      this.#handlers.forEach((h) => {
        h({ type: 'error', error: new Error('WebSocket error occurred') });
      });
    };
  }

  #handleMessage(
    event: MessageEvent,
    socket: WebSocket,
    sessionId: SessionId | null,
  ): void {
    if (this.#agent && socket !== this.#ws) return;
    // heartbeat.pong is transport-level, not part of the protocol envelope
    // union by design — decodeServerEnvelope would reject it as undecodable.
    // Only intercept it when the heartbeat option is active, so a stray pong
    // with heartbeat disabled still falls through to the normal (warning) path.
    if (
      this.#heartbeatIntervalMs !== undefined &&
      this.#isHeartbeatPong(event.data)
    ) {
      this.#missedHeartbeats = 0;
      return;
    }

    // After the pong check (the connector owns that frame) and before the
    // codec, which would reject any non-envelope frame as undecodable.
    // sessionId is non-null here: a message can only arrive on a socket that
    // connect() opened, and connect() assigns it first.
    if (this.#onFrame !== undefined && sessionId !== null) {
      let consumed = false;
      try {
        consumed = this.#onFrame(
          String(event.data),
          // The delivering socket, captured by identity — NOT `this.#ws`,
          // which a later connect() may already have moved on to. onFrame
          // exists to answer server-initiated frames, so a reply routed to
          // the replacement socket would leave the asking socket waiting
          // forever while the new one fields a response to a question it
          // never asked. Same hazard `onclose` guards against above.
          (data) => socket.send(data),
          sessionId,
          socket === this.#ws,
        );
      } catch (error) {
        // A consumer hook is arbitrary code. Letting it throw would escape
        // `onmessage` as an unhandled rejection AND skip envelope decoding
        // for this frame, so one bad hook silently drops protocol traffic
        // the connector could otherwise have delivered. Fall through
        // instead: worst case the codec rejects it and reports properly.
        console.warn(
          '[WebSocketConnector] onFrame threw; falling through to envelope decoding',
          error,
        );
      }
      if (consumed) return;
    }

    // The codec owns parse + schema validation: a malformed JSON string or a
    // frame that violates the ServerEnvelope contract comes back as an Err
    // instead of throwing, so there is no outer try/catch here.
    const decoded = decodeServerEnvelope(event.data);
    if (isErr(decoded)) {
      this.#agent?.interrupt(decoded.error);
      this.#handleDecodeFailure(event.data, decoded.error);
      return;
    }

    const envelope = decoded.value;
    if (
      this.#agent &&
      'sessionId' in envelope &&
      envelope.sessionId !== this.#sessionId
    ) {
      if (envelope.type === 'engine.error' && envelope.requestId !== undefined)
        this.#historyCorrelator.reject(
          envelope.requestId,
          new WireEngineError(envelope.error, envelope.code),
        );
      return;
    }
    switch (envelope.type) {
      case 'engine.diagnostics.event': {
        if (socket !== this.#ws || envelope.event.sessionId !== this.#sessionId)
          return;
        for (const listener of this.#diagnosticListeners) {
          try {
            listener(envelope.event);
          } catch {
            /* Optional observer. */
          }
        }
        return;
      }
      case 'engine.maelstrom.response': {
        if (this.#agent) {
          this.#agent.interrupt(
            new Error('Legacy response received on native agent route'),
          );
          return;
        }
        // requestId is already a branded MessageId from the codec, and the
        // response is schema-validated — the first point in the client where
        // a MaelstromResponse is guaranteed well-formed before it resolves.
        const resolved = this.#correlator.resolve(
          envelope.requestId,
          envelope.response,
        );
        if (!resolved) {
          console.warn(
            `[WebSocketConnector] engine.maelstrom.response with no pending request: requestId=${envelope.requestId}`,
          );
        }
        return;
      }

      case 'engine.history.response': {
        const resolved = this.#historyCorrelator.resolve(
          envelope.requestId,
          envelope.entries,
        );
        if (!resolved) {
          console.warn(
            `[WebSocketConnector] engine.history.response with no pending request: requestId=${envelope.requestId}`,
          );
        }
        return;
      }

      case 'engine.assistant_message.result': {
        const resolved = this.#assistantCorrelator.resolve(
          envelope.requestId,
          envelope.outcome,
        );
        if (resolved) return;
        console.warn(
          `[WebSocketConnector] engine.assistant_message.result with no pending request: requestId=${envelope.requestId}`,
        );
        return;
      }

      case 'engine.error': {
        this.#agent?.wireError(
          envelope.requestId,
          new WireEngineError(envelope.error, envelope.code),
        );
        if (envelope.requestId === undefined) {
          // A stream-level fault the host could not correlate to a request
          // (e.g. it failed before recovering an id). Nothing to reject.
          console.warn(
            `[WebSocketConnector] engine.error with no requestId: error=${envelope.error}`,
          );
          return;
        }
        // engine.error is shared across response types — reject both
        // correlators unconditionally so that if a request id happens to be
        // pending in both (the typed-isolation rationale of #historyCorrelator
        // assumes such collisions are possible), each caller observes the
        // error rather than silently waiting until its own timeout fires.
        // reject() is a no-op for unknown ids, so the redundant call is free.
        const error = new WireEngineError(envelope.error, envelope.code);
        const inChart = this.#correlator.reject(envelope.requestId, error);
        const inHistory = this.#historyCorrelator.reject(
          envelope.requestId,
          error,
        );
        const inAssistant = this.#assistantCorrelator.reject(
          envelope.requestId,
          error,
        );
        if (!inChart && !inHistory && !inAssistant) {
          // Most likely cause: post-timeout server failure delivery. The
          // chart/history paths warn on the same condition; symmetry here
          // keeps a real diagnostic from being silently swallowed.
          console.warn(
            `[WebSocketConnector] engine.error with no pending request: requestId=${envelope.requestId} error=${error.message}`,
          );
        }
        return;
      }

      case 'engine.agent.event': {
        if (this.#agent) {
          this.#agent.receive(envelope.event);
          if (envelope.event.type !== 'history') return;
        }
        for (const handler of [...this.#engineEventHandlers]) {
          if (socket !== this.#ws) return;
          if (!this.#engineEventHandlers.has(handler)) continue;
          try {
            handler(envelope.event);
          } catch (error) {
            console.warn(
              `[WebSocketConnector] agent event handler threw: event=${envelope.event.type}`,
              error,
            );
          }
        }
        return;
      }

      default: {
        const unhandled: never = envelope;
        console.warn(
          `[WebSocketConnector] unhandled server frame: type=${(unhandled as { type: string }).type}`,
        );
        return;
      }
    }
  }

  /**
   * A frame that failed to decode used to be trusted silently. Now it rejects
   * the pending request it correlates to: a malformed `engine.maelstrom.response`
   * fails the pending `process()` promise with the {@link EnvelopeError} rather
   * than stranding it until timeout. The id is recovered directly from the raw
   * frame because the typed envelope — the normal source of `requestId` — is
   * exactly what could not be produced.
   */
  #handleDecodeFailure(raw: unknown, error: EnvelopeError): void {
    const requestId = this.#recoverRequestId(raw);
    if (requestId === undefined) {
      console.warn(`[WebSocketConnector] undecodable frame: ${error.message}`);
      return;
    }
    const inChart = this.#correlator.reject(requestId, error);
    const inHistory = this.#historyCorrelator.reject(requestId, error);
    const inAssistant = this.#assistantCorrelator.reject(requestId, error);
    if (!inChart && !inHistory && !inAssistant) {
      console.warn(
        `[WebSocketConnector] undecodable frame with no pending request: requestId=${requestId}: ${error.message}`,
      );
    }
  }

  // Minimal, best-effort check — text frames only, mirroring #recoverRequestId's
  // style. A non-string payload (Blob/ArrayBuffer) or non-JSON text simply
  // isn't a heartbeat frame and falls through to the normal decode path.
  #isHeartbeatPong(raw: unknown): boolean {
    if (typeof raw !== 'string') return false;
    try {
      return isHeartbeatPongFrame(JSON.parse(raw));
    } catch {
      return false;
    }
  }

  // Best-effort correlation recovery for a frame the codec rejected. Server
  // envelopes carry `requestId` (not `id`); a whitespace-only value is skipped
  // because the MessageId brand rejects it and it correlates to nothing.
  #recoverRequestId(raw: unknown): MessageIdType | undefined {
    let value: unknown = raw;
    if (typeof raw === 'string') {
      try {
        value = JSON.parse(raw);
      } catch {
        return undefined;
      }
    } else if (raw instanceof Uint8Array) {
      try {
        value = JSON.parse(new TextDecoder().decode(raw));
      } catch {
        return undefined;
      }
    }

    if (typeof value !== 'object' || value === null) return undefined;
    const requestId = (value as Record<string, unknown>).requestId;
    if (typeof requestId === 'string' && requestId.trim().length > 0) {
      return MessageId(requestId);
    }
    return undefined;
  }
}
