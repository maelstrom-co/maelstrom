/** Direct browser WebSocket integration and explicit agent provisioning for ElevenAgents. */
export { ElevenLabsAdapter } from './elevenlabs-adapter.js';
export type {
  ElevenLabsAdapterOptions,
  ElevenLabsToolCallId,
} from './elevenlabs-adapter.types.js';
export { parseFrame, validateConversationUrl } from './elevenlabs-protocol.js';
export {
  setupElevenLabsAgent,
  cleanupElevenLabsAgent,
  ElevenLabsSetupError,
} from './setup-elevenlabs-agent.js';
export type {
  CleanupElevenLabsAgentOptions,
  SetupElevenLabsAgentOptions,
  SetupElevenLabsAgentResult,
} from './setup-elevenlabs-agent.js';
export type { ElevenLabsFrame } from './elevenlabs-protocol.js';
