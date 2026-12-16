const MAX_FRAME_BYTES = 64 * 1024;
const IDENTIFIER = /^[A-Za-z0-9_-]{1,128}$/;

/** A bounded server-owned Cloud voice event carried on the admitted session socket. */
export type CloudVoiceEvent =
  | {
      readonly type: 'runtime.voice.ready';
      readonly connectionId: string;
      readonly attemptId: string;
    }
  | {
      readonly type: 'runtime.voice.sdp.answer';
      readonly connectionId: string;
      readonly attemptId: string;
      readonly requestId: string;
      readonly sdp: string;
    }
  | {
      readonly type: 'runtime.voice.speech_ended';
      /** Admitted Cloud socket identity. */
      readonly connectionId: string;
      /** Current voice attempt. */
      readonly attemptId: string;
      /** Opaque identity for one server-finalized live speech turn. */
      readonly speechId: string;
    }
  | {
      readonly type: 'runtime.voice.output_started';
      /** Admitted Cloud socket identity. */
      readonly connectionId: string;
      /** Current voice attempt. */
      readonly attemptId: string;
      /** Opaque provider output identity. */
      readonly outputId: string;
      /** Interruption whose cancellation this new output resumes, if any. */
      readonly afterInterruptionId?: string;
      /** Live semantic speech turn that caused this output, if any. */
      readonly afterSpeechId?: string;
    }
  | {
      readonly type: 'runtime.voice.tool_call';
      readonly connectionId: string;
      readonly attemptId: string;
      readonly invocationId: string;
      readonly callId: string;
      readonly name: 'submit_intent';
      readonly argumentsJson: string;
    }
  | {
      readonly type: 'runtime.voice.history';
      readonly connectionId: string;
      readonly attemptId: string;
      readonly entries: readonly CloudVoiceHistoryEntry[];
    }
  | {
      readonly type: 'runtime.voice.closed';
      readonly connectionId: string;
      readonly attemptId: string;
      readonly reason: 'stopped' | 'revoked' | 'expired' | 'failed';
    };

/** Canonical completed Cloud conversation item; interruption is represented as uncertain, not as heard text. */
export interface CloudVoiceHistoryEntry {
  /** Opaque Cloud-owned item identity. */
  readonly id: string;
  /** Canonical speaker role. */
  readonly role: 'user' | 'assistant';
  /** Text only when available; uncertain assistant text is not proof of audibility. */
  readonly text?: string;
  /** Server-recorded delivery certainty. */
  readonly delivery: 'complete' | 'uncertain';
  /** Whether canonical text came from spoken audio, typed input, or another source. */
  readonly modality?: 'speech' | 'text' | 'other';
  /** Monotonically increasing per-item revision in additive history snapshots. */
  readonly revision?: number;
}

/** Opaque transport event listener. Payloads are parsed and bounded before delivery. */
export type CloudVoiceEventHandler = (event: CloudVoiceEvent) => void;

/** @internal Correlation metadata for server-created SDP exchange. */
export interface CloudVoiceSdpAnswer {
  readonly attemptId: string;
  readonly requestId: string;
  readonly sdp: string;
}

/** @internal Identifiers are intentionally opaque and contain no user content. */
export function isCloudVoiceIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

/** @internal Mirrors the wider identifier bound used by runtime.ready. */
export function isCloudVoiceConnectionId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.trim().length > 0 && value.length <= 256
  );
}

