import type {
  SessionId,
  AgentInput,
  AgentEvent,
  ChartRequestMessage,
  MaelstromResponse,
  SessionHistoryEntry,
  MessageId as MessageIdType,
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
} from '@maelstrom-co/protocol';

import type { Unsubscribe } from '../../types.js';
import { RequestCorrelator } from '../../utils/request-correlator.js';
import {
  ConnectorError,
  connectorAttempt,
  type ConnectorAttempt,
  WireEngineError,
  type ConnectorEvent,
  type AcknowledgedAssistantConnector,
  type AssistantMessage,
  type AssistantMessageOutcome,
} from '../connector.types.js';
import {
  readSessionTokenResult,
  serializeSessionAuthentication,
  type SessionTokenResult,
} from '../session-token.js';

/** Token-only Cloud transport configuration; lifecycle authorization happens explicitly before construction. */
export interface CloudConnectorOptions {
  /** Absolute, query-free /connect WSS base URL; cleartext WS is limited to parsed loopback hosts. */
  url: string;
  /** Public routing scope, required by native Cloud ingress; omission preserves query-free transport compatibility. Resource IDs may appear in URL logs. */
  readonly projectId?: string;
  /** Exact caller-owned identity independently matched against retained authority. */
  sessionId: string;
  /** Retained in-memory authority; never sent through URL, subprotocol or cookie options. */
  sessionToken: Readonly<SessionTokenResult>;
  /** Positive response-correlation timeout in milliseconds, at most 2_147_483_647; not the fixed admission deadline. */
  timeout?: number;
}

/** Server-assigned, token-free admission metadata; resume never means execution replay. */
export interface CloudReady {
  /** Admission receipt discriminator. */
  readonly type: 'runtime.ready';
  /** Frozen admission protocol. */
  readonly protocol: 'session-token-v1';
  /** Server-assigned project scope, not independently verified by the browser. */
  readonly projectId: string;
  /** Exact admitted caller identity. */
  readonly sessionId: string;
  /** Server-assigned lifecycle generation. */
  readonly lifecycleGeneration: number;
  /** Identity of this native connection. */
  readonly connectionId: string;
  /** Server-assigned connection binding revision. */
  readonly bindingRevision: number;
  /** Generation of the retained token. */
  readonly tokenGeneration: number;
  /** Original token expiry in Unix epoch milliseconds; never extended by receipt. */
  readonly expiresAt: number;
  /** Whether saved history exists, never permission to replay work. */
  readonly resume: boolean;
}

/** Observable permission gate, separate from whether the native socket remains admitted. */
export type CloudAuthorization =
  | {
      /** Current authority is usable. */ readonly state: 'active';
      /** Validity receipt, not ongoing freshness proof. */ readonly reason: 'valid';
    }
  | {
      /** Protected use/delivery is blocked without vacating the socket. */ readonly state: 'paused';
      /** Reason authority is unusable. */ readonly reason:
        | 'expired'
        | 'authority_stale'
        | 'authority_unavailable';
    }
  | {
      /** Confirmed denial latches for this retained authority. */ readonly state: 'denied';
      /** Denial cannot be undone by an active control. */ readonly reason: 'denied';
    };

const admissionMessages = {
  session_occupied: 'Session connection is occupied.',
  denied: 'Session access denied.',
  not_found: 'Session not found.',
  invalid_request: 'Invalid session admission.',
  temporary_failure: 'Session admission temporarily unavailable.',
  bootstrap_timeout: 'Session admission timed out.',
} as const;
/** Transport admission outcomes, distinct from the five callback error codes. */
export type CloudAdmissionErrorCode = keyof typeof admissionMessages;
/** Sanitized transport outcome with opt-in automatic-retry evidence. */
export class CloudAdmissionError extends ConnectorError {
  /** Creates a fixed-message admission failure without a raw reason or cause. */
  constructor(
    /** Bounded transport outcome. */ readonly code: CloudAdmissionErrorCode,
  ) {
    if (typeof code !== 'string' || !Object.hasOwn(admissionMessages, code))
      throw new ConnectorError(
        'invalid_response',
        'Invalid session admission.',
        { retryable: false },
      );
    super(
      code === 'invalid_request'
        ? 'invalid_response'
        : code === 'bootstrap_timeout'
          ? 'timeout'
          : 'transport',
      admissionMessages[code],
      {
        retryable: code === 'temporary_failure' || code === 'bootstrap_timeout',
      },
    );
    this.name = 'CloudAdmissionError';
  }
}

