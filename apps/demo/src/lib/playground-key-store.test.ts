// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearElevenLabsApiKey,
  clearPlaygroundKey,
  setElevenLabsAgentId,
  setElevenLabsVoiceId,
  setSpeechElevenLabsSetup,
  setElevenLabsConversationSetup,
  playgroundKeyStore,
  setElevenLabsApiKey,
  setPlaygroundKey,
} from './playground-key-store';

const LEGACY_STORAGE_KEY = 'maelstrom-playground-key';

describe('playgroundKeyStore', () => {
  beforeEach(() => {
    localStorage.clear();
    clearPlaygroundKey();
    clearElevenLabsApiKey();
  });

  afterEach(() => {
    localStorage.clear();
    clearPlaygroundKey();
    clearElevenLabsApiKey();
  });

  it('keeps the key in memory without writing browser storage', () => {
    setPlaygroundKey('sk-abc');

    expect(playgroundKeyStore.state.apiKey).toBe('sk-abc');
    expect(localStorage.getItem(LEGACY_STORAGE_KEY)).toBeNull();
  });

  it('clearPlaygroundKey removes the in-memory key', () => {
    setPlaygroundKey('sk-abc');
    clearPlaygroundKey();

    expect(playgroundKeyStore.state.apiKey).toBeNull();
  });

  it('keeps the ElevenLabs key separate and memory-only', () => {
    setPlaygroundKey('openai-key');
    setElevenLabsApiKey('elevenlabs-key');

    expect(playgroundKeyStore.state.apiKey).toBe('openai-key');
    setElevenLabsVoiceId('voice-id');
    setElevenLabsAgentId('agent-id');

    expect(playgroundKeyStore.state.elevenLabsApiKey).toBe('elevenlabs-key');
    expect(playgroundKeyStore.state.elevenLabsAgentId).toBe('agent-id');
    expect(playgroundKeyStore.state.elevenLabsVoiceId).toBe('voice-id');
    expect(localStorage.length).toBe(0);
  });

  it('preserves store identity when a visitor saves unchanged setup', () => {
    setPlaygroundKey('openai-key');
    setElevenLabsApiKey('elevenlabs-key');
    setElevenLabsVoiceId('voice-id');
    setElevenLabsAgentId('agent-id');
    const savedSetup = playgroundKeyStore.state;

    setPlaygroundKey('openai-key');
    setElevenLabsApiKey('elevenlabs-key');
    setElevenLabsVoiceId('voice-id');
    setElevenLabsAgentId('agent-id');

    expect(playgroundKeyStore.state).toBe(savedSetup);
  });

  it('publishes a verified conversation setup atomically and invalidates it on replacement', () => {
    const receipt = {};
    setElevenLabsConversationSetup({
      openAIApiKey: 'openai-key',
      apiKey: 'elevenlabs-key',
      voiceId: 'voice-id',
      agentId: 'agent-id',
      receipt,
    });
    expect(playgroundKeyStore.state).toMatchObject({
      apiKey: 'openai-key',
      elevenLabsApiKey: 'elevenlabs-key',
      elevenLabsVoiceId: 'voice-id',
      elevenLabsAgentId: 'agent-id',
      elevenLabsSetupReceipt: receipt,
    });

    setElevenLabsVoiceId('replacement-voice');
    expect(playgroundKeyStore.state.elevenLabsAgentId).toBeNull();
    expect(playgroundKeyStore.state.elevenLabsSetupReceipt).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('keeps speech-only credentials separate from a verified conversation setup', () => {
    const receipt = {};
    setElevenLabsConversationSetup({
      apiKey: 'conversation-key',
      voiceId: 'conversation-voice',
      agentId: 'conversation-agent',
      receipt,
    });
    setSpeechElevenLabsSetup('speech-key', 'speech-voice');

    expect(playgroundKeyStore.state).toMatchObject({
      elevenLabsApiKey: 'conversation-key',
      elevenLabsVoiceId: 'conversation-voice',
      elevenLabsAgentId: 'conversation-agent',
      elevenLabsSetupReceipt: receipt,
      speechElevenLabsApiKey: 'speech-key',
      speechElevenLabsVoiceId: 'speech-voice',
    });

    clearElevenLabsApiKey();
    expect(playgroundKeyStore.state.speechElevenLabsApiKey).toBeNull();
    expect(playgroundKeyStore.state.speechElevenLabsVoiceId).toBeNull();
  });

  it('clearing one provider key leaves the other provider key unchanged', () => {
    setPlaygroundKey('openai-key');
    setElevenLabsApiKey('elevenlabs-key');
    setElevenLabsAgentId('agent-id');
    setElevenLabsVoiceId('voice-id');

    clearElevenLabsApiKey();

    expect(playgroundKeyStore.state.apiKey).toBe('openai-key');
    expect(playgroundKeyStore.state.elevenLabsApiKey).toBeNull();
    expect(playgroundKeyStore.state.elevenLabsAgentId).toBeNull();
    expect(playgroundKeyStore.state.elevenLabsVoiceId).toBeNull();
  });
});

describe('legacy persisted key cleanup', () => {
  afterEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it('deletes keys saved by earlier releases instead of restoring them', async () => {
    localStorage.setItem(LEGACY_STORAGE_KEY, 'sk-preexisting');
    vi.resetModules();

    const fresh = await import('./playground-key-store');

    expect(fresh.playgroundKeyStore.state.apiKey).toBeNull();
    expect(localStorage.getItem(LEGACY_STORAGE_KEY)).toBeNull();
  });

  it('deletes a legacy key written later by a tab running the old bundle', async () => {
    vi.resetModules();
    await import('./playground-key-store');
    localStorage.setItem(LEGACY_STORAGE_KEY, 'sk-old-tab');

    window.dispatchEvent(
      new StorageEvent('storage', {
        key: LEGACY_STORAGE_KEY,
        newValue: 'sk-old-tab',
      }),
    );

    expect(localStorage.getItem(LEGACY_STORAGE_KEY)).toBeNull();
  });

  it('still starts keyless when browser storage access is blocked', async () => {
    const original = Object.getOwnPropertyDescriptor(
      globalThis,
      'localStorage',
    );
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('blocked', 'SecurityError');
      },
    });
    vi.resetModules();

    try {
      const fresh = await import('./playground-key-store');
      expect(fresh.playgroundKeyStore.state.apiKey).toBeNull();
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original);
      vi.resetModules();
    }
  });
});
