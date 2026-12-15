import type { SpeechTransport } from '@maelstrom-co/speech-elevenlabs';

import { isElevenLabsLocalTestingAvailable } from './elevenlabs-local-testing';

export const TTD_ENDPOINT = (model: 'eleven_v4' | 'eleven_v4_turbo') =>
  `wss://api.elevenlabs.io/v1/text-to-dialogue/stream-input?model_id=${model}&output_format=pcm_24000`;

interface TTDTransportOptions {
  readonly socketFactory?: (url: string) => WebSocket;
  readonly getSetup?: () =>
    | {
        readonly openAIApiKey: string | null;
        readonly apiKey: string | null;
        readonly agentId: string | null;
        readonly voiceId: string | null;
      }
    | undefined;
}

type TTDServerMessage = Record<string, unknown>;

export type SpeechFailureCategory =
  | 'access'
  | 'voice'
  | 'resource'
  | 'setup'
  | 'transport'
  | 'stream'
  | 'playback'
  | 'unknown';

export class SpeechFailure extends Error {
  constructor(
    readonly category: SpeechFailureCategory,
    readonly audioReceived: boolean,
  ) {
    super(
      category === 'setup'
        ? 'Synthesis setup failed.'
        : category === 'stream'
          ? 'Invalid response stream.'
          : category === 'transport'
            ? 'Connection ended before completion.'
            : 'Speech generation failed.',
    );
    this.name = 'SpeechFailure';
  }
}

const SERVER_FIELDS = new Set([
  'audio',
  'is_final',
  'is_final_audio_for_turn',
  'alignment',
  'normalized_alignment',
  'text',
  'voice_id',
  'error',
  'message',
  'code',
  'param',
]);

function parseServerMessage(data: unknown): TTDServerMessage {
  if (typeof data !== 'string') throw new Error('Invalid response frame.');
  const parsed: unknown = JSON.parse(data);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid response shape.');
  }
  const message = parsed as TTDServerMessage;
  if (Object.keys(message).some((field) => !SERVER_FIELDS.has(field))) {
    throw new Error('Unsupported response shape.');
  }
  for (const field of [
    'audio',
    'text',
    'voice_id',
    'error',
    'message',
  ] as const) {
    if (field in message && typeof message[field] !== 'string') {
      throw new Error('Invalid response field.');
    }
  }
  for (const field of ['is_final', 'is_final_audio_for_turn'] as const) {
    if (field in message && typeof message[field] !== 'boolean') {
      throw new Error('Invalid response field.');
    }
  }
  for (const field of ['alignment', 'normalized_alignment'] as const) {
    if (
      field in message &&
      message[field] !== null &&
      (typeof message[field] !== 'object' || Array.isArray(message[field]))
    ) {
      throw new Error('Invalid response field.');
    }
  }
  if (
    'code' in message &&
    typeof message.code !== 'string' &&
    typeof message.code !== 'number'
  ) {
    throw new Error('Invalid response field.');
  }
  if (
    'param' in message &&
    message.param !== null &&
    typeof message.param !== 'string'
  ) {
    throw new Error('Invalid response field.');
  }
  if (
    ![
      'audio',
      'is_final',
      'is_final_audio_for_turn',
      'error',
      'message',
      'code',
    ].some((field) => field in message)
  ) {
    throw new Error('Unsupported response message.');
  }
  return message;
}

