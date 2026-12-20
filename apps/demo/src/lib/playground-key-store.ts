import { Store } from '@tanstack/store';

const LEGACY_STORAGE_KEY = 'maelstrom-playground-key';

export interface PlaygroundKeyState {
  readonly apiKey: string | null;
  readonly elevenLabsApiKey: string | null;
  readonly elevenLabsAgentId: string | null;
  readonly elevenLabsVoiceId: string | null;
  readonly elevenLabsSetupReceipt: object | null;
  readonly speechElevenLabsApiKey: string | null;
  readonly speechElevenLabsVoiceId: string | null;
}

/**
 * Removes keys persisted by earlier demo versions. New keys live only in the
 * module-scoped store, but leaving an old plaintext key behind would preserve
 * the risk that removing persistence is meant to eliminate.
 */
function removeLegacyPersistedKey(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    }
  } catch {
    // Storage can be unavailable in restricted browser contexts. The current
    // session still remains memory-only because this module never reads it.
  }
}

function removeLegacyKeyWrittenByAnotherTab(event: StorageEvent): void {
  if (event.key === LEGACY_STORAGE_KEY && event.newValue !== null) {
    removeLegacyPersistedKey();
  }
}

removeLegacyPersistedKey();
// A tab still running the previous bundle can write the key back after this
// bundle's startup cleanup. Storage events fire in the other same-origin tabs,
// so any current tab removes that late legacy write immediately.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', removeLegacyKeyWrittenByAnotherTab);
}

let conversationSetupGeneration = 0;

export function beginElevenLabsConversationSetup(): number {
  conversationSetupGeneration += 1;
  return conversationSetupGeneration;
}

export function getElevenLabsConversationSetupGeneration(): number {
  return conversationSetupGeneration;
}

export function isCurrentElevenLabsConversationSetup(
  generation: number,
): boolean {
  return conversationSetupGeneration === generation;
}

export const playgroundKeyStore = new Store<PlaygroundKeyState>({
  apiKey: null,
  elevenLabsApiKey: null,
  elevenLabsAgentId: null,
  elevenLabsVoiceId: null,
  elevenLabsSetupReceipt: null,
  speechElevenLabsApiKey: null,
  speechElevenLabsVoiceId: null,
});

export function setPlaygroundKey(apiKey: string): void {
  beginElevenLabsConversationSetup();
  playgroundKeyStore.setState((state) =>
    state.apiKey === apiKey ? state : { ...state, apiKey },
  );
}

export function clearPlaygroundKey(): void {
  beginElevenLabsConversationSetup();
  playgroundKeyStore.setState((state) => ({ ...state, apiKey: null }));
  removeLegacyPersistedKey();
}

export function setElevenLabsApiKey(elevenLabsApiKey: string): void {
  beginElevenLabsConversationSetup();
  playgroundKeyStore.setState((state) =>
    state.elevenLabsApiKey === elevenLabsApiKey
      ? state
      : {
          ...state,
          elevenLabsApiKey,
          elevenLabsAgentId: null,
          elevenLabsVoiceId: null,
          elevenLabsSetupReceipt: null,
        },
  );
}

export function clearElevenLabsApiKey(): void {
  beginElevenLabsConversationSetup();
  playgroundKeyStore.setState((state) => ({
    ...state,
    elevenLabsApiKey: null,
    elevenLabsAgentId: null,
    elevenLabsVoiceId: null,
    elevenLabsSetupReceipt: null,
    speechElevenLabsApiKey: null,
    speechElevenLabsVoiceId: null,
  }));
}

export function clearElevenLabsAgentId(): void {
  beginElevenLabsConversationSetup();
  playgroundKeyStore.setState((state) => ({
    ...state,
    elevenLabsAgentId: null,
    elevenLabsSetupReceipt: null,
  }));
}

export function setElevenLabsAgentId(elevenLabsAgentId: string): void {
  beginElevenLabsConversationSetup();
  playgroundKeyStore.setState((state) =>
    state.elevenLabsAgentId === elevenLabsAgentId
      ? state
      : { ...state, elevenLabsAgentId, elevenLabsSetupReceipt: null },
  );
}

export function setElevenLabsVoiceId(elevenLabsVoiceId: string): void {
  beginElevenLabsConversationSetup();
  playgroundKeyStore.setState((state) =>
    state.elevenLabsVoiceId === elevenLabsVoiceId
      ? state
      : {
          ...state,
          elevenLabsVoiceId,
          elevenLabsAgentId: null,
          elevenLabsSetupReceipt: null,
        },
  );
}

export function setSpeechElevenLabsSetup(
  apiKey: string,
  voiceId: string,
): void {
  playgroundKeyStore.setState((state) => ({
    ...state,
    speechElevenLabsApiKey: apiKey,
    speechElevenLabsVoiceId: voiceId,
  }));
}

export function clearSpeechElevenLabsSetup(): void {
  playgroundKeyStore.setState((state) => ({
    ...state,
    speechElevenLabsApiKey: null,
    speechElevenLabsVoiceId: null,
  }));
}

export function setElevenLabsConversationSetup(setup: {
  readonly openAIApiKey?: string;
  readonly apiKey: string;
  readonly voiceId: string;
  readonly agentId: string;
  readonly receipt: object | null;
}): void {
  beginElevenLabsConversationSetup();
  playgroundKeyStore.setState((state) => ({
    ...state,
    apiKey: setup.openAIApiKey ?? state.apiKey,
    elevenLabsApiKey: setup.apiKey,
    elevenLabsAgentId: setup.agentId,
    elevenLabsVoiceId: setup.voiceId,
    elevenLabsSetupReceipt: setup.receipt,
  }));
}