/** @internal Validate inbound voice events without accepting provider config or credentials. */
export function parseCloudVoiceEvent(value: unknown): CloudVoiceEvent | null {
  if (
    !isObject(value) ||
    typeof value.type !== 'string' ||
    !isCloudVoiceConnectionId(value.connectionId) ||
    !isCloudVoiceIdentifier(value.attemptId)
  )
    return null;
  switch (value.type) {
    case 'runtime.voice.ready':
      return exact(value, ['type', 'connectionId', 'attemptId'])
        ? {
            type: value.type,
            connectionId: value.connectionId,
            attemptId: value.attemptId,
          }
        : null;
    case 'runtime.voice.sdp.answer':
      return exact(value, [
        'type',
        'connectionId',
        'attemptId',
        'requestId',
        'sdp',
      ]) &&
        isCloudVoiceIdentifier(value.requestId) &&
        boundedUtf8Text(value.sdp, 49_152)
        ? {
            type: value.type,
            connectionId: value.connectionId,
            attemptId: value.attemptId,
            requestId: value.requestId,
            sdp: value.sdp,
          }
        : null;
    case 'runtime.voice.speech_ended':
      return exact(value, ['type', 'connectionId', 'attemptId', 'speechId']) &&
        isCloudVoiceIdentifier(value.speechId)
        ? {
            type: value.type,
            connectionId: value.connectionId,
            attemptId: value.attemptId,
            speechId: value.speechId,
          }
        : null;
    case 'runtime.voice.output_started': {
      if (
        !exactOptional(
          value,
          ['type', 'connectionId', 'attemptId', 'outputId'],
          ['afterInterruptionId', 'afterSpeechId'],
        ) ||
        !isCloudVoiceIdentifier(value.outputId) ||
        (value.afterInterruptionId !== undefined &&
          !isCloudVoiceIdentifier(value.afterInterruptionId)) ||
        (value.afterSpeechId !== undefined &&
          !isCloudVoiceIdentifier(value.afterSpeechId))
      )
        return null;
      return {
        type: 'runtime.voice.output_started',
        connectionId: value.connectionId as string,
        attemptId: value.attemptId as string,
        outputId: value.outputId,
        ...(value.afterInterruptionId === undefined
          ? {}
          : { afterInterruptionId: value.afterInterruptionId }),
        ...(value.afterSpeechId === undefined
          ? {}
          : { afterSpeechId: value.afterSpeechId }),
      };
    }
    case 'runtime.voice.tool_call':
      return exact(value, [
        'type',
        'connectionId',
        'attemptId',
        'invocationId',
        'callId',
        'name',
        'argumentsJson',
      ]) &&
        isCloudVoiceIdentifier(value.invocationId) &&
        isCloudVoiceIdentifier(value.callId) &&
        value.name === 'submit_intent' &&
        boundedUtf8Text(value.argumentsJson, 8_192)
        ? {
            type: value.type,
            connectionId: value.connectionId,
            attemptId: value.attemptId,
            invocationId: value.invocationId,
            callId: value.callId,
            name: 'submit_intent',
            argumentsJson: value.argumentsJson,
          }
        : null;
    case 'runtime.voice.history': {
      if (
        !exact(value, ['type', 'connectionId', 'attemptId', 'entries']) ||
        !Array.isArray(value.entries) ||
        value.entries.length > 200
      )
        return null;
      const entries: CloudVoiceHistoryEntry[] = [];
      for (const entry of value.entries) {
        if (
          !isObject(entry) ||
          !exactOptional(
            entry,
            ['id', 'role', 'delivery'],
            ['text', 'modality', 'revision'],
          ) ||
          !isCloudVoiceIdentifier(entry.id) ||
          (entry.role !== 'user' && entry.role !== 'assistant') ||
          (entry.delivery !== 'complete' && entry.delivery !== 'uncertain') ||
          (entry.modality !== undefined &&
            (typeof entry.modality !== 'string' ||
              !['speech', 'text', 'other'].includes(entry.modality))) ||
          (entry.revision !== undefined &&
            (!Number.isSafeInteger(entry.revision) ||
              (entry.revision as number) < 0)) ||
          (entry.text !== undefined && !boundedUtf8Text(entry.text, 8_192))
        )
          return null;
        entries.push({
          id: entry.id,
          role: entry.role,
          ...(entry.text === undefined ? {} : { text: entry.text }),
          delivery: entry.delivery,
          ...(entry.modality === undefined
            ? {}
            : { modality: entry.modality as 'speech' | 'text' | 'other' }),
          ...(entry.revision === undefined
            ? {}
            : { revision: entry.revision as number }),
        });
      }
      return {
        type: value.type,
        connectionId: value.connectionId,
        attemptId: value.attemptId,
        entries,
      };
    }
    case 'runtime.voice.closed':
      return exact(value, ['type', 'connectionId', 'attemptId', 'reason']) &&
        typeof value.reason === 'string' &&
        ['stopped', 'revoked', 'expired', 'failed'].includes(value.reason)
        ? {
            type: value.type,
            connectionId: value.connectionId,
            attemptId: value.attemptId,
            reason: value.reason as
              | 'stopped'
              | 'revoked'
              | 'expired'
              | 'failed',
          }
        : null;
    default:
      return null;
  }
}

/** @internal Decode only bounded JSON text frames. */
export function decodeCloudVoiceEvent(raw: unknown): CloudVoiceEvent | null {
  if (
    typeof raw !== 'string' ||
    new TextEncoder().encode(raw).byteLength > MAX_FRAME_BYTES
  )
    return null;
  try {
    return parseCloudVoiceEvent(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** @internal Accept only fixed voice control shapes; no project config overrides. */
export function encodeCloudVoiceControl(
  value: Record<string, unknown>,
): string {
  const raw = JSON.stringify(value);
  if (new TextEncoder().encode(raw).byteLength > MAX_FRAME_BYTES)
    throw new RangeError('Cloud voice control exceeds frame limit');
  return raw;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function exact(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  return (
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}
function exactOptional(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = ['text'],
): boolean {
  return (
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => [...required, ...optional].includes(key))
  );
}
function boundedUtf8Text(value: unknown, maxBytes: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxBytes &&
    new TextEncoder().encode(value).byteLength <= maxBytes
  );
}
