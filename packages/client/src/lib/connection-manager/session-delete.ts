import type { Orchestrator } from '../orchestrator/orchestrator.js';
import type { CloudConnector } from './connectors/cloud-connector.js';

/** Immutable, separately customer-authorized deletion; never a token operation. */
export interface SessionDeleteBinding {
  /** Authoritative project selected by the customer backend. */ readonly projectId: string;
  /** Exact permanently reserved identity. */ readonly sessionId: string;
  /** Original UUID retained across uncertain outcomes. */ readonly operationId: string;
  /** Explicit deletion only. */ readonly operation: 'delete';
  /** Captured generation, never refreshed for a retry. */ readonly expectedLifecycleGeneration: number;
}
/** Independent positive remote facts, not inferred from local retirement or absence. */
export interface SessionDeleteReceipt extends SessionDeleteBinding {
  /** Acknowledged next generation, or null when unknown. */ readonly resultLifecycleGeneration:
    | number
    | null;
  /** Uncertainty never authorizes replay. */ readonly state:
    | 'pending'
    | 'unknown'
    | 'completed'
    | 'rejected';
  /** Independently acknowledged required effects. */ readonly effects: {
    /** Runtime lifecycle acknowledgement. */ readonly lifecycle:
      | 'not_started'
      | 'confirmed'
      | 'unknown';
    /** Deletion never issues a token. */ readonly token: 'not_applicable';
    /** Positive remote termination/fencing acknowledgement. */ readonly accessFence:
      | 'not_applicable'
      | 'confirmed'
      | 'pending'
      | 'unknown';
    /** Fenced retained-content removal acknowledgement. */ readonly history:
      | 'deleted'
      | 'pending'
      | 'unknown';
  };
}
/** Retain above renders; creating another owner represents a new explicit intent. */
export interface SessionDeleteOwner {
  /** Permanently retires local work before one customer callback; never retries. */ delete(): Promise<
    Readonly<SessionDeleteReceipt>
  >;
}
const fields = [
  'projectId',
  'sessionId',
  'operationId',
  'operation',
  'expectedLifecycleGeneration',
] as const;
function exact(
  value: unknown,
  names: readonly string[],
): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === names.length &&
    names.every((k) => Object.hasOwn(value, k))
  );
}
const positive = (v: unknown): v is number =>
  Number.isSafeInteger(v) && Number(v) > 0;
function receipt(
  value: unknown,
  binding: Readonly<SessionDeleteBinding>,
): Readonly<SessionDeleteReceipt> {
  if (
    !exact(value, [
      ...fields,
      'resultLifecycleGeneration',
      'state',
      'effects',
    ]) ||
    !fields.every((k) => value[k] === binding[k]) ||
    typeof value.state !== 'string' ||
    !['pending', 'unknown', 'completed', 'rejected'].includes(value.state) ||
    !exact(value.effects, ['lifecycle', 'token', 'accessFence', 'history'])
  )
    throw Error('Invalid delete receipt');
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
    !['deleted', 'pending', 'unknown'].includes(e.history)
  )
    throw Error('Invalid delete receipt');
  if (
    e.lifecycle === 'confirmed'
      ? !positive(value.resultLifecycleGeneration) ||
        value.resultLifecycleGeneration !==
          binding.expectedLifecycleGeneration + 1 ||
        e.accessFence === 'not_applicable'
      : value.resultLifecycleGeneration !== null ||
        (e.lifecycle === 'unknown'
          ? e.accessFence !== 'unknown'
          : e.accessFence !== 'not_applicable' ||
            e.history === 'pending' ||
            e.history === 'deleted')
  )
    throw Error('Invalid delete receipt');
  if (
    (value.state === 'completed' &&
      (e.lifecycle !== 'confirmed' ||
        e.accessFence !== 'confirmed' ||
        e.history !== 'deleted')) ||
    (value.state === 'rejected' && e.lifecycle !== 'not_started')
  )
    throw Error('Invalid delete receipt');
  return Object.freeze({
    ...binding,
    resultLifecycleGeneration: value.resultLifecycleGeneration,
    state: value.state,
    effects: Object.freeze({ ...e }),
  }) as Readonly<SessionDeleteReceipt>;
}
/**
 * Prepare explicit deletion without executing it. Supply only the matching local
 * installation and a separately authorized customer backend callback. Never call
 * from mount/unmount, renewal, reconnect or token-acquisition callbacks. Retain
 * the owner across renders; pending/unknown outcomes cannot reset local authority.
 *
 * Later connector replacement does not retarget or invalidate this deletion.
 * Delete retires the captured connector, and the Orchestrator only if it still
 * owns that connector, including after restoring it. A replacement remains
 * locally alive, but this deletion may permanently delete shared remote history
 * and remotely fence that replacement. Local preservation does not promise
 * remote survival or history preservation. Backend authorization and the captured
 * generation remain authoritative; uncertainty never authorizes replay.
 * @throws If the immutable capture, initial installation, or callback is invalid.
 */
export function createSessionDeleteOwner(
  input: SessionDeleteBinding,
  local: {
    /** Matching installation to retire permanently. */ connector: CloudConnector;
    /** Local work/output owner. */ orchestrator: Orchestrator;
  },
  deleteSession: (
    binding: Readonly<SessionDeleteBinding>,
  ) => Promise<SessionDeleteReceipt>,
): SessionDeleteOwner {
  if (
    !exact(input, fields) ||
    input.operation !== 'delete' ||
    typeof input.projectId !== 'string' ||
    !input.projectId.length ||
    input.projectId.length > 256 ||
    typeof input.sessionId !== 'string' ||
    !input.sessionId.trim().length ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      input.operationId,
    ) ||
    !positive(input.expectedLifecycleGeneration) ||
    typeof deleteSession !== 'function'
  )
    throw Error('Invalid delete intent');
  const binding = Object.freeze({ ...input });
  const connector = local.connector;
  const retireOrchestrator =
    local.orchestrator.captureSessionRetirement(connector);
  let outcome: Promise<Readonly<SessionDeleteReceipt>> | undefined;
  function unknown(): Readonly<SessionDeleteReceipt> {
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
  return Object.freeze({
    delete() {
      if (outcome) return outcome;
      let resolve!: (value: Readonly<SessionDeleteReceipt>) => void;
      let reject!: (error: unknown) => void;
      outcome = new Promise((done, fail) => {
        resolve = done;
        reject = fail;
      });
      try {
        connector.retireSession(binding.sessionId);
        retireOrchestrator();
      } catch (error) {
        reject(error);
        return outcome;
      }
      void Promise.resolve()
        .then(() => deleteSession(binding))
        .then(
          (value) => {
            try {
              resolve(receipt(value, binding));
            } catch {
              resolve(unknown());
            }
          },
          () => resolve(unknown()),
        );
      return outcome;
    },
  });
}
