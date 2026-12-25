import type {
  AgentEvent,
  AgentInput,
  ChartRequestMessage,
  MaelstromResponse,
  MessageId as MessageIdType,
  SessionHistoryEntry,
  SessionId,
  SessionRecoverySnapshot,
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
  RecoveryGetMessage,
} from '@maelstrom-co/protocol';

import type { Unsubscribe } from '../../types.js';
import { RequestCorrelator } from '../../utils/request-correlator.js';
import {
  connectorAttempt,
  type ConnectorAttempt,
  type ConnectorCapabilities,
  type AcknowledgedAssistantConnector,
  type AssistantMessage,
  type AssistantMessageOutcome,
  ConnectorError,
  type ConnectorEvent,
  WireEngineError,
} from '../connector.types.js';
import {
  buildSessionTokenProof,
  serializeSessionJwtAuthentication,
  serializeSessionTokenReplacement,
  type SessionHolder,
} from '../session-jwt-proof.js';
import { prepareSessionToken } from '../session-token-preparation.js';
import {
  type GetSessionToken,
  readSessionTokenResult,
  SessionTokenError,
  type SessionTokenErrorCode,
  type SessionTokenResult,
  sanitizeSessionTokenError,
} from '../session-token.js';
import {
  decodeCloudVoiceEvent,
  encodeCloudVoiceControl,
  isCloudVoiceIdentifier,
  type CloudVoiceEvent,
  type CloudVoiceEventHandler,
} from './cloud-voice.js';
import {
  isReplacementExchangeId,
  reserveReplacementExchangeId,
} from './replacement-exchange-id.js';

const AUTHENTICATION_SEND_TIMEOUT_MS = 5_000;
const ADMISSION_READY_TIMEOUT_MS = 15_000;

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
  /** Browser-owned P-256 holder key used to prove each authentication transmission. */
  sessionHolder: Readonly<SessionHolder>;
  /** Promotes an application token cache after the matching durable Runtime replacement acknowledgment. */
  onSessionTokenReplaced?: (
    token: Readonly<SessionTokenResult>,
  ) => void | Promise<void>;
  /** Positive response-correlation timeout in milliseconds, at most 2_147_483_647; not the fixed admission deadline. */
  timeout?: number;
}