type Attempt = {
  retirement: ConnectorEvent | null;
  handlers: Set<(event: ConnectorEvent) => void>;
  socket: WebSocket | null;
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
  admitted: boolean;
  sent: boolean;
  deadline: number;
  bootstrapTimer: ReturnType<typeof setTimeout> | null;
  expiryTimer: ReturnType<typeof setTimeout> | null;
};

/**
 * Dedicated token-only transport; OPEN is not readiness and transport completion
 * is not Action settlement. Terminal recovery requires a new owning manager or
 * Orchestrator, not connector swap alone. Disposal does not prove remote vacancy.
 * Retained usable authority can be reused for explicit transport recovery;
 * denied/expired authority requires a separately explicit authorization action.
 * Browser ambient cookies cannot be suppressed here; servers must not accept cookie authority.
 */
export class CloudConnector implements AcknowledgedAssistantConnector {
  /** The transport carries shared Engine traffic without provider-specific voice or heartbeat behavior. */
  readonly capabilities = Object.freeze({
    voice: false,
    streaming: true,
    stateful: true,
  });
  readonly #timeout: number;
  readonly #chart = new RequestCorrelator();
  readonly #history = new RequestCorrelator<readonly SessionHistoryEntry[]>();
  readonly #assistant = new RequestCorrelator<AssistantMessageOutcome>();
  readonly #agentHandlers = new Set<(event: AgentEvent) => void>();
  readonly #url: string;
  readonly #projectId: string | undefined;
  readonly #token: Readonly<SessionTokenResult>;
  #attempt: Attempt | null = null;
  #ready: Readonly<CloudReady> | null = null;
  #binding: Readonly<CloudReady> | null = null;
  #authorization: Readonly<CloudAuthorization> | null = null;
  #expired = false;
  #denied = false;
  #terminal: ConnectorError | null = null;
  #retiring = 0;
  #lastDisconnect: Extract<ConnectorEvent, { type: 'disconnected' }> | null =
    null;
  #handlers = new Set<(event: ConnectorEvent) => void>();
  #authorizationHandlers = new Set<
    (authorization: Readonly<CloudAuthorization>) => void
  >();

