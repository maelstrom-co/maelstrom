import type { Orchestrator } from '../orchestrator/orchestrator.js';
import type { CloudConnector } from './connectors/cloud-connector.js';

/** Immutable customer-authorized close capture, separate from token acquisition. */
export interface SessionCloseBinding {
  /** Authoritative project selected by the customer backend. */
  readonly projectId: string;
  /** Exact session identity, without normalization. */
  readonly sessionId: string;
  /** Retained UUID for this explicit operation only. */
  readonly operationId: string;
  /** Close never acquires or renews a token. */
  readonly operation: 'close';
  /** Generation captured by the application, never refreshed for a retry. */
  readonly expectedLifecycleGeneration: number;
}
/** Independently acknowledged remote effects; local retirement is not remote completion. */
export interface SessionCloseReceipt extends SessionCloseBinding {
  /** Acknowledged lifecycle generation, absent when lifecycle is unknown. */
  readonly resultLifecycleGeneration: number | null;
  /** Pending and unknown do not authorize replay. */
  readonly state: 'pending' | 'unknown' | 'completed' | 'rejected';
  /** Positive facts survive uncertainty in the other effects. */
  readonly effects: {
    /** Native lifecycle acknowledgement. */
    readonly lifecycle: 'not_started' | 'confirmed' | 'unknown';
    /** Close has no token purpose. */
    readonly token: 'not_applicable';
    /** Remote access fencing, not local disconnection. */
    readonly accessFence:
      | 'not_applicable'
      | 'confirmed'
      | 'pending'
      | 'unknown';
    /** Retention acknowledgement, not empty-history inference. */
    readonly history: 'retained' | 'pending' | 'unknown';
  };
}
/** Retain this owner above renders; each new owner represents a new explicit intent. */
export interface SessionCloseOwner {
  /** Retires the captured installation and invokes the customer callback at most once. */
  close(): Promise<Readonly<SessionCloseReceipt>>;
}
const positive = (v: unknown): v is number =>
  Number.isSafeInteger(v) && Number(v) > 0;
const exact = (
  v: unknown,
  fields: readonly string[],
): v is Record<string, unknown> =>
  !!v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.keys(v).length === fields.length &&
  fields.every((k) => Object.hasOwn(v, k));
const bindingFields = [
  'projectId',
  'sessionId',
  'operationId',
  'operation',
  'expectedLifecycleGeneration',
] as const;
function receipt(
  value: unknown,
  binding: SessionCloseBinding,
): Readonly<SessionCloseReceipt> {
  if (
    !exact(value, [
      ...bindingFields,
      'resultLifecycleGeneration',
      'state',
      'effects',
    ]) ||
    !bindingFields.every((k) => value[k] === binding[k]) ||
    typeof value.state !== 'string' ||
    !['pending', 'unknown', 'completed', 'rejected'].includes(value.state) ||
    !exact(value.effects, ['lifecycle', 'token', 'accessFence', 'history'])
  )
    throw Error('Invalid close receipt');
  const e = value.effects;
  if (
    e.token !== 'not_applicable' ||
    typeof e.lifecycle !== 'string' ||
    !['not_started', 'confirmed', 'unknown'].includes(e.lifecycle) ||
    typeof e.accessFence !== 'string' ||
    !['not_applicable', 'confirmed', 'pending', 'unknown'].includes(
      e.accessFence,
    ) ||
    typeof e.history !== 'string' ||
    !['retained', 'pending', 'unknown'].includes(e.history)
  )
    throw Error('Invalid close receipt');
  if (
    e.lifecycle === 'confirmed'
      ? !positive(value.resultLifecycleGeneration) ||
        (value.resultLifecycleGeneration !==
          binding.expectedLifecycleGeneration &&
          value.resultLifecycleGeneration !==
            binding.expectedLifecycleGeneration + 1) ||
        e.accessFence === 'not_applicable'
      : value.resultLifecycleGeneration !== null ||
        (e.lifecycle === 'unknown'
          ? e.accessFence !== 'unknown'
          : e.accessFence !== 'not_applicable' || e.history === 'pending')
  )
    throw Error('Invalid close receipt');
  if (
    (value.state === 'completed' &&
      (e.lifecycle !== 'confirmed' ||
        e.accessFence !== 'confirmed' ||
        e.history !== 'retained')) ||
    (value.state === 'rejected' && e.lifecycle !== 'not_started')
  )
    throw Error('Invalid close receipt');
  return Object.freeze({
    ...binding,
    resultLifecycleGeneration: value.resultLifecycleGeneration,
    state: value.state,
    effects: Object.freeze({ ...e }),
  }) as Readonly<SessionCloseReceipt>;
}
/**
 * Creates an explicit close owner without executing it. Supply only the matching
 * connector/orchestrator installation and a separately authorized backend close
 * callback. Retain the owner across renders; neither teardown nor reconnect calls it.
 * A fresh reopen needs a new token intent and new installation.
 *
 * Later connector replacement does not retarget or invalidate this intent. Close
 * retires the captured connector, and the Orchestrator only if it still owns that
 * connector. A replacement remains locally alive but may be remotely fenced if it
 * shares the captured lifecycle; browser credentials cannot prove lifecycle
 * equivalence. Backend authorization and generation checks remain authoritative.
 * @throws If the immutable close capture, initial installation, or callback is invalid.
 */
export function createSessionCloseOwner(
  input: SessionCloseBinding,
  local: {
    /** Installation to retire permanently. */ connector: CloudConnector;
    /** Local output and work owner. */ orchestrator: Orchestrator;
  },
  closeSession: (
    binding: Readonly<SessionCloseBinding>,
  ) => Promise<SessionCloseReceipt>,
): SessionCloseOwner {
  if (
    !exact(input, bindingFields) ||
    input.operation !== 'close' ||
    typeof input.projectId !== 'string' ||
    !input.projectId.length ||
    input.projectId.length > 256 ||
    typeof input.sessionId !== 'string' ||
    !input.sessionId.trim().length ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      input.operationId,
    ) ||
    !positive(input.expectedLifecycleGeneration) ||
    typeof closeSession !== 'function'
  )
    throw Error('Invalid close intent');
  const binding = Object.freeze({ ...input });
  const connector = local.connector;
  const retireOrchestrator =
    local.orchestrator.captureSessionRetirement(connector);
  let outcome: Promise<Readonly<SessionCloseReceipt>> | undefined;
  return Object.freeze({
    close() {
      if (outcome) return outcome;
      let resolve!: (value: Readonly<SessionCloseReceipt>) => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<Readonly<SessionCloseReceipt>>(
        (done, fail) => {
          resolve = done;
          reject = fail;
        },
      );
      const pending = { promise, resolve, reject };
      outcome = promise;
      try {
        connector.retireSession(binding.sessionId);
        retireOrchestrator();
      } catch (error) {
        pending.reject(error);
        return outcome;
      }
      void Promise.resolve()
        .then(() => closeSession(binding))
        .then(
          (value) => {
            try {
              pending.resolve(receipt(value, binding));
            } catch {
              pending.resolve(unknown());
            }
          },
          () => pending.resolve(unknown()),
        );
      return outcome;
    },
  });
  function unknown(): Readonly<SessionCloseReceipt> {
    return Object.freeze({
      ...binding,
      resultLifecycleGeneration: null,
      state: 'unknown',
      effects: Object.freeze({
        lifecycle: 'unknown',
        token: 'not_applicable',
        accessFence: 'unknown',
        history: 'unknown',
      }),
    });
  }
}
