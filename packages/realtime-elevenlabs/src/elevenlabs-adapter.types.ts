import type { ToolCallId } from '@maelstrom-co/protocol';

/** Options for constructing {@link ElevenLabsAdapter}. */
export interface ElevenLabsAdapterOptions {
  /** Mints a fresh direct ElevenLabs signed URL for each connection attempt. */
  readonly getSignedUrl: (signal: AbortSignal) => Promise<string>;
  /** Fixed visitor-selected voice override permitted by the configured agent. */
  readonly voiceId: string;
  /** Optional native WebSocket factory for deterministic tests. */
  readonly createWebSocket?: (url: string) => WebSocket;
  /** Optional audio capture override for deterministic tests. */
  readonly getUserMedia?: (
    constraints: MediaStreamConstraints,
  ) => Promise<MediaStream>;
  /** Optional AudioContext factory for deterministic tests. */
  readonly createAudioContext?: () => AudioContext;
}

/** A valid native provider call identifier, retained without rewriting. */
export type ElevenLabsToolCallId = ToolCallId;