/** Server-assigned, token-free admission metadata; resume never means execution replay. */
export interface CloudReady {
  /** Admission receipt discriminator. */
  readonly type: 'runtime.ready';
  /** Frozen admission protocol. */
  readonly protocol: 'session-jwt-v2';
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
  superseded: 'Session connection was superseded.',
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

/** Sanitized renewal observation; no bearer or replacement correlation is exposed. */
export interface CloudRenewalStatus {
  /** Local policy phase, independent of the protected-use authorization gate. */
  readonly state:
    | 'waiting'
    | 'scheduled'
    | 'acquiring'
    | 'pending'
    | 'backoff'
    | 'denied'
    | 'stopped';
  /** Fixed callback outcome, or renewal-only terminal integration failure; callback codes are unchanged. */
  readonly error?: SessionTokenErrorCode | 'invalid_request';
}
/** Application-owned installation; resume checks deadlines, never restarts a stopped owner. */
export interface CloudRenewal {
  /** Current sanitized policy observation. */
  readonly status: Readonly<CloudRenewalStatus>;
  /** Observes subsequent policy changes; observer failures cannot affect authority. */
  subscribe(
    handler: (status: Readonly<CloudRenewalStatus>) => void,
  ): Unsubscribe;
  /** Permanently retires this installation without disconnecting or replaying work. */
  stop(): void;
  /** Checks absolute deadlines after suspension; does not clear denial. */
  resume(): void;
  /** Explicit application recovery for candidate denial, never incumbent denial. */
  retry(): void;
}
type RenewalCandidate = Readonly<{
  exchangeId: string;
  token: Readonly<SessionTokenResult>;
  exchange: Readonly<{ replacementId: string }> | null;
}>;
type Renewal = {
  handle: CloudRenewal;
  callback: GetSessionToken | null;
  attempt: Attempt | null;
  binding: Readonly<CloudReady> | null;
  status: Readonly<CloudRenewalStatus>;
  observers: Set<(status: Readonly<CloudRenewalStatus>) => void>;
  timer: ReturnType<typeof setTimeout> | null;
  due: number;
  busy: boolean;
  deadline: number | null;
  retries: number;
  candidate: RenewalCandidate | null;
};

type ProvisionalSocket = {
  socket: WebSocket;
  startedAt: number;
  unusable: boolean;
  cancelled: boolean;
  signal: AbortSignal | undefined;
  abort: (() => void) | null;
  timer: ReturnType<typeof setTimeout>;
};
type Attempt = {
  nextExchangeId: number | null;
  retirement: ConnectorEvent | null;
  handlers: Set<(event: ConnectorEvent) => void>;
  socket: WebSocket | null;
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
  admitted: boolean;
  sent: boolean;
  authenticating: boolean;
  authenticationDeadline: number;
  admissionDeadline: number;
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
  /** Cloud voice uses the admitted session socket with provider work owned server-side. */
  readonly capabilities: ConnectorCapabilities = Object.freeze({
    voice: true,
    streaming: true,
    stateful: true,
  });
  readonly #timeout: number;
  readonly #chart = new RequestCorrelator();
  readonly #history = new RequestCorrelator<readonly SessionHistoryEntry[]>();
  readonly #recovery = new RequestCorrelator<SessionRecoverySnapshot>();
  readonly #assistant = new RequestCorrelator<AssistantMessageOutcome>();
  readonly #agentHandlers = new Set<(event: AgentEvent) => void>();
  readonly #url: string;
  readonly #projectId: string | undefined;
  readonly #sessionHolder: Readonly<SessionHolder>;
  readonly #origin: string;
  readonly #audience: string;
  readonly #onSessionTokenReplaced:
    | ((token: Readonly<SessionTokenResult>) => void | Promise<void>)
    | undefined;
  #token: Readonly<SessionTokenResult>;
  #renewal: Renewal | null = null;
  #renewalDenied = false;
  #renewalInstalled = false;
  #attempt: Attempt | null = null;
  #provisional: ProvisionalSocket | null = null;
  #ready: Readonly<CloudReady> | null = null;
  #binding: Readonly<CloudReady> | null = null;
  #authorization: Readonly<CloudAuthorization> | null = null;
  #remotePause: 'authority_stale' | 'authority_unavailable' | null = null;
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
  #voiceHandlers = new Set<CloudVoiceEventHandler>();
  #voiceAttemptId: string | null = null;
  #voiceAttemptIds = new Set<string>();
  #voiceInvocations = new Set<string>();
  #voiceAnswers = new Map<
    string,
    {
      attemptId: string;
      resolve: (sdp: string) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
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
              'sessionHolder',
              'onSessionTokenReplaced',
              'timeout',
            ].includes(key),
        )
      )
        throw new Error();
      const {
        url,
        projectId,
        sessionId,
        sessionToken,
        sessionHolder,
        onSessionTokenReplaced,
        timeout,
      } = options;
      const baseUrl = validateUrl(url);
      const origin = globalThis.location?.origin;
      const audience = canonicalRuntimeAudience(baseUrl);
      if (
        !origin ||
        !isCanonicalBrowserOrigin(origin) ||
        !audience ||
        !validSessionHolder(sessionHolder) ||
        (onSessionTokenReplaced !== undefined &&
          typeof onSessionTokenReplaced !== 'function')
      )
        throw new Error();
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
      this.#sessionHolder = Object.freeze({
        privateKey: sessionHolder.privateKey,
        publicJwk: Object.freeze({ ...sessionHolder.publicJwk }),
      });
      this.#origin = origin;
      this.#audience = audience;
      this.#onSessionTokenReplaced = onSessionTokenReplaced;
      this.#token = token;
      this.#timeout = timeout ?? 30_000;
    } catch {
      throw new CloudAdmissionError('invalid_request');
    }
  }
  /**
   * Opens an unauthenticated Cloud WebSocket before awaiting already-started token
   * issuance, then retains the validated token for one explicit connect attempt.
   * @throws If configuration, token validation, or the supplied signal fails.
   */
  static async prepare(
    options: Omit<CloudConnectorOptions, 'sessionToken'> & {
      sessionToken: Promise<SessionTokenResult>;
      signal?: AbortSignal;
    },
  ): Promise<CloudConnector> {
    let socket: WebSocket;
    let startedAt: number;
    let url: string;
    let projectId: string | undefined;
    let sessionId: string;
    let timeout: number | undefined;
    let sessionHolder: Readonly<SessionHolder>;
    let onSessionTokenReplaced:
      | ((token: Readonly<SessionTokenResult>) => void | Promise<void>)
      | undefined;
    let sessionToken: Promise<SessionTokenResult>;
    let signal: AbortSignal | undefined;
    let tokenAcquisition: Promise<
      { value: SessionTokenResult } | { error: SessionTokenError }
    >;
    try {
      sessionToken = options?.sessionToken;
      tokenAcquisition = Promise.resolve(sessionToken).then(
        (value) => ({ value }),
        (error: unknown) => ({
          error: sanitizeSessionTokenError(error),
        }),
      );
      if (!options) throw new Error();
      ({
        url,
        projectId,
        sessionId,
        timeout,
        sessionHolder,
        onSessionTokenReplaced,
        signal,
      } = options);
      if (
        Object.keys(options).some(
          (key) =>
            ![
              'url',
              'projectId',
              'sessionId',
              'timeout',
              'sessionToken',
              'sessionHolder',
              'onSessionTokenReplaced',
              'signal',
            ].includes(key),
        ) ||
        !validSessionHolder(sessionHolder) ||
        (onSessionTokenReplaced !== undefined &&
          typeof onSessionTokenReplaced !== 'function') ||
        typeof sessionId !== 'string' ||
        sessionId.trim().length === 0 ||
        !sessionToken ||
        typeof sessionToken.then !== 'function' ||
        (signal !== undefined &&
          (typeof signal.addEventListener !== 'function' ||
            typeof signal.removeEventListener !== 'function'))
      )
        throw new Error();
      const baseUrl = validateUrl(url);
      const origin = globalThis.location?.origin;
      if (
        !origin ||
        !isCanonicalBrowserOrigin(origin) ||
        !canonicalRuntimeAudience(baseUrl) ||
        (onSessionTokenReplaced !== undefined &&
          typeof onSessionTokenReplaced !== 'function')
      )
        throw new Error();
      if (
        timeout !== undefined &&
        (!Number.isFinite(timeout) || timeout <= 0 || timeout > 2_147_483_647)
      )
        throw new Error();
      const socketUrl =
        projectId === undefined
          ? baseUrl
          : routingUrl(baseUrl, projectId, sessionId);
      if (signal?.aborted) throw new Error();
      startedAt = performance.now();
      socket = new WebSocket(socketUrl);
    } catch {
      throw new CloudAdmissionError('invalid_request');
    }

    let preparedConnector: CloudConnector | null = null;
    const provisional: ProvisionalSocket = {
      socket,
      startedAt,
      unusable: false,
      cancelled: false,
      signal,
      abort: null,
      timer: setTimeout(() => {
        provisional.unusable = true;
        closeSocket(socket);
      }, AUTHENTICATION_SEND_TIMEOUT_MS),
    };
    socket.addEventListener('error', () => {
      provisional.unusable = true;
    });
    socket.addEventListener('close', () => {
      provisional.unusable = true;
    });

    let rejectAborted!: (error: ConnectorError) => void;
    const aborted = new Promise<never>((_, reject) => {
      rejectAborted = reject;
    });
    provisional.abort = () => {
      provisional.unusable = true;
      provisional.cancelled = true;
      if (preparedConnector)
        preparedConnector.#terminal ??= new ConnectorError(
          'cancelled',
          'Cloud preparation cancelled.',
        );
      clearTimeout(provisional.timer);
      closeSocket(socket);
      rejectAborted(
        new ConnectorError('cancelled', 'Cloud preparation cancelled.'),
      );
    };
    signal?.addEventListener('abort', provisional.abort, { once: true });
    try {
      const acquisition = await Promise.race([tokenAcquisition, aborted]);
      if ('error' in acquisition) throw acquisition.error;
      const validated = readSessionTokenResult(acquisition.value, sessionId, 0);
      if (!validated || validated.expiresAt <= Date.now())
        throw new CloudAdmissionError('invalid_request');
      const token = validated;
      if (signal?.aborted) {
        provisional.abort?.();
        throw new ConnectorError('cancelled', 'Cloud preparation cancelled.');
      }
      const connector = new CloudConnector({
        url,
        projectId,
        sessionId,
        sessionToken: token,
        sessionHolder,
        onSessionTokenReplaced,
        timeout,
      });
      preparedConnector = connector;
      connector.#provisional = provisional;
      return connector;
    } catch (error) {
      releaseProvisional(provisional);
      if (error instanceof ConnectorError || error instanceof SessionTokenError)
        throw error;
      throw new CloudAdmissionError('invalid_request');
    }
  }
  /**
   * Explicitly installs renew-only scheduling above consumer lifetimes, waiting
   * for admission before acquiring authority. Repeated installation returns the
   * live handle without replacing its callback or clearing denial. Disconnect
   * retires the handle; a new connection never inherits its policy.
   * @throws If no installation exists and the callback is not a function.
   */
  startRenewal(getSessionToken: GetSessionToken): CloudRenewal {
    if (this.#renewal) return this.#renewal.handle;
    if (typeof getSessionToken !== 'function')
      throw new CloudAdmissionError('invalid_request');
    const handle: CloudRenewal = Object.freeze({
      get status() {
        return owner.status;
      },
      subscribe: (handler: (status: Readonly<CloudRenewalStatus>) => void) => {
        if (this.#renewal === owner) owner.observers.add(handler);
        return () => {
          owner.observers.delete(handler);
        };
      },
      stop: () => this.#stopRenewal(owner),
      resume: () => this.#renewalTick(owner),
      retry: () => {
        if (
          !this.#renewalCurrent(owner) ||
          this.#denied ||
          this.#terminal ||
          owner.status.state !== 'denied'
        )
          return;
        this.#renewalDenied = false;
        owner.due = Date.now();
        this.#renewalStatus(owner, { state: 'scheduled' });
        this.#renewalTick(owner);
      },
    });
    const owner: Renewal = {
      handle,
      callback: getSessionToken,
      attempt: this.#attempt?.admitted ? this.#attempt : null,
      binding: this.#attempt?.admitted ? this.#ready : null,
      status: Object.freeze({
        state: this.#renewalDenied || this.#denied ? 'denied' : 'waiting',
      }),
      observers: new Set(),
      timer: null,
      due: this.#ready ? this.#ready.expiresAt - 60_000 : Infinity,
      busy: false,
      deadline: null,
      retries: 0,
      candidate: null,
    };
    this.#renewal = owner;
    this.#renewalInstalled = true;
    this.#renewalTick(owner);
    return owner.handle;
  }
  #renewalCurrent(owner: Renewal): boolean {
    return (
      this.#renewal === owner &&
      !!owner.attempt &&
      this.#current(owner.attempt) &&
      owner.attempt.admitted &&
      owner.attempt.socket?.readyState === WebSocket.OPEN &&
      this.#ready?.connectionId === owner.binding?.connectionId &&
      this.#ready?.lifecycleGeneration === owner.binding?.lifecycleGeneration
    );
  }
  #renewalStatus(owner: Renewal, status: CloudRenewalStatus): void {
    if (
      owner.status.state === status.state &&
      owner.status.error === status.error
    )
      return;
    owner.status = Object.freeze(status);
    const snapshot = owner.status;
    notify(
      owner.observers,
      snapshot,
      () => this.#renewal === owner && owner.status === snapshot,
    );
  }
  #stopRenewal(owner: Renewal, error?: 'invalid_request'): void {
    this.#retireRenewal(owner, error)?.();
  }
  #retireRenewal(
    owner: Renewal,
    error?: 'invalid_request',
  ): (() => void) | null {
    if (this.#renewal !== owner) return null;
    this.#renewal = null;
    if (owner.timer !== null) clearTimeout(owner.timer);
    owner.timer = null;
    owner.candidate = null;
    owner.callback = null;
    owner.attempt = null;
    owner.binding = null;
    owner.busy = false;
    owner.deadline = null;
    owner.due = Infinity;
    owner.status = Object.freeze(
      error ? { state: 'stopped', error } : { state: 'stopped' },
    );
    const snapshot = owner.status;
    return () => {
      notify(owner.observers, snapshot, () => owner.status === snapshot);
      owner.observers.clear();
    };
  }
  #renewalTick(owner: Renewal): void {
    if (
      !this.#renewalCurrent(owner) ||
      this.#denied ||
      this.#terminal ||
      this.#renewalDenied
    )
      return;
    this.#authorityError();
    if (!this.#renewalCurrent(owner)) return;
    if (owner.timer !== null) clearTimeout(owner.timer);
    owner.timer = null;
    if (owner.candidate && owner.candidate.token.expiresAt <= Date.now()) {
      owner.candidate = null;
      owner.busy = false;
      this.#renewalBackoff(owner);
      return;
    }
    if (owner.busy) {
      if (owner.candidate)
        this.#armRenewal(owner, owner.candidate.token.expiresAt);
      return;
    }
    if (owner.deadline !== null) {
      if (Date.now() >= owner.deadline)
        this.#renewalBackoff(owner, owner.deadline);
      else this.#armRenewal(owner, owner.deadline);
      return;
    }
    if (owner.candidate) {
      if (Date.now() >= owner.due) this.#sendReplacement(owner);
      else this.#armRenewal(owner, owner.due);
      return;
    }
    if (owner.attempt?.nextExchangeId === null) {
      this.#stopRenewal(owner, 'invalid_request');
      return;
    }
    if (Date.now() < owner.due) {
      if (owner.status.state !== 'backoff')
        this.#renewalStatus(owner, { state: 'scheduled' });
      this.#armRenewal(owner, owner.due);
      return;
    }
    owner.busy = true;
    this.#renewalStatus(owner, { state: 'acquiring' });
    if (!this.#renewalCurrent(owner)) return;
    if (Date.now() < owner.due) {
      owner.busy = false;
      this.#renewalStatus(owner, { state: 'scheduled' });
      this.#armRenewal(owner, owner.due);
      return;
    }
    void this.#acquireRenewal(owner);
  }
  #armRenewal(owner: Renewal, deadline: number): void {
    if (
      !this.#renewalCurrent(owner) ||
      this.#denied ||
      this.#terminal ||
      this.#renewalDenied
    )
      return;
    if (owner.timer !== null) clearTimeout(owner.timer);
    const due = Math.min(
      deadline,
      owner.candidate?.token.expiresAt ?? Infinity,
    );
    if (due <= Date.now()) {
      this.#renewalTick(owner);
      return;
    }
    owner.timer = setTimeout(
      () => this.#renewalTick(owner),
      Math.min(Math.max(1, due - Date.now()), 2_147_483_647),
    );
  }
  #renewalBackoff(owner: Renewal, at = Date.now()): void {
    owner.deadline = null;
    owner.due = at + Math.min(1_000 * 2 ** owner.retries, 30_000);
    owner.retries = Math.min(owner.retries + 1, 5);
    this.#renewalStatus(owner, { state: 'backoff' });
    if (!this.#renewalCurrent(owner)) return;
    if (owner.due <= Date.now()) this.#renewalTick(owner);
    else this.#armRenewal(owner, owner.due);
  }
  async #sendReplacement(owner: Renewal): Promise<void> {
    const candidate = owner.candidate;
    const exchange = candidate?.exchange;
    if (
      !candidate ||
      !exchange ||
      !this.#renewalCurrent(owner) ||
      this.#denied ||
      this.#terminal ||
      this.#renewalDenied
    )
      return;
    if (candidate.token.expiresAt <= Date.now()) {
      this.#renewalTick(owner);
      return;
    }
    if (owner.busy || owner.deadline !== null) return;
    if (Date.now() < owner.due) {
      this.#armRenewal(owner, owner.due);
      return;
    }
    owner.busy = true;
    this.#renewalStatus(owner, { state: 'pending' });
    try {
      const binding = owner.binding;
      const attempt = owner.attempt;
      if (!binding || !attempt || attempt.socket?.readyState !== WebSocket.OPEN)
        throw new Error();
      let raw: string;
      while (true) {
        const proofStartedAt = Date.now();
        const proof = await buildSessionTokenProof({
          ...this.#sessionHolder,
          token: candidate.token.token,
          audience: this.#audience,
          origin: this.#origin,
          nowMs: proofStartedAt,
          grantExpiresAt: candidate.token.expiresAt,
          replacement: {
            connectionId: binding.connectionId,
            previousGrantId: grantId(this.#token.token),
            bindingRevision: binding.bindingRevision,
            replacementId: exchange.replacementId,
            exchangeId: candidate.exchangeId,
          },
        });
        if (
          !this.#renewalCurrent(owner) ||
          owner.candidate !== candidate ||
          this.#denied ||
          this.#terminal
        )
          return;
        if (candidate.token.expiresAt <= Date.now()) {
          owner.busy = false;
          this.#renewalTick(owner);
          return;
        }
        const proofExpiresAtSeconds = Math.min(
          Math.floor(proofStartedAt / 1_000) + 30,
          Math.floor(candidate.token.expiresAt / 1_000),
        );
        if (Math.floor(Date.now() / 1_000) >= proofExpiresAtSeconds) continue;
        raw = serializeSessionTokenReplacement({
          sessionId: candidate.token.sessionId,
          connectionId: binding.connectionId,
          token: candidate.token.token,
          replacementId: exchange.replacementId,
          exchangeId: candidate.exchangeId,
          proof,
        });
        if (Math.floor(Date.now() / 1_000) < proofExpiresAtSeconds) break;
      }
      if (!this.#renewalCurrent(owner) || owner.candidate !== candidate) return;
      if (Date.now() < owner.due) {
        owner.busy = false;
        this.#armRenewal(owner, owner.due);
        return;
      }
      owner.deadline = Date.now() + 5_000;
      owner.busy = false;
      attempt.socket.send(raw);
      if (this.#renewalCurrent(owner) && owner.candidate === candidate)
        this.#armRenewal(owner, owner.deadline);
    } catch {
      if (this.#renewalCurrent(owner) && owner.candidate === candidate) {
        owner.busy = false;
        this.#renewalBackoff(owner);
      }
    }
  }
  async #acquireRenewal(owner: Renewal): Promise<void> {
    if (typeof globalThis.crypto?.subtle?.digest !== 'function') {
      this.#stopRenewal(owner, 'invalid_request');
      return;
    }
    let preparing: RenewalCandidate | null = null;
    try {
      const token = await prepareSessionToken(
        { operation: 'renew', sessionId: this.#token.sessionId },
        (request) => {
          if (!this.#renewalCurrent(owner) || !owner.callback)
            throw new Error();
          return owner.callback(request);
        },
      );
      if (!this.#renewalCurrent(owner) || this.#denied) return;
      if (token.expiresAt <= Date.now()) throw new Error();
      if (
        token.token === this.#token.token &&
        token.expiresAt === this.#token.expiresAt
      )
        throw new SessionTokenError('temporary_failure');
      const binding = owner.binding;
      const attempt = owner.attempt;
      if (!binding || !attempt) return;
      const reservation = reserveReplacementExchangeId(attempt.nextExchangeId);
      if (!reservation) {
        this.#stopRenewal(owner, 'invalid_request');
        return;
      }
      attempt.nextExchangeId = reservation.next;
      const exchangeId = reservation.exchangeId;
      preparing = Object.freeze({ token, exchangeId, exchange: null });
      owner.candidate = preparing;
      this.#armRenewal(owner, token.expiresAt);
      if (
        !this.#renewalCurrent(owner) ||
        owner.candidate !== preparing ||
        this.#denied
      )
        return;
      const digest = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(
          JSON.stringify([binding.connectionId, token.sessionId, token.token]),
        ),
      );
      if (
        !this.#renewalCurrent(owner) ||
        this.#denied ||
        owner.candidate !== preparing
      )
        return;
      if (token.expiresAt <= Date.now()) {
        this.#renewalTick(owner);
        return;
      }
      const replacementId = btoa(String.fromCharCode(...new Uint8Array(digest)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
      owner.candidate = Object.freeze({
        token,
        exchangeId,
        exchange: Object.freeze({ replacementId }),
      });
      owner.busy = false;
      this.#sendReplacement(owner);
    } catch (error) {
      if (
        !this.#renewalCurrent(owner) ||
        this.#denied ||
        this.#terminal ||
        (preparing && owner.candidate !== preparing)
      )
        return;
      if (preparing) owner.candidate = null;
      owner.busy = false;
      const sanitized = sanitizeSessionTokenError(error);
      if (!this.#renewalCurrent(owner) || this.#denied || this.#terminal)
        return;
      if (sanitized.code === 'temporary_failure') {
        this.#renewalBackoff(owner);
      } else {
        this.#renewalDenied = true;
        this.#renewalStatus(owner, { state: 'denied', error: sanitized.code });
      }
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
    const pendingProvisional = this.#provisional;
    if (pendingProvisional?.cancelled) {
      this.#terminal ??= new ConnectorError(
        'cancelled',
        'Cloud preparation cancelled.',
      );
      this.#provisional = null;
      releaseProvisional(pendingProvisional);
      return {
        ready: Promise.reject(this.#terminal),
        subscribe: () => () => {},
      };
    }
    if (this.#attempt) return this.#attemptHandle(this.#attempt);
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    const provisional = this.#provisional;
    this.#provisional = null;
    const canAdopt =
      provisional !== null &&
      !provisional.unusable &&
      provisional.socket.readyState !== WebSocket.CLOSED &&
      provisional.socket.readyState !== WebSocket.CLOSING &&
      performance.now() <
        provisional.startedAt + AUTHENTICATION_SEND_TIMEOUT_MS;
    if (provisional) detachProvisional(provisional);
    if (provisional && !canAdopt) {
      provisional.unusable = true;
      closeSocket(provisional.socket);
    }
    const dialStartedAt = canAdopt ? provisional.startedAt : performance.now();
    const attempt: Attempt = {
      nextExchangeId: 1,
      retirement: null,
      handlers: new Set(),
      socket: null,
      promise,
      resolve,
      reject,
      admitted: false,
      sent: false,
      authenticating: false,
      authenticationDeadline: dialStartedAt + AUTHENTICATION_SEND_TIMEOUT_MS,
      admissionDeadline: dialStartedAt + ADMISSION_READY_TIMEOUT_MS,
      deadline: dialStartedAt + AUTHENTICATION_SEND_TIMEOUT_MS,
      bootstrapTimer: null,
      expiryTimer: null,
    };
    this.#attempt = attempt;
    this.#lastDisconnect = null;
    this.#armBootstrapTimer(attempt, attempt.authenticationDeadline);
    this.#scheduleExpiry(attempt);
    try {
      const socket = canAdopt ? provisional.socket : new WebSocket(this.#url);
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
      if (socket.readyState === WebSocket.OPEN) this.#open(attempt);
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
  /** Permanently fences this installation before any remote close callback; never proves remote termination. */
  retireSession(sessionId: string): void {
    if (sessionId !== this.#token.sessionId)
      throw new CloudAdmissionError('invalid_request');
    this.#terminal ??= new ConnectorError(
      'cancelled',
      'Session installation retired.',
    );
    // Notify teardown observers only after the caller can fence its output owner.
    void Promise.resolve()
      .then(() => this.disconnect())
      .catch(() => {});
  }
  /** Retires local ownership and pending admission; this is not remote termination/vacancy evidence. */
  async disconnect(): Promise<void> {
    const provisional = this.#provisional;
    this.#provisional = null;
    if (provisional) {
      if (provisional.cancelled)
        this.#terminal ??= new ConnectorError(
          'cancelled',
          'Cloud preparation cancelled.',
        );
      releaseProvisional(provisional);
    }
    const attempt = this.#attempt;
    if (attempt)
      this.#fail(
        attempt,
        new ConnectorError('cancelled', 'Cloud connection disconnected.'),
        true,
      );
    else if (this.#renewal) this.#stopRenewal(this.#renewal);
  }
  /** Subscribe to bounded, attempt-scoped Cloud voice events on the admitted session socket. */
  subscribeVoice(handler: CloudVoiceEventHandler): Unsubscribe {
    this.#voiceHandlers.add(handler);
    return () => this.#voiceHandlers.delete(handler);
  }
  /** Explicitly requests server-owned activation; microphone policy remains the caller's responsibility. */
  activateVoice(attemptId: string): void {
    if (!isCloudVoiceIdentifier(attemptId))
      throw new CloudAdmissionError('invalid_request');
    const attempt = this.#gate();
    if (this.#voiceAttemptId !== null)
      throw new ConnectorError(
        'transport',
        'A Cloud voice attempt is already active.',
        { retryable: false },
      );
    if (this.#voiceAttemptIds.has(attemptId))
      throw new CloudAdmissionError('invalid_request');
    if (this.#voiceAttemptIds.size >= 256)
      throw new ConnectorError(
        'transport',
        'Cloud voice attempt limit reached.',
        { retryable: false },
      );
    this.#voiceAttemptIds.add(attemptId);
    this.#voiceAttemptId = attemptId;
    this.#voiceInvocations.clear();
    try {
      this.#send(
        attempt,
        encodeCloudVoiceControl({
          type: 'runtime.voice.activate',
          connectionId: this.#voiceConnectionId(),
          attemptId,
        }),
      );
    } catch (error) {
      this.#endVoiceAttempt(
        'failed',
        error instanceof Error
          ? error
          : new Error('Cloud voice activation failed.'),
      );
      throw error;
    }
  }
  /** Exchanges an SDP offer with the server; no key, model or provider configuration is accepted. */
  sendVoiceOffer(attemptId: string, sdp: string): Promise<string> {
    if (
      !isCloudVoiceIdentifier(attemptId) ||
      typeof sdp !== 'string' ||
      sdp.length === 0 ||
      sdp.length > 49_152 ||
      new TextEncoder().encode(sdp).byteLength > 49_152
    )
      throw new CloudAdmissionError('invalid_request');
    const attempt = this.#gate();
    this.#assertVoiceAttempt(attemptId);
    const connectionId = this.#voiceConnectionId();
    const requestId = MessageId();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#voiceAnswers.delete(requestId);
        reject(
          new ConnectorError('timeout', 'Cloud voice SDP exchange timed out.'),
        );
      }, this.#timeout);
      this.#voiceAnswers.set(requestId, { attemptId, resolve, reject, timer });
      try {
        this.#send(
          attempt,
          encodeCloudVoiceControl({
            type: 'runtime.voice.sdp.offer',
            connectionId,
            attemptId,
            requestId,
            sdp,
          }),
        );
      } catch (error) {
        clearTimeout(timer);
        this.#voiceAnswers.delete(requestId);
        reject(
          error instanceof Error ? error : new Error('Cloud voice send failed'),
        );
      }
    });
  }
  /** Sends scoped cancellation; provider cancellation remains server-side. */
  interruptVoice(attemptId: string, interruptionId: string): void {
    this.#sendVoiceControl({
      type: 'runtime.voice.interrupt',
      attemptId,
      interruptionId,
    });
  }
  /** Returns a settled submit_intent result to the sole provider sideband owner. */
  completeVoiceTool(
    attemptId: string,
    invocationId: string,
    result: {
      status: 'applied' | 'not_submitted' | 'unknown' | 'failed';
      summary: string;
    },
  ): void {
    let status: unknown;
    let summary: unknown;
    try {
      status = result?.status;
      summary = result?.summary;
    } catch {
      throw new CloudAdmissionError('invalid_request');
    }
    if (
      (status !== 'applied' &&
        status !== 'not_submitted' &&
        status !== 'unknown' &&
        status !== 'failed') ||
      typeof summary !== 'string' ||
      summary.length > 2_048 ||
      new TextEncoder().encode(summary).byteLength > 2_048
    )
      throw new CloudAdmissionError('invalid_request');
    this.#sendVoiceControl({
      type: 'runtime.voice.tool_result',
      attemptId,
      invocationId,
      result: { status, summary },
    });
  }
  /** Ends one voice attempt without claiming remote closure. */
  stopVoice(attemptId: string): void {
    try {
      this.#sendVoiceControl({ type: 'runtime.voice.stop', attemptId });
    } finally {
      // Local ownership ends even when the transport cannot confirm/send stop.
      if (this.#voiceAttemptId === attemptId)
        this.#endVoiceAttempt(
          'stopped',
          new ConnectorError('cancelled', 'Cloud voice attempt stopped.'),
        );
    }
  }
  #sendVoiceControl(value: Record<string, unknown>): void {
    if (!isCloudVoiceIdentifier(value.attemptId))
      throw new CloudAdmissionError('invalid_request');
    this.#assertVoiceAttempt(value.attemptId);
    if (
      value.type === 'runtime.voice.interrupt' &&
      !isCloudVoiceIdentifier(value.interruptionId)
    )
      throw new CloudAdmissionError('invalid_request');
    if (
      value.type === 'runtime.voice.tool_result' &&
      (!isCloudVoiceIdentifier(value.invocationId) ||
        !value.result ||
        typeof value.result !== 'object' ||
        !['applied', 'not_submitted', 'unknown', 'failed'].includes(
          String((value.result as { status?: unknown }).status),
        ))
    )
      throw new CloudAdmissionError('invalid_request');
    const attempt = this.#gate();
    this.#send(
      attempt,
      encodeCloudVoiceControl({
        ...value,
        connectionId: this.#voiceConnectionId(),
      }),
    );
  }
  #assertVoiceAttempt(attemptId: string): void {
    if (this.#voiceAttemptId !== attemptId)
      throw new ConnectorError(
        'transport',
        'Cloud voice attempt is not active.',
        { retryable: false },
      );
  }
  #voiceConnectionId(): string {
    const connectionId = this.#ready?.connectionId;
    if (!connectionId)
      throw new ConnectorError('transport', 'Cloud connection is not ready.');
    return connectionId;
  }
  #endVoiceAttempt(
    reason: 'stopped' | 'revoked' | 'expired' | 'failed',
    error: Error,
    notifyAdapter = true,
  ): void {
    const attemptId = this.#voiceAttemptId;
    if (attemptId === null) return;
    this.#voiceAttemptId = null;
    this.#voiceInvocations.clear();
    for (const [id, pending] of this.#voiceAnswers) {
      if (pending.attemptId !== attemptId) continue;
      clearTimeout(pending.timer);
      pending.reject(error);
      this.#voiceAnswers.delete(id);
    }
    const connectionId = this.#ready?.connectionId;
    if (connectionId && notifyAdapter)
      this.#notifyVoiceHandlers({
        type: 'runtime.voice.closed',
        connectionId,
        attemptId,
        reason,
      });
  }
  #notifyVoiceHandlers(event: CloudVoiceEvent): void {
    for (const handler of this.#voiceHandlers) {
      try {
        handler(event);
      } catch {
        /* Listener faults cannot affect Engine transport. */
      }
    }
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
  /** Reads retained history and recorded interruptions only; never resumes or resubmits work. */
  async getRecoverySnapshot(
    sessionId: SessionId,
  ): Promise<SessionRecoverySnapshot> {
    const attempt = this.#gate(sessionId);
    const id = MessageId();
    return this.#correlate(attempt, this.#recovery, id, () =>
      encodeEnvelope(RecoveryGetMessage({ sessionId, id })),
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
    this.#recovery.rejectAll(error);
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
            case 'engine.recovery.response':
              this.#recovery.reject(id, error);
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
              this.#recovery.reject(id, error);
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
      case 'engine.recovery.response':
        if (envelope.sessionId === this.#token.sessionId)
          this.#recovery.resolve(envelope.requestId, {
            entries: envelope.entries,
            unknownAttempts: envelope.unknownAttempts,
          });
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
        this.#recovery.reject(envelope.requestId, error);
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
    if (this.#terminal) return this.#terminal;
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
  #setAuthorization(
    value: CloudAuthorization,
    publishObservers = true,
  ): Readonly<CloudAuthorization> | null {
    if (
      this.#authorization?.state === value.state &&
      this.#authorization.reason === value.reason
    )
      return null;
    this.#authorization = Object.freeze(value);
    if (value.state !== 'active') {
      const error =
        value.state === 'denied'
          ? new CloudAdmissionError('denied')
          : new ConnectorError('transport', 'Session authority paused.', {
              retryable: false,
            });
      this.#endVoiceAttempt(
        value.state === 'denied'
          ? 'revoked'
          : value.reason === 'expired'
            ? 'expired'
            : 'failed',
        error,
      );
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
    if (publishObservers) this.#notifyAuthorization(snapshot);
    return snapshot;
  }
  #notifyAuthorization(snapshot: Readonly<CloudAuthorization>): void {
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
  #armBootstrapTimer(attempt: Attempt, deadline: number): void {
    if (attempt.bootstrapTimer !== null) clearTimeout(attempt.bootstrapTimer);
    attempt.deadline = deadline;
    attempt.bootstrapTimer = setTimeout(
      () => {
        if (
          !this.#current(attempt) ||
          attempt.admitted ||
          attempt.deadline !== deadline
        )
          return;
        if (performance.now() < deadline) {
          this.#armBootstrapTimer(attempt, deadline);
          return;
        }
        this.#fail(
          attempt,
          this.#authorityError() ??
            new CloudAdmissionError('bootstrap_timeout'),
        );
      },
      Math.max(0, deadline - performance.now()),
    );
  }
  async #open(attempt: Attempt): Promise<void> {
    if (!this.#current(attempt) || attempt.sent || attempt.authenticating)
      return;
    const error =
      this.#authorityError() ??
      (performance.now() >= attempt.authenticationDeadline
        ? new CloudAdmissionError('bootstrap_timeout')
        : null);
    if (!this.#current(attempt)) return;
    if (error) {
      this.#fail(attempt, error);
      return;
    }
    attempt.authenticating = true;
    let raw: string;
    try {
      while (true) {
        if (performance.now() >= attempt.authenticationDeadline) {
          this.#fail(attempt, new CloudAdmissionError('bootstrap_timeout'));
          return;
        }
        const proofStartedAt = Date.now();
        if (proofStartedAt >= this.#token.expiresAt) {
          this.#fail(
            attempt,
            this.#authorityError() ??
              new CloudAdmissionError('invalid_request'),
          );
          return;
        }
        const proof = await buildSessionTokenProof({
          ...this.#sessionHolder,
          token: this.#token.token,
          audience: this.#audience,
          origin: this.#origin,
          nowMs: proofStartedAt,
          grantExpiresAt: this.#token.expiresAt,
        });
        if (!this.#current(attempt)) return;
        const expired = this.#authorityError();
        if (expired) {
          this.#fail(attempt, expired);
          return;
        }
        if (performance.now() >= attempt.authenticationDeadline) {
          this.#fail(attempt, new CloudAdmissionError('bootstrap_timeout'));
          return;
        }
        const proofExpiresAtSeconds = Math.min(
          Math.floor(proofStartedAt / 1_000) + 30,
          Math.floor(this.#token.expiresAt / 1_000),
        );
        if (Math.floor(Date.now() / 1_000) >= proofExpiresAtSeconds) continue;
        raw = serializeSessionJwtAuthentication(
          this.#token.sessionId,
          this.#token.token,
          proof,
        );
        const finalAuthorityError = this.#authorityError();
        if (finalAuthorityError) {
          this.#fail(attempt, finalAuthorityError);
          return;
        }
        if (performance.now() >= attempt.authenticationDeadline) {
          this.#fail(attempt, new CloudAdmissionError('bootstrap_timeout'));
          return;
        }
        if (Math.floor(Date.now() / 1_000) >= proofExpiresAtSeconds) continue;
        break;
      }
    } catch {
      if (!this.#current(attempt)) return;
      this.#fail(
        attempt,
        this.#authorityError() ?? new CloudAdmissionError('invalid_request'),
      );
      return;
    }
    if (!this.#current(attempt)) return;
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
      return;
    }
    if (this.#current(attempt) && !attempt.admitted)
      this.#armBootstrapTimer(attempt, attempt.admissionDeadline);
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
      value.type.startsWith('runtime.voice.')
    ) {
      if (
        this.#authorization?.state !== 'active' ||
        this.#denied ||
        this.#expired ||
        this.#terminal
      )
        return;
      const event = decodeCloudVoiceEvent(raw);
      if (
        event &&
        event.connectionId === this.#ready?.connectionId &&
        event.attemptId === this.#voiceAttemptId
      ) {
        if (event.type === 'runtime.voice.sdp.answer') {
          const pending = this.#voiceAnswers.get(event.requestId);
          if (!pending || pending.attemptId !== event.attemptId) return;
          clearTimeout(pending.timer);
          this.#voiceAnswers.delete(event.requestId);
          pending.resolve(event.sdp);
        }
        if (event.type === 'runtime.voice.tool_call') {
          if (this.#voiceInvocations.has(event.invocationId)) return;
          if (this.#voiceInvocations.size >= 256) {
            this.#endVoiceAttempt(
              'failed',
              new ConnectorError(
                'transport',
                'Cloud voice invocation limit reached.',
                { retryable: false },
              ),
            );
            return;
          }
          this.#voiceInvocations.add(event.invocationId);
        }
        if (event.type === 'runtime.voice.closed') {
          this.#endVoiceAttempt(
            event.reason,
            new ConnectorError('cancelled', 'Cloud voice attempt closed.'),
            false,
          );
        }
        this.#notifyVoiceHandlers(event);
      }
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
      if (control.type === 'runtime.token.replaced') {
        if (!isReplacementAck(value) || !this.#renewalInstalled)
          this.#fail(attempt, new CloudAdmissionError('invalid_request'));
        else this.#replacementAck(attempt, value);
        return;
      }
      if (control.type === 'runtime.token.replacement-rejected') {
        if (!isReplacementRejection(value) || !this.#renewalInstalled)
          this.#fail(attempt, new CloudAdmissionError('invalid_request'));
        else this.#replacementRejected(attempt, value);
        return;
      }
      if (!isAuthorization(value)) {
        this.#fail(attempt, new CloudAdmissionError('invalid_request'));
        return;
      }
      if (this.#denied) return;
      if (value.state === 'denied') {
        this.#denied = true;
        this.#terminal = new CloudAdmissionError('denied');
        const owner = this.#renewal;
        if (owner) {
          if (owner.timer !== null) clearTimeout(owner.timer);
          owner.timer = null;
          owner.candidate = null;
          owner.callback = null;
          owner.deadline = null;
        }
        this.#setAuthorization({ state: 'denied', reason: 'denied' });
        if (owner && this.#renewal === owner)
          this.#renewalStatus(owner, { state: 'denied', error: 'denied' });
      } else {
        if (value.state === 'active') this.#remotePause = null;
        else if (value.reason !== 'expired') this.#remotePause = value.reason;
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
  #replacementRejected(attempt: Attempt, value: ReplacementRejection): void {
    const owner = this.#renewal;
    const candidate = owner?.candidate;
    if (
      !owner ||
      !candidate ||
      !this.#renewalCurrent(owner) ||
      this.#denied ||
      this.#terminal ||
      this.#renewalDenied ||
      value.sessionId !== this.#token.sessionId ||
      value.connectionId !== owner.binding?.connectionId ||
      value.exchangeId !== candidate.exchangeId ||
      value.replacementId !== candidate.exchange?.replacementId
    )
      return;
    if (candidate.token.expiresAt <= Date.now()) {
      this.#renewalTick(owner);
      return;
    }
    if (value.code === 'invalid_request') {
      this.#fail(attempt, new CloudAdmissionError('invalid_request'));
      return;
    }
    if (value.code === 'denied') {
      owner.candidate = null;
      owner.busy = false;
      owner.deadline = null;
      if (owner.timer !== null) clearTimeout(owner.timer);
      owner.timer = null;
      this.#renewalDenied = true;
      this.#renewalStatus(owner, { state: 'denied', error: 'denied' });
      return;
    }
    if (value.code === 'temporary_failure' && owner.deadline === null) return;
    if (value.code !== 'temporary_failure') {
      owner.candidate = null;
      owner.busy = false;
    }
    this.#renewalBackoff(owner);
  }
  #replacementAck(attempt: Attempt, value: ReplacementAck): void {
    const owner = this.#renewal;
    const candidate = owner?.candidate;
    const current = this.#ready;
    if (
      !owner ||
      !candidate ||
      !current ||
      !this.#renewalCurrent(owner) ||
      this.#denied ||
      this.#terminal ||
      this.#renewalDenied
    )
      return;
    if (
      value.projectId !== current.projectId ||
      value.sessionId !== current.sessionId ||
      value.connectionId !== current.connectionId ||
      value.exchangeId !== candidate.exchangeId ||
      value.replacementId !== candidate.exchange?.replacementId ||
      value.expiresAt !== candidate.token.expiresAt ||
      value.lifecycleGeneration !== current.lifecycleGeneration ||
      value.bindingRevision < current.bindingRevision ||
      value.tokenGeneration < current.tokenGeneration
    )
      return;
    if (candidate.token.expiresAt <= Date.now()) {
      this.#renewalTick(owner);
      return;
    }
    if (owner.timer !== null) clearTimeout(owner.timer);
    owner.timer = null;
    owner.candidate = null;
    owner.deadline = null;
    owner.busy = false;
    owner.retries = 0;
    this.#token = candidate.token;
    this.#ready = Object.freeze({
      ...current,
      bindingRevision: value.bindingRevision,
      tokenGeneration: value.tokenGeneration,
      expiresAt: value.expiresAt,
    });
    this.#binding = this.#ready;
    owner.binding = this.#ready;
    owner.due = value.expiresAt - 60_000;
    owner.status = Object.freeze({ state: 'scheduled' });
    const renewalStatus = owner.status;
    this.#expired = false;
    let authorizationSnapshot: Readonly<CloudAuthorization> | null = null;
    if (this.#remotePause)
      authorizationSnapshot = this.#setAuthorization(
        { state: 'paused', reason: this.#remotePause },
        false,
      );
    else if (this.#authorization?.reason === 'expired')
      authorizationSnapshot = this.#setAuthorization(
        { state: 'active', reason: 'valid' },
        false,
      );
    if (this.#current(attempt)) {
      if (attempt.expiryTimer !== null) clearTimeout(attempt.expiryTimer);
      this.#scheduleExpiry(attempt);
    }
    try {
      const notification = this.#onSessionTokenReplaced?.(candidate.token);
      if (notification) void Promise.resolve(notification).catch(() => {});
    } catch {
      // Cache observers cannot undo a durable Runtime replacement.
    }
    if (!this.#current(attempt)) return;
    if (authorizationSnapshot) this.#notifyAuthorization(authorizationSnapshot);
    if (!this.#current(attempt)) return;
    notify(
      owner.observers,
      renewalStatus,
      () => this.#renewal === owner && owner.status === renewalStatus,
    );
    if (this.#renewalCurrent(owner)) this.#renewalTick(owner);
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
      this.#remotePause = null;
      this.#binding = this.#ready;
      attempt.admitted = true;
      if (attempt.bootstrapTimer !== null) clearTimeout(attempt.bootstrapTimer);
      attempt.bootstrapTimer = null;
      this.#setAuthorization({ state: 'active', reason: 'valid' });
      if (!this.#current(attempt)) return;
      const owner = this.#renewal;
      if (owner && !owner.attempt) {
        owner.attempt = attempt;
        owner.binding = this.#ready;
        owner.due = this.#token.expiresAt - 60_000;
        this.#renewalTick(owner);
      }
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
    this.#endVoiceAttempt(
      error instanceof CloudAdmissionError && error.code === 'denied'
        ? 'revoked'
        : this.#expired || this.#authorization?.reason === 'expired'
          ? 'expired'
          : 'failed',
      error,
    );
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
    const notifyRenewal = this.#renewal
      ? this.#retireRenewal(this.#renewal)
      : null;
    if (attempt.bootstrapTimer !== null) clearTimeout(attempt.bootstrapTimer);
    if (attempt.expiryTimer !== null) clearTimeout(attempt.expiryTimer);
    attempt.bootstrapTimer = null;
    attempt.expiryTimer = null;
    const denied =
      error instanceof CloudAdmissionError && error.code === 'denied';
    if (denied) this.#denied = true;
    if (error.retryable === false) this.#terminal = error;
    attempt.reject(error);
    this.#rejectPending(error);
    if (denied) this.#setAuthorization({ state: 'denied', reason: 'denied' });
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
    notifyRenewal?.();
  }
}

function detachProvisional(provisional: ProvisionalSocket): void {
  clearTimeout(provisional.timer);
  if (provisional.abort)
    provisional.signal?.removeEventListener('abort', provisional.abort);
  provisional.abort = null;
}

function releaseProvisional(provisional: ProvisionalSocket): void {
  detachProvisional(provisional);
  provisional.unusable = true;
  closeSocket(provisional.socket);
}

function closeSocket(socket: WebSocket): void {
  try {
    if (
      socket.readyState !== WebSocket.CLOSED &&
      socket.readyState !== WebSocket.CLOSING
    )
      socket.close(1000);
  } catch {
    // Native socket cleanup cannot authorize or install a connection.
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
    value.protocol === 'session-jwt-v2' &&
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
type ReplacementAck = Omit<CloudReady, 'type' | 'resume'> & {
  type: 'runtime.token.replaced';
  exchangeId: string;
  replacementId: string;
};
function isReplacementAck(value: unknown): value is ReplacementAck {
  return (
    strictKeys(value, [
      'type',
      'protocol',
      'projectId',
      'sessionId',
      'lifecycleGeneration',
      'connectionId',
      'exchangeId',
      'replacementId',
      'bindingRevision',
      'tokenGeneration',
      'expiresAt',
    ]) &&
    value.type === 'runtime.token.replaced' &&
    value.protocol === 'session-jwt-v2' &&
    identifier(value.projectId) &&
    typeof value.sessionId === 'string' &&
    value.sessionId.trim().length > 0 &&
    identifier(value.connectionId) &&
    typeof value.replacementId === 'string' &&
    /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value.replacementId) &&
    positive(value.lifecycleGeneration) &&
    positive(value.bindingRevision) &&
    positive(value.tokenGeneration) &&
    positive(value.expiresAt) &&
    isReplacementExchangeId(value.exchangeId)
  );
}
type ReplacementRejection = {
  sessionId: string;
  connectionId: string;
  exchangeId: string;
  replacementId: string;
  code:
    | 'denied'
    | 'temporary_failure'
    | 'superseded'
    | 'expired'
    | 'invalid_request';
};
function isReplacementRejection(value: unknown): value is ReplacementRejection {
  return (
    strictKeys(value, [
      'type',
      'protocol',
      'sessionId',
      'connectionId',
      'exchangeId',
      'replacementId',
      'code',
    ]) &&
    value.type === 'runtime.token.replacement-rejected' &&
    value.protocol === 'session-jwt-v2' &&
    typeof value.sessionId === 'string' &&
    value.sessionId.trim().length > 0 &&
    identifier(value.connectionId) &&
    typeof value.replacementId === 'string' &&
    /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value.replacementId) &&
    isReplacementExchangeId(value.exchangeId) &&
    typeof value.code === 'string' &&
    [
      'denied',
      'temporary_failure',
      'superseded',
      'expired',
      'invalid_request',
    ].includes(value.code)
  );
}
function isRejection(
  value: unknown,
): value is { code: Exclude<CloudAdmissionErrorCode, 'bootstrap_timeout'> } {
  return (
    strictKeys(value, ['type', 'protocol', 'code']) &&
    value.type === 'runtime.admission.rejected' &&
    value.protocol === 'session-jwt-v2' &&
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
    value.protocol === 'session-jwt-v2' &&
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
function isCanonicalBrowserOrigin(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === 'https:' &&
      parsed.origin === value &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}
function canonicalRuntimeAudience(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol !== 'wss:' ||
      parsed.pathname !== '/connect' ||
      parsed.search ||
      parsed.hash ||
      parsed.username ||
      parsed.password
    )
      return null;
    return `${parsed.origin}/connect`;
  } catch {
    return null;
  }
}
function validSessionHolder(value: unknown): value is Readonly<SessionHolder> {
  try {
    if (
      !value ||
      typeof value !== 'object' ||
      Object.keys(value).length !== 2 ||
      !Object.hasOwn(value, 'privateKey') ||
      !Object.hasOwn(value, 'publicJwk')
    )
      return false;
    const holder = value as SessionHolder;
    const key = holder.privateKey;
    const jwk = holder.publicJwk;
    return (
      !!key &&
      key.type === 'private' &&
      key.algorithm.name === 'ECDSA' &&
      (key.algorithm as EcKeyAlgorithm).namedCurve === 'P-256' &&
      !key.extractable &&
      key.usages.includes('sign') &&
      !!jwk &&
      typeof jwk === 'object' &&
      jwk.crv === 'P-256' &&
      jwk.kty === 'EC' &&
      Object.keys(jwk).length === 4
    );
  } catch {
    return false;
  }
}
function grantId(token: string): string {
  try {
    const payload = JSON.parse(
      new TextDecoder().decode(decodeBase64Url(token.split('.')[1])),
    ) as { jti?: unknown };
    if (typeof payload.jti === 'string' && payload.jti.length > 0)
      return payload.jti;
  } catch {
    // Invalid prior grants cannot be used to construct a replacement proof.
  }
  throw new TypeError('Invalid prior session grant.');
}
function decodeBase64Url(value: string): Uint8Array {
  const decoded = atob(
    value.replace(/-/g, '+').replace(/_/g, '/') +
      '='.repeat((4 - (value.length % 4)) % 4),
  );
  return Uint8Array.from(decoded, (char) => char.charCodeAt(0));
}
function closeError(code: number): ConnectorError {
  const codes: Record<number, CloudAdmissionErrorCode> = {
    4409: 'session_occupied',
    4403: 'denied',
    4404: 'not_found',
    4400: 'invalid_request',
    1013: 'temporary_failure',
    4408: 'bootstrap_timeout',
    4410: 'superseded',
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
