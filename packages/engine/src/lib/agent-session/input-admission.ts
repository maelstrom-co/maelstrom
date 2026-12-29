import {
  AGENT_WIRE_VERSION,
  type AgentChartRequestInput,
  type AgentErrorEvent,
  AgentInputSchema,
  type AgentRefusedEvent,
  type AgentUiAppliedInput,
  type AgentUtteranceInput,
  type MessageId,
  MessageIdSchema,
} from '@maelstrom-co/protocol';

export const maxPendingInputs = 32;
export const maxRememberedInputIds = 4096;

type RunInput = AgentUtteranceInput | AgentChartRequestInput;

type Refusal =
  | { readonly kind: 'closed' }
  | { readonly kind: 'ignored'; readonly inputId: MessageId }
  | {
      readonly kind: 'rejected';
      readonly event: AgentErrorEvent;
      readonly terminal?: AgentRefusedEvent;
    };

export type Admission =
  | { readonly kind: 'run'; readonly input: RunInput }
  | { readonly kind: 'acknowledgement'; readonly input: AgentUiAppliedInput }
  | Refusal;

interface AdmissionState {
  readonly pendingInputs: number;
  readonly stopped?: boolean;
  readonly closed?: boolean;
}

export interface InputAdmission {
  admit(raw: unknown, readState: () => AdmissionState): Admission;
  forget(): void;
}

export function createInputAdmission(
  acceptsChartRequests = true,
): InputAdmission {
  const seen = new Set<MessageId>();
  return {
    admit(raw, readState) {
      const decoded = AgentInputSchema.safeParse(raw);
      if (!decoded.success)
        return rejected(
          'invalid_input',
          'Invalid Agent Session input.',
          claimedInputId(raw),
        );
      let input = decoded.data;
      if (input.type === 'ui_applied')
        return { kind: 'acknowledgement', input };
      const preliminary = refuse(input, readState());
      if (preliminary !== undefined) return preliminary;
      if (input.type === 'chart_request') {
        try {
          // Schema validation retains nested values in opaque Vessel props and Action parameters.
          const request = structuredClone(input.request);
          if (hasSharedMemory(request))
            return rejected(
              'invalid_input',
              'The Chart request must not contain shared memory.',
              input.inputId,
            );
          input = { ...input, request };
        } catch {
          return rejected(
            'invalid_input',
            'The Chart request must support snapshot cloning.',
            input.inputId,
          );
        }
        // Detachment can run caller code. Commit only against live state.
        const current = refuse(input, readState());
        if (current !== undefined) return current;
      }
      seen.add(input.inputId);
      return { kind: 'run', input };
    },
    forget() {
      seen.clear();
    },
  };

  function refuse(
    input: RunInput,
    { closed, stopped, pendingInputs }: AdmissionState,
  ): Refusal | undefined {
    if (closed) return { kind: 'closed' };
    if (stopped)
      return rejected(
        'session_stopped',
        'The preceding UI change has an unknown outcome.',
        input.inputId,
        input.type === 'chart_request' ? 'fenced' : undefined,
      );
    if (input.type === 'chart_request' && !acceptsChartRequests)
      return rejected(
        'unsupported_input',
        'Client-dispatched Chart requests require a UI-only connection.',
        input.inputId,
        'fenced',
      );
    if (seen.has(input.inputId))
      return { kind: 'ignored', inputId: input.inputId };
    if (input.type === 'chart_request' && pendingInputs > 0)
      return rejected(
        'connection_busy',
        'Wait for pending work to finish, then capture a fresh Chart request.',
        input.inputId,
        'safe',
      );
    if (pendingInputs >= maxPendingInputs)
      return rejected(
        'queue_full',
        `The connection already has ${maxPendingInputs} pending inputs.`,
        input.inputId,
      );
    if (seen.size >= maxRememberedInputIds)
      return rejected(
        'session_capacity',
        'Open a new connection before sending more inputs.',
        input.inputId,
        input.type === 'chart_request' ? 'fenced' : undefined,
      );
    return undefined;
  }
}

function hasSharedMemory(snapshot: object): boolean {
  const visited = new Set<object>();
  const remaining: unknown[] = [snapshot];
  while (remaining.length > 0) {
    const value = remaining.pop();
    if (typeof value !== 'object' || value === null || visited.has(value))
      continue;
    visited.add(value);
    if (
      typeof SharedArrayBuffer !== 'undefined' &&
      value instanceof SharedArrayBuffer
    )
      return true;
    if (value instanceof ArrayBuffer) continue;
    if (
      ArrayBuffer.isView(value) ||
      (typeof WebAssembly !== 'undefined' &&
        value instanceof WebAssembly.Memory)
    ) {
      remaining.push(value.buffer);
    } else if (value instanceof Map) {
      for (const [key, entry] of value) remaining.push(key, entry);
    } else if (value instanceof Set) {
      for (const entry of value) remaining.push(entry);
    } else {
      // Inspect the clone, including non-enumerable data such as Error.cause.
      for (const descriptor of Object.values(
        Object.getOwnPropertyDescriptors(value),
      ))
        if ('value' in descriptor) remaining.push(descriptor.value);
    }
  }
  return false;
}

function claimedInputId(raw: unknown): MessageId | undefined {
  const inputId = MessageIdSchema.safeParse(
    raw && typeof raw === 'object' && 'inputId' in raw
      ? raw.inputId
      : undefined,
  );
  return inputId.success ? inputId.data : undefined;
}

function rejected(
  code: string,
  error: string,
  inputId: MessageId | undefined,
  continuation?: 'safe' | 'fenced',
): Refusal {
  return {
    kind: 'rejected',
    event: {
      type: 'error',
      version: AGENT_WIRE_VERSION,
      ...(inputId === undefined ? {} : { inputId }),
      code,
      error,
    },
    ...(continuation === undefined || inputId === undefined
      ? {}
      : {
          terminal: {
            type: 'refused',
            version: AGENT_WIRE_VERSION,
            inputId,
            code,
            error,
            continuation,
          },
        }),
  };
}