  /** Snapshots caller input; no authorization callback or lifecycle operation is accepted. */
  constructor(options: CloudConnectorOptions) {
    try {
      if (
        !options ||
        Object.keys(options).some(
          (key) =>
            ![
              'url',
              'projectId',
              'sessionId',
              'sessionToken',
              'timeout',
            ].includes(key),
        )
      )
        throw new Error();
      const { url, projectId, sessionId, sessionToken, timeout } = options;
      const baseUrl = validateUrl(url);
      if (
        timeout !== undefined &&
        (!Number.isFinite(timeout) || timeout <= 0 || timeout > 2_147_483_647)
      )
        throw new Error();
      const token = readSessionTokenResult(sessionToken, sessionId, 0);
      if (!token) throw new Error();
      this.#url =
        projectId === undefined
          ? baseUrl
          : routingUrl(baseUrl, projectId, sessionId);
      this.#projectId = projectId;
      this.#token = token;
      this.#timeout = timeout ?? 30_000;
    } catch {
      throw new CloudAdmissionError('invalid_request');
    }
  }
  /** Current token-free native admission metadata, or null before/after admission. */
  get ready(): Readonly<CloudReady> | null {
    return this.#ready;
  }
  /** Current protected-use gate; a paused socket still occupies its server-side slot. */
  get authorization(): Readonly<CloudAuthorization> | null {
    return this.#authorization;
  }
  /** Observes authorization without persisting credentials or claiming CP freshness. */
  subscribeAuthorization(
    handler: (authorization: Readonly<CloudAuthorization>) => void,
  ): Unsubscribe {
    this.#authorizationHandlers.add(handler);
    return () => {
      this.#authorizationHandlers.delete(handler);
    };
  }
  /** Replays only a current transport disconnect across the readiness/subscription handoff gap. */
  subscribe(handler: (event: ConnectorEvent) => void): Unsubscribe {
    const registration = (event: ConnectorEvent) => handler(event);
    this.#handlers.add(registration);
    if (this.#lastDisconnect && this.#retiring === 0)
      notify(new Set([registration]), this.#lastDisconnect);
    return () => {
      this.#handlers.delete(registration);
    };
  }
  /** Joins only this exact session's pending/admitted connection; never acquires new authority. */
  connect(sessionId: SessionId): Promise<void> {
    return this[connectorAttempt](sessionId).ready;
  }
  /** Captures one dial; its retirement remains observable after replacement admission. */
  [connectorAttempt](sessionId: SessionId): ConnectorAttempt {
    const invalid =
      sessionId !== this.#token.sessionId
        ? new CloudAdmissionError('invalid_request')
        : (this.#authorityError() ?? this.#terminal);
    if (invalid)
      return { ready: Promise.reject(invalid), subscribe: () => () => {} };
    if (this.#attempt) return this.#attemptHandle(this.#attempt);
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    const attempt: Attempt = {
      retirement: null,
      handlers: new Set(),
      socket: null,
      promise,
      resolve,
      reject,
      admitted: false,
      sent: false,
      deadline: performance.now() + 5_000,
      bootstrapTimer: null,
      expiryTimer: null,
    };
    this.#attempt = attempt;
    this.#lastDisconnect = null;
    attempt.bootstrapTimer = setTimeout(() => {
      if (!this.#current(attempt) || attempt.admitted) return;
      this.#fail(
        attempt,
        this.#authorityError() ?? new CloudAdmissionError('bootstrap_timeout'),
      );
    }, 5_000);
    this.#scheduleExpiry(attempt);
    try {
      const socket = new WebSocket(this.#url);
      attempt.socket = socket;
      socket.addEventListener('open', () => this.#open(attempt));
      socket.onmessage = (event) => this.#receive(attempt, event.data);
      socket.onclose = (event) => {
        if (!this.#current(attempt)) return;
        this.#fail(
          attempt,
          this.#authorityError() ?? closeError(event.code),
          event.code === 1000,
        );
      };
      socket.onerror = () => {
        if (!this.#current(attempt)) return;
        this.#fail(
          attempt,
          this.#authorityError() ??
            new ConnectorError('transport', 'Cloud connection failed.', {
              retryable: true,
            }),
        );
      };
    } catch {
      if (this.#current(attempt))
        this.#fail(
          attempt,
          this.#authorityError() ??
            new ConnectorError('transport', 'Cloud connection failed.', {
              retryable: true,
            }),
        );
    }
    return this.#attemptHandle(attempt);
  }
  #attemptHandle(attempt: Attempt): ConnectorAttempt {
    return {
      ready: attempt.promise,
      subscribe: (handler) => {
        const registration = (event: ConnectorEvent) => handler(event);
        attempt.handlers.add(registration);
        if (attempt.retirement)
          notify(new Set([registration]), attempt.retirement);
        return () => {
          attempt.handlers.delete(registration);
        };
      },
    };
  }
  /** Retires local ownership and pending admission; this is not remote termination/vacancy evidence. */
  async disconnect(): Promise<void> {
    const attempt = this.#attempt;
    if (attempt)
      this.#fail(
        attempt,
        new ConnectorError('cancelled', 'Cloud connection disconnected.'),
        true,
      );
  }
  /** Sends one chart request and waits for its validated response, not settled UI/Action application. */
  async process(message: ChartRequestMessage): Promise<MaelstromResponse> {
    const { sessionId, id, timestamp, request } = message;
    const envelope: ChartRequestMessage = {
      type: 'chart_request',
      sessionId,
      id,
      timestamp,
      request,
    };
    const attempt = this.#gate(sessionId);
    return this.#correlate(attempt, this.#chart, id, () =>
      encodeEnvelope(envelope),
    );
  }
  /** Fetches only this bound session's authoritative history; no empty history is synthesized. */
  async getHistory(
    sessionId: SessionId,
  ): Promise<readonly SessionHistoryEntry[]> {
    const attempt = this.#gate(sessionId);
    const id = MessageId();
    return this.#correlate(attempt, this.#history, id, () =>
      encodeEnvelope(HistoryGetMessage({ sessionId, id })),
    );
  }
  /** Sends legacy assistant insertion once; acceptance by the socket is not persistence evidence. */
  async addAssistantMessage(message: AssistantMessage): Promise<void> {
    const attempt = this.#gate();
    this.#send(
      attempt,
      encodeEnvelope(
        AssistantInjectionMessage({
          sessionId: this.#token.sessionId as SessionId,
          content: message.message,
          id: message.id,
        }),
      ),
    );
  }
  /** Sends once and awaits the correlated inserted/deduped receipt; close never replays insertion. */
  async addAssistantMessageAcknowledged(
    message: AssistantMessage,
  ): Promise<AssistantMessageOutcome> {
    const attempt = this.#gate();
    const { id, message: content } = message;
    return this.#correlate(attempt, this.#assistant, id, () =>
      encodeEnvelope(
        AcknowledgedAssistantMessage({
          sessionId: this.#token.sessionId as SessionId,
          content,
          id,
        }),
      ),
    );
  }
  /** Sends one Agent input through the same admission/authorization gate; no work is queued or replayed. */
  async sendInput(input: AgentInput): Promise<void> {
    const attempt = this.#gate();
    this.#send(
      attempt,
      encodeEnvelope(
        AgentInputMessage({
          sessionId: this.#token.sessionId as SessionId,
          input,
        }),
      ),
    );
  }
  /** Observes validated current-session Agent events only while authority permits delivery. */
  onEvent(handler: (event: AgentEvent) => void): Unsubscribe {
    this.#agentHandlers.add(handler);
    return () => {
      this.#agentHandlers.delete(handler);
    };
  }
  #gate(sessionId: string = this.#token.sessionId): Attempt {
    if (sessionId !== this.#token.sessionId)
      throw new CloudAdmissionError('invalid_request');
    const error = this.#authorityError();
    if (error) throw error;
    const attempt = this.#attempt;
    if (
      !attempt?.admitted ||
      !this.#ready ||
      attempt.socket?.readyState !== WebSocket.OPEN
    )
      throw new ConnectorError('transport', 'Cloud connection is not ready.');
    if (this.#authorization?.state !== 'active')
      throw new ConnectorError('transport', 'Session authority paused.', {
        retryable: false,
      });
    return attempt;
  }
  #send(attempt: Attempt, raw: string): void {
    this.#gate();
    if (!this.#current(attempt))
      throw new ConnectorError('cancelled', 'Cloud connection retired.');
    try {
      attempt.socket?.send(raw);
    } catch {
      throw new ConnectorError('transport', 'Cloud send failed.');
    }
  }
  #correlate<T>(
    attempt: Attempt,
    correlator: RequestCorrelator<T>,
    id: MessageIdType,
    encode: () => string,
  ): Promise<T> {
    if (correlator.has(id))
      return Promise.reject(
        new ConnectorError(
          'invalid_response',
          'Cloud request is already pending.',
        ),
      );
    const promise = correlator
      .create(id, this.#timeout)
      .catch((error: unknown) => {
        if (error instanceof ConnectorError || error instanceof WireEngineError)
          throw error;
        throw new ConnectorError('timeout', 'Cloud response timed out.');
      });
    let raw: string;
    try {
      raw = encode();
    } catch {
      correlator.reject(
        id,
        new ConnectorError('invalid_response', 'Invalid Cloud request.'),
      );
      return promise;
    }
    try {
      this.#send(attempt, raw);
    } catch (error) {
      correlator.reject(id, error as Error);
    }
    return promise;
  }
  #rejectPending(error: Error): void {
    this.#chart.rejectAll(error);
    this.#history.rejectAll(error);
    this.#assistant.rejectAll(error);
  }
  #deliverable(attempt: Attempt): boolean {
    try {
      return this.#current(attempt) && this.#gate() === attempt;
    } catch {
      return false;
    }
  }
  #application(attempt: Attempt, raw: unknown): void {
    if (!this.#deliverable(attempt)) return;
    if (typeof raw !== 'string') {
      this.#fail(attempt, new CloudAdmissionError('invalid_request'));
      return;
    }
    const decoded = decodeServerEnvelope(raw);
    if (!this.#deliverable(attempt)) return;
    if (isErr(decoded)) {
      try {
        const value = JSON.parse(raw) as {
          type?: unknown;
          requestId?: unknown;
          sessionId?: unknown;
        };
        if (
          value?.sessionId !== undefined &&
          value.sessionId !== this.#token.sessionId
        )
          return;
        if (
          value &&
          typeof value.requestId === 'string' &&
          value.requestId.trim()
        ) {
          const id = MessageId(value.requestId);
          const error = new ConnectorError(
            'invalid_response',
            'Invalid Cloud response.',
          );
          switch (value.type) {
            case 'engine.maelstrom.response':
              this.#chart.reject(id, error);
              break;
            case 'engine.history.response':
              this.#history.reject(id, error);
              break;
            case 'engine.assistant_message.result':
              this.#assistant.reject(id, error);
              break;
            case 'engine.error':
              this.#chart.reject(id, error);
              this.#history.reject(id, error);
              this.#assistant.reject(id, error);
              break;
          }
        }
      } catch {
        /* Malformed uncorrelated input is never logged or delivered. */
      }
      return;
    }
    const envelope = decoded.value;
    switch (envelope.type) {
      case 'engine.maelstrom.response':
        if (
          envelope.sessionId !== undefined &&
          envelope.sessionId !== this.#token.sessionId
        )
          return;
        if (envelope.response.requestId !== envelope.requestId) {
          this.#chart.reject(
            envelope.requestId,
            new ConnectorError('invalid_response', 'Invalid Cloud response.'),
          );
          return;
        }
        this.#chart.resolve(envelope.requestId, envelope.response);
        return;
      case 'engine.history.response':
        if (
          envelope.entries.some(
            (entry) => entry.sessionId !== this.#token.sessionId,
          )
        ) {
          this.#history.reject(
            envelope.requestId,
            new ConnectorError('invalid_response', 'Invalid Cloud response.'),
          );
          return;
        }
        this.#history.resolve(envelope.requestId, envelope.entries);
        return;
      case 'engine.assistant_message.result':
        if (envelope.sessionId === this.#token.sessionId)
          this.#assistant.resolve(envelope.requestId, envelope.outcome);
        return;
      case 'engine.error': {
        if (
          envelope.requestId === undefined ||
          (envelope.sessionId !== undefined &&
            envelope.sessionId !== this.#token.sessionId)
        )
          return;
        const error = new WireEngineError(envelope.error, envelope.code);
        this.#chart.reject(envelope.requestId, error);
        this.#history.reject(envelope.requestId, error);
        this.#assistant.reject(envelope.requestId, error);
        return;
      }
      case 'engine.agent.event':
        if (
          envelope.sessionId === this.#token.sessionId &&
          (envelope.event.type !== 'history' ||
            envelope.event.entry.sessionId === this.#token.sessionId)
        )
          notify(this.#agentHandlers, envelope.event, () =>
            this.#deliverable(attempt),
          );
        return;
      case 'engine.diagnostics.event':
        return;
    }
  }
  #current(attempt: Attempt): boolean {
    return this.#attempt === attempt;
  }
  #authorityError(): ConnectorError | null {
    if (this.#denied) return new CloudAdmissionError('denied');
    if (this.#expired || this.#token.expiresAt <= Date.now()) {
      this.#expired = true;
      this.#setAuthorization({ state: 'paused', reason: 'expired' });
      const error = new ConnectorError(
        'transport',
        'Session authority expired.',
        { retryable: false },
      );
      const attempt = this.#attempt;
      if (attempt && !attempt.admitted) this.#fail(attempt, error);
      return error;
    }
    return null;
  }
  #setAuthorization(value: CloudAuthorization): void {
    if (
      this.#authorization?.state === value.state &&
      this.#authorization.reason === value.reason
    )
      return;
    this.#authorization = Object.freeze(value);
    if (value.state !== 'active') {
      this.#rejectPending(
        value.state === 'denied'
          ? new CloudAdmissionError('denied')
          : new ConnectorError(
              'transport',
              value.reason === 'expired'
                ? 'Session authority expired.'
                : 'Session authority paused.',
              { retryable: false },
            ),
      );
    }
    const snapshot = this.#authorization;
    notify(this.#authorizationHandlers, snapshot, () => {
      if (snapshot.state === 'active') this.#authorityError();
      return this.#authorization === snapshot;
    });
  }
  #scheduleExpiry(attempt: Attempt): void {
    attempt.expiryTimer = setTimeout(
      () => {
        if (!this.#current(attempt)) return;
        const error = this.#authorityError();
        if (error && !attempt.admitted) this.#fail(attempt, error);
        else if (!error) this.#scheduleExpiry(attempt);
      },
      Math.min(Math.max(1, this.#token.expiresAt - Date.now()), 2_147_483_647),
    );
  }
  #open(attempt: Attempt): void {
    if (!this.#current(attempt) || attempt.sent) return;
    const error =
      this.#authorityError() ??
      (performance.now() >= attempt.deadline
        ? new CloudAdmissionError('bootstrap_timeout')
        : null);
    if (!this.#current(attempt)) return;
    if (error) {
      this.#fail(attempt, error);
      return;
    }
    let raw: string;
    try {
      raw = serializeSessionAuthentication(
        this.#token.sessionId,
        this.#token,
        Date.now(),
      );
    } catch {
      this.#fail(
        attempt,
        this.#authorityError() ?? new CloudAdmissionError('invalid_request'),
      );
      return;
    }
    const expired = this.#authorityError();
    if (!this.#current(attempt)) return;
    if (expired || performance.now() >= attempt.deadline) {
      this.#fail(
        attempt,
        expired ?? new CloudAdmissionError('bootstrap_timeout'),
      );
      return;
    }
    attempt.sent = true;
    try {
      attempt.socket?.send(raw);
    } catch {
      this.#fail(
        attempt,
        this.#authorityError() ??
          new ConnectorError('transport', 'Cloud send failed.', {
            retryable: true,
          }),
      );
    }
  }
  #postReady(attempt: Attempt, raw: unknown): void {
    this.#authorityError();
    if (!this.#current(attempt)) return;
    if (typeof raw !== 'string') {
      this.#fail(attempt, new CloudAdmissionError('invalid_request'));
      return;
    }
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      this.#application(attempt, raw);
      return;
    }
    if (
      value &&
      typeof value === 'object' &&
      'type' in value &&
      typeof value.type === 'string' &&
      value.type.startsWith('runtime.')
    ) {
      const control = value as { type: string; connectionId?: unknown };
      if (
        [
          'runtime.authorization',
          'runtime.token.replaced',
          'runtime.token.replacement-rejected',
        ].includes(control.type) &&
        typeof control.connectionId === 'string' &&
        control.connectionId !== this.#ready?.connectionId
      )
        return;
      if (!isAuthorization(value)) {
        this.#fail(attempt, new CloudAdmissionError('invalid_request'));
        return;
      }
      if (this.#denied) return;
      if (value.state === 'denied') {
        this.#denied = true;
        this.#terminal = new CloudAdmissionError('denied');
        this.#setAuthorization({ state: 'denied', reason: 'denied' });
      } else {
        if (value.reason === 'expired') this.#expired = true;
        if (this.#authorityError()) return;
        this.#setAuthorization(
          value.state === 'active'
            ? { state: 'active', reason: 'valid' }
            : { state: 'paused', reason: value.reason },
        );
      }
      return;
    }
    this.#application(attempt, raw);
  }
  #receive(attempt: Attempt, raw: unknown): void {
    if (!this.#current(attempt)) return;
    if (attempt.admitted) {
      this.#postReady(attempt, raw);
      return;
    }
    const error = this.#authorityError();
    if (!this.#current(attempt)) return;
    if (error) {
      this.#fail(attempt, error);
      return;
    }
    try {
      if (typeof raw !== 'string' || performance.now() >= attempt.deadline) {
        this.#fail(
          attempt,
          new CloudAdmissionError(
            performance.now() >= attempt.deadline
              ? 'bootstrap_timeout'
              : 'invalid_request',
          ),
        );
        return;
      }
      const value: unknown = JSON.parse(raw);
      if (!this.#current(attempt)) return;
      const parsedExpiry = this.#authorityError();
      if (!this.#current(attempt)) return;
      if (parsedExpiry || performance.now() >= attempt.deadline) {
        this.#fail(
          attempt,
          parsedExpiry ?? new CloudAdmissionError('bootstrap_timeout'),
        );
        return;
      }
      const rejection = isRejection(value)
        ? new CloudAdmissionError(value.code)
        : null;
      const validReady =
        !rejection &&
        attempt.sent &&
        isReady(value) &&
        value.sessionId === this.#token.sessionId &&
        (this.#projectId === undefined ||
          value.projectId === this.#projectId) &&
        value.expiresAt === this.#token.expiresAt &&
        (!this.#binding ||
          (value.projectId === this.#binding.projectId &&
            value.lifecycleGeneration === this.#binding.lifecycleGeneration &&
            value.tokenGeneration === this.#binding.tokenGeneration &&
            value.expiresAt === this.#binding.expiresAt));
      if (!this.#current(attempt)) return;
      const expired = this.#authorityError();
      if (!this.#current(attempt)) return;
      if (expired || performance.now() >= attempt.deadline) {
        this.#fail(
          attempt,
          expired ?? new CloudAdmissionError('bootstrap_timeout'),
        );
        return;
      }
      if (rejection || !validReady) {
        this.#fail(
          attempt,
          rejection ?? new CloudAdmissionError('invalid_request'),
        );
        return;
      }
      this.#ready = Object.freeze({ ...value });
      this.#binding = this.#ready;
      attempt.admitted = true;
      if (attempt.bootstrapTimer !== null) clearTimeout(attempt.bootstrapTimer);
      attempt.bootstrapTimer = null;
      this.#setAuthorization({ state: 'active', reason: 'valid' });
      if (this.#current(attempt)) attempt.resolve();
    } catch {
      if (!this.#current(attempt)) return;
      const authorityError = this.#authorityError();
      if (!this.#current(attempt)) return;
      this.#fail(
        attempt,
        authorityError ??
          new CloudAdmissionError(
            performance.now() >= attempt.deadline
              ? 'bootstrap_timeout'
              : 'invalid_request',
          ),
      );
    }
  }
  #fail(attempt: Attempt, error: ConnectorError, clean = false): void {
    if (!this.#current(attempt)) return;
    this.#retiring++;
    const registrations = [...this.#handlers];
    const attemptRegistrations = [...attempt.handlers];
    const event = Object.freeze({
      type: 'disconnected' as const,
      clean,
      message: error.message,
      error,
      retryable: error.retryable !== false && !this.#expired && !this.#denied,
    });
    attempt.retirement = event;
    this.#lastDisconnect = event;
    this.#attempt = null;
    this.#ready = null;
    if (attempt.bootstrapTimer !== null) clearTimeout(attempt.bootstrapTimer);
    if (attempt.expiryTimer !== null) clearTimeout(attempt.expiryTimer);
    if (error instanceof CloudAdmissionError && error.code === 'denied') {
      this.#denied = true;
      this.#setAuthorization({ state: 'denied', reason: 'denied' });
    }
    if (error.retryable === false) this.#terminal = error;
    attempt.reject(error);
    this.#rejectPending(error);
    try {
      attempt.socket?.close(1000);
    } catch {
      /* Native close errors carry no authority evidence. */
    }
    for (const registration of registrations) {
      if (this.#handlers.has(registration))
        notify(new Set([registration]), event);
    }
    for (const registration of attemptRegistrations) {
      if (attempt.handlers.has(registration))
        notify(new Set([registration]), event);
    }
    this.#retiring--;
  }
}

function validateUrl(value: string): string {
  if (
    typeof value !== 'string' ||
    !/^wss?:\/\/[^/?#\s@]+\/connect$/i.test(value)
  )
    throw new Error();
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.pathname !== '/connect' ||
    url.search ||
    url.hash ||
    (url.protocol !== 'wss:' &&
      !(
        url.protocol === 'ws:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      ))
  )
    throw new Error();
  return url.href;
}
function routingUrl(
  baseUrl: string,
  projectId: string,
  sessionId: string,
): string {
  if (!identifier(projectId)) throw new Error();
  const url = new URL(baseUrl);
  url.search = new URLSearchParams({
    projectId: asciiJson(projectId),
    sessionId: asciiJson(sessionId),
  }).toString();
  if (new TextEncoder().encode(url.pathname + url.search).byteLength > 8_192)
    throw new Error();
  return url.href;
}

// ASCII_JSON preserves UTF-16 code units, including paired and lone surrogates.
function asciiJson(value: string): string {
  return JSON.stringify(value).replace(
    /[\u007f-\uffff]/g,
    (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

function strictKeys(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= 256;
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
function isReady(value: unknown): value is CloudReady {
  return (
    strictKeys(value, [
      'type',
      'protocol',
      'projectId',
      'sessionId',
      'lifecycleGeneration',
      'connectionId',
      'bindingRevision',
      'tokenGeneration',
      'expiresAt',
      'resume',
    ]) &&
    value.type === 'runtime.ready' &&
    value.protocol === 'session-token-v1' &&
    identifier(value.projectId) &&
    typeof value.sessionId === 'string' &&
    value.sessionId.trim().length > 0 &&
    identifier(value.connectionId) &&
    positive(value.lifecycleGeneration) &&
    positive(value.bindingRevision) &&
    positive(value.tokenGeneration) &&
    positive(value.expiresAt) &&
    typeof value.resume === 'boolean'
  );
}
function isRejection(
  value: unknown,
): value is { code: Exclude<CloudAdmissionErrorCode, 'bootstrap_timeout'> } {
  return (
    strictKeys(value, ['type', 'protocol', 'code']) &&
    value.type === 'runtime.admission.rejected' &&
    value.protocol === 'session-token-v1' &&
    typeof value.code === 'string' &&
    [
      'session_occupied',
      'denied',
      'not_found',
      'invalid_request',
      'temporary_failure',
    ].includes(value.code)
  );
}
function isAuthorization(
  value: unknown,
): value is CloudAuthorization & { connectionId: string } {
  return (
    strictKeys(value, [
      'type',
      'protocol',
      'connectionId',
      'state',
      'reason',
    ]) &&
    value.type === 'runtime.authorization' &&
    value.protocol === 'session-token-v1' &&
    identifier(value.connectionId) &&
    (value.state === 'active'
      ? value.reason === 'valid'
      : value.state === 'denied'
        ? value.reason === 'denied'
        : value.state === 'paused' &&
          ['expired', 'authority_stale', 'authority_unavailable'].includes(
            value.reason as string,
          ))
  );
}
function closeError(code: number): ConnectorError {
  const codes: Record<number, CloudAdmissionErrorCode> = {
    4409: 'session_occupied',
    4403: 'denied',
    4404: 'not_found',
    4400: 'invalid_request',
    1013: 'temporary_failure',
    4408: 'bootstrap_timeout',
  };
  const known = codes[code];
  return known
    ? new CloudAdmissionError(known)
    : new ConnectorError('transport', 'Cloud connection closed.', {
        retryable: true,
      });
}
function notify<T>(
  handlers: Set<(value: T) => void>,
  value: T,
  current: () => boolean = () => true,
): void {
  for (const handler of [...handlers]) {
    if (!current()) return;
    if (!handlers.has(handler)) continue;
    try {
      const result: unknown = handler(value);
      if (result instanceof Promise) void result.catch(() => {});
    } catch {
      /* Observer failures are isolated without logging raw values. */
    }
  }
}