/** Creates the fixed-origin TTD transport for explicitly initiated local testing. */
export function createElevenLabsTTDTransport(
  options: TTDTransportOptions = {},
): SpeechTransport {
  return (request, emit) =>
    new Promise<void>((resolve, reject) => {
      if (!isElevenLabsLocalTestingAvailable() || request.signal?.aborted) {
        reject(new SpeechFailure('setup', false));
        return;
      }
      const setup = options.getSetup?.();
      if (
        !setup?.openAIApiKey ||
        !setup.apiKey ||
        !setup.agentId ||
        !setup.voiceId
      ) {
        reject(new SpeechFailure('setup', false));
        return;
      }
      const apiKey = setup.apiKey;
      if (
        !request.text.trim() ||
        !request.voiceId.trim() ||
        setup.voiceId !== request.voiceId
      ) {
        reject(new SpeechFailure('voice', false));
        return;
      }

      let socket: WebSocket;
      try {
        socket = (options.socketFactory ?? ((url) => new WebSocket(url)))(
          TTD_ENDPOINT(request.model),
        );
      } catch {
        reject(new SpeechFailure('setup', false));
        return;
      }
      let settled = false;
      let finalReceived = false;
      let audioReceived = false;
      let startupTimer: ReturnType<typeof setTimeout> | undefined;
      let inactivityTimer: ReturnType<typeof setTimeout> | undefined;
      const clearTimers = () => {
        if (startupTimer !== undefined) clearTimeout(startupTimer);
        if (inactivityTimer !== undefined) clearTimeout(inactivityTimer);
        startupTimer = undefined;
        inactivityTimer = undefined;
      };
      const clean = () => {
        clearTimers();
        request.signal?.removeEventListener('abort', abort);
        socket.onopen = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
      };
      const fail = (
        category: SpeechFailureCategory,
        receivedAudio = audioReceived,
      ) => {
        if (settled) return;
        settled = true;
        clean();
        try {
          socket.close();
        } catch {
          /* Best effort only. */
        }
        reject(new SpeechFailure(category, receivedAudio));
      };
      const abort = () => fail('setup');
      request.signal?.addEventListener('abort', abort, { once: true });
      startupTimer = setTimeout(() => fail('transport'), 15_000);
      if (request.signal?.aborted) {
        abort();
        return;
      }

      socket.onopen = () => {
        if (settled) return;
        if (startupTimer !== undefined) clearTimeout(startupTimer);
        startupTimer = undefined;
        inactivityTimer = setTimeout(() => fail('transport'), 30_000);
        try {
          socket.send(
            JSON.stringify({ voices: [request.voiceId], xi_api_key: apiKey }),
          );
          socket.send(
            JSON.stringify({
              inputs: [{ text: request.text, voice_id: request.voiceId }],
            }),
          );
          // TTD sends is_final only after this protocol input-close command.
          socket.send(JSON.stringify({ close_socket: true }));
        } catch {
          fail('setup');
        }
      };
      socket.onmessage = (event) => {
        if (settled) return;
        let message: TTDServerMessage;
        try {
          message = parseServerMessage(event.data);
        } catch {
          fail('stream');
          return;
        }
        if ('error' in message || 'message' in message || 'code' in message) {
          fail('unknown');
          return;
        }
        if (message.audio !== undefined) {
          if (typeof message.audio !== 'string') {
            fail('stream');
            return;
          }
          try {
            const binary = atob(message.audio);
            const audio = Uint8Array.from(binary, (character) =>
              character.charCodeAt(0),
            );
            if (audio.length) {
              audioReceived = true;
              if (inactivityTimer !== undefined) clearTimeout(inactivityTimer);
              inactivityTimer = setTimeout(() => fail('transport'), 30_000);
            }
            emit({ type: 'audio', audio });
          } catch {
            fail('stream');
            return;
          }
        }
        if (message.is_final === true) {
          finalReceived = true;
          settled = true;
          clean();
          emit({ type: 'completed' });
          try {
            socket.close();
          } catch {
            /* Terminal marker already proves generation completion. */
          }
          resolve();
        } else if (message.is_final_audio_for_turn === true) {
          // A turn boundary is not the closing-flush completion marker.
          return;
        } else if (
          message.is_final !== undefined &&
          message.is_final !== false
        ) {
          fail('stream');
        }
      };
      socket.onerror = () => fail('transport');
      socket.onclose = () => {
        if (!finalReceived) fail('transport');
      };
    });
}
