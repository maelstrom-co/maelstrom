// @vitest-environment happy-dom

import type {
  AdapterConnectOptions,
  RealtimeAdapterEvent,
  RealtimeProviderAdapter,
} from '@maelstrom-co/realtime';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createMockConnector } from '../lib/__tests__/mock-connector';
import {
  clearElevenLabsApiKey,
  clearPlaygroundKey,
  playgroundKeyStore,
  setElevenLabsConversationSetup,
  setPlaygroundKey,
} from '../lib/playground-key-store';
import { selectVoiceProvider, voiceProviderStore } from '../lib/voice-provider';
import { HomePage } from './home-page';

const { fixtures, FixtureAdapter } = vi.hoisted(() => {
  const fixtures = {
    adapters: [] as FixtureAdapter[],
    fail: false,
    provision: vi.fn(async () => ({
      agentId: 'fixture-agent',
      receipt: { session: 'receipt-canary' },
    })),
    cleanup: vi.fn(async () => {}),
  };

  class FixtureAdapter implements RealtimeProviderAdapter {
    listeners = new Set<(event: RealtimeAdapterEvent) => void>();
    observations = { subscribe: () => () => {} };
    close = () => Promise.resolve();
    starts = 0;
    constructor() {
      if (fixtures.fail) throw new Error('fixture factory failed');
      fixtures.adapters.push(this);
    }
    activateAudio() {}
    async connect(_options: AdapterConnectOptions) {
      this.starts++;
    }
    disconnect() {
      return this.close();
    }
    getAudioStreams() {
      return {};
    }
    injectGrounding() {}
    async sendToolResult() {}
    on(handler: (event: RealtimeAdapterEvent) => void) {
      this.listeners.add(handler);
      return () => {
        this.listeners.delete(handler);
      };
    }
    getTransportSnapshot() {
      return {
        generation: 0,
        state: 'idle',
        finalization: 'pending',
        playback: 'unavailable',
      };
    }
  }
  return { fixtures, FixtureAdapter };
});

vi.mock('@maelstrom-co/realtime-openai', () => ({
  OpenAIAdapter: class extends FixtureAdapter {},
}));
vi.mock('@maelstrom-co/realtime-openai-live', () => ({
  OpenAILiveAdapter: class extends FixtureAdapter {},
}));
vi.mock('@maelstrom-co/realtime-livekit', () => ({
  LiveKitAdapter: class extends FixtureAdapter {},
}));
vi.mock('@maelstrom-co/realtime-elevenlabs', () => ({
  ElevenLabsAdapter: class extends FixtureAdapter {},
  cleanupElevenLabsAgent: fixtures.cleanup,
  setupElevenLabsAgent: fixtures.provision,
  ElevenLabsSetupError: class extends Error {
    readonly code = 'UNKNOWN_OUTCOME';
  },
}));
vi.mock('../lib/connector', () => ({
  createDemoConnector: () => createMockConnector(),
}));
vi.mock('../lib/hosted-vad', () => ({
  HOSTED_VAD_MODEL: 'legacy',
  preloadHostedVadAssets: async () => {},
}));
vi.mock('../lib/elevenlabs-origin-availability', () => ({
  isElevenLabsOriginAvailable: () => true,
}));

beforeEach(() => {
  vi.stubEnv('VITE_HOSTED', '1');
  vi.stubEnv('VITE_BROWSER_KEY_MODE', '1');
  fixtures.adapters = [];
  fixtures.fail = false;
  fixtures.provision.mockReset();
  fixtures.provision.mockResolvedValue({
    agentId: 'fixture-agent',
    receipt: { session: 'receipt-canary' },
  });
  fixtures.cleanup.mockReset();
  fixtures.cleanup.mockResolvedValue(undefined);
  selectVoiceProvider('live');
  clearElevenLabsApiKey();
  setPlaygroundKey('fixture-initial-key-1234567890');
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) {
        if (target.classList.contains('demo-layout-host'))
          this.callback(
            [
              {
                target,
                contentRect: { width: 1440, height: 900 },
              } as ResizeObserverEntry,
            ],
            this as unknown as ResizeObserver,
          );
      }
      disconnect() {}
      unobserve() {}
    },
  );
});

afterEach(() => {
  cleanup();
  clearPlaygroundKey();
  clearElevenLabsApiKey();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each(['remove', 'replace'] as const)(
  'keeps the new selection after a key %s retires a pending owner',
  async (mode) => {
    render(<HomePage />);
    const old = fixtures.adapters[0]!;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    old.close = () => pending;
    fireEvent.click(screen.getByText('Voice').closest('summary')!);
    fireEvent.click(screen.getByRole('button', { name: 'OpenAI Realtime' }));
    expect(
      (
        screen.getByRole('group', {
          name: 'Conversation',
        }) as HTMLFieldSetElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'API key' }));
    if (mode === 'remove') {
      fireEvent.click(screen.getByRole('button', { name: /remove key/i }));
      fireEvent.click(screen.getByText('Voice').closest('summary')!);
      fireEvent.click(screen.getByRole('button', { name: 'OpenAI Realtime' }));
      fireEvent.click(screen.getByRole('button', { name: 'GPT-Live' }));
    } else {
      fireEvent.change(screen.getByLabelText('API key'), {
        target: { value: 'fixture-replacement-key-1234567890' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(fixtures.adapters).toHaveLength(2));
    }
    expect(voiceProviderStore.state.provider).toBe('live');
    const currentCount = fixtures.adapters.length;
    await act(async () => {
      release();
      await pending;
    });
    expect(voiceProviderStore.state.provider).toBe('live');
    expect(screen.getByRole('button', { name: 'GPT-Live' })).toBeDefined();
    expect(fixtures.adapters).toHaveLength(currentCount);
    expect(fixtures.adapters.every((adapter) => adapter.starts === 0)).toBe(
      true,
    );
  },
);

it('selects local ElevenLabs from the single Voice menu without starting a connection', async () => {
  vi.stubEnv('VITE_HOSTED', '0');
  vi.stubEnv('VITE_BROWSER_KEY_MODE', '0');
  vi.stubEnv('DEV', true);
  setElevenLabsConversationSetup({
    apiKey: 'visitor-elevenlabs-key',
    voiceId: 'shared-voice',
    agentId: 'private-agent',
    receipt: {},
  });
  render(<HomePage />);

  fireEvent.click(screen.getByText('Voice').closest('summary')!);
  fireEvent.click(screen.getByRole('button', { name: /elevenlabs agents/i }));

  await waitFor(() =>
    expect(voiceProviderStore.state.provider).toBe('elevenlabs'),
  );
  expect(
    screen
      .getByRole('button', { name: /elevenlabs agents/i })
      .getAttribute('aria-pressed'),
  ).toBe('true');
  expect(fixtures.adapters.every((adapter) => adapter.starts === 0)).toBe(true);
});

it('opens setup instead of switching an unconfigured connected session to ElevenLabs', async () => {
  vi.stubEnv('VITE_HOSTED', '0');
  vi.stubEnv('VITE_BROWSER_KEY_MODE', '1');
  vi.stubEnv('DEV', true);
  render(<HomePage />);

  fireEvent.click(screen.getByText('Voice').closest('summary')!);
  fireEvent.click(
    screen.getByRole('button', {
      name: /elevenlabs agents/i,
    }),
  );

  expect(voiceProviderStore.state.provider).toBe('live');
  expect(
    screen.getByRole('dialog', { name: /add your elevenlabs key/i }),
  ).toBeTruthy();
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(voiceProviderStore.state.provider).toBe('live');
  expect(fixtures.adapters.every((adapter) => adapter.starts === 0)).toBe(true);
});

it('saves local setup into the selected session without starting until Start voice', async () => {
  vi.stubEnv('VITE_HOSTED', '0');
  vi.stubEnv('VITE_BROWSER_KEY_MODE', '1');
  vi.stubEnv('DEV', true);
  render(<HomePage />);
  fireEvent.click(screen.getByLabelText('Start voice'));
  await waitFor(() =>
    expect(
      fixtures.adapters.some(
        (adapter) =>
          adapter.constructor.name === 'OpenAILiveAdapter' &&
          adapter.starts === 1,
      ),
    ).toBe(true),
  );

  fireEvent.click(screen.getByText('Voice').closest('summary')!);
  fireEvent.click(
    screen.getByRole('button', {
      name: /elevenlabs agents/i,
    }),
  );
  expect(voiceProviderStore.state.provider).toBe('live');
  expect(
    screen.getByRole('dialog', { name: /add your elevenlabs key/i }),
  ).toBeTruthy();
  const liveAdapter = fixtures.adapters.find(
    (adapter) => adapter.constructor.name === 'OpenAILiveAdapter',
  );
  expect(liveAdapter?.starts).toBe(1);
  fireEvent.change(screen.getByLabelText('ElevenLabs API key'), {
    target: { value: 'visitor-elevenlabs-key' },
  });
  fireEvent.change(screen.getByLabelText('ElevenLabs voice ID'), {
    target: { value: 'visitor-voice' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  await waitFor(() =>
    expect(playgroundKeyStore.state.elevenLabsAgentId).toBe('fixture-agent'),
  );
  expect(voiceProviderStore.state.provider).toBe('live');
  expect(screen.queryByLabelText('Complete text')).toBeNull();
  expect(fixtures.provision).toHaveBeenCalledWith({
    apiKey: 'visitor-elevenlabs-key',
    voiceId: 'visitor-voice',
    signal: expect.any(AbortSignal),
  });
  expect(liveAdapter?.starts).toBe(1);
  fireEvent.click(screen.getByText('Voice').closest('summary')!);
  fireEvent.click(screen.getByRole('button', { name: /elevenlabs agents/i }));
  await waitFor(() =>
    expect(voiceProviderStore.state.provider).toBe('elevenlabs'),
  );
  const elevenLabsAdapter = fixtures.adapters.find(
    (adapter) => adapter.constructor.name === 'ElevenLabsAdapter',
  );
  expect(elevenLabsAdapter?.starts).toBe(0);
  fireEvent.click(screen.getByLabelText('Start voice'));
  await waitFor(() => expect(elevenLabsAdapter?.starts).toBe(1));
  expect(liveAdapter?.starts).toBe(1);
});

it('keeps the previous provider when provisioning fails and does not start voice', async () => {
  vi.stubEnv('VITE_HOSTED', '0');
  vi.stubEnv('VITE_BROWSER_KEY_MODE', '1');
  vi.stubEnv('DEV', true);
  fixtures.provision.mockRejectedValueOnce(
    new Error('offline fixture failure'),
  );
  render(<HomePage />);
  fireEvent.click(screen.getByText('Voice').closest('summary')!);
  fireEvent.click(
    screen.getByRole('button', {
      name: /elevenlabs agents/i,
    }),
  );
  fireEvent.change(screen.getByLabelText('ElevenLabs API key'), {
    target: { value: 'visitor-elevenlabs-key' },
  });
  fireEvent.change(screen.getByLabelText('ElevenLabs voice ID'), {
    target: { value: 'visitor-voice' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toMatch(
      /offline fixture failure/i,
    ),
  );
  expect(voiceProviderStore.state.provider).toBe('live');
  expect(fixtures.adapters.every((adapter) => adapter.starts === 0)).toBe(true);
});

it('preserves an explicit TTS setup request across the browser-key session mount', async () => {
  vi.stubEnv('VITE_HOSTED', '0');
  vi.stubEnv('VITE_BROWSER_KEY_MODE', '1');
  vi.stubEnv('DEV', true);
  clearPlaygroundKey();
  render(<HomePage />);
  if (screen.queryByRole('dialog')) {
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  }

  fireEvent.click(screen.getByText('Voice').closest('summary')!);
  fireEvent.click(
    screen.getByRole('button', { name: 'ElevenLabs text-to-speech' }),
  );
  fireEvent.change(screen.getByLabelText('ElevenLabs API key'), {
    target: { value: 'visitor-elevenlabs-key' },
  });
  fireEvent.change(screen.getByLabelText('ElevenLabs voice ID'), {
    target: { value: 'visitor-voice' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  expect(voiceProviderStore.state.provider).toBe('live');
  await waitFor(() =>
    expect(screen.getByLabelText('Complete text')).toBeTruthy(),
  );
  expect(fixtures.adapters.every((adapter) => adapter.starts === 0)).toBe(true);
  expect(JSON.stringify(playgroundKeyStore.state)).not.toContain(
    'receipt-canary',
  );
  expect(localStorage.length).toBe(0);
  expect(playgroundKeyStore.state.apiKey).toBeNull();
  expect(playgroundKeyStore.state.elevenLabsAgentId).toBeNull();
  expect(fixtures.provision).not.toHaveBeenCalled();
  expect(fixtures.cleanup).not.toHaveBeenCalled();
});

it('keeps the first browser-key setup selected across the key-triggered session mount', async () => {
  vi.stubEnv('VITE_HOSTED', '0');
  vi.stubEnv('VITE_BROWSER_KEY_MODE', '1');
  vi.stubEnv('DEV', true);
  clearPlaygroundKey();
  render(<HomePage />);
  if (screen.queryByRole('dialog')) {
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  }

  fireEvent.click(screen.getByText('Voice').closest('summary')!);
  fireEvent.click(
    screen.getByRole('button', {
      name: /elevenlabs agents/i,
    }),
  );
  fireEvent.change(screen.getByLabelText('ElevenLabs API key'), {
    target: { value: 'visitor-elevenlabs-key' },
  });
  fireEvent.change(screen.getByLabelText('OpenAI planning API key'), {
    target: { value: 'visitor-openai-key-for-keyless-transition' },
  });
  fireEvent.change(screen.getByLabelText('ElevenLabs voice ID'), {
    target: { value: 'visitor-voice' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(playgroundKeyStore.state.apiKey).toBe(
      'visitor-openai-key-for-keyless-transition',
    ),
  );
  expect(voiceProviderStore.state.provider).toBe('live');
  expect(screen.queryByLabelText('Complete text')).toBeNull();
  expect(fixtures.adapters.every((adapter) => adapter.starts === 0)).toBe(true);
  fireEvent.click(screen.getByText('Voice').closest('summary')!);
  fireEvent.click(screen.getByRole('button', { name: /elevenlabs agents/i }));
  await waitFor(() =>
    expect(voiceProviderStore.state.provider).toBe('elevenlabs'),
  );
  const orb = await screen.findByLabelText('Start voice');
  fireEvent.click(orb);
  await waitFor(() =>
    expect(fixtures.adapters.some((adapter) => adapter.starts === 1)).toBe(
      true,
    ),
  );
  const started = fixtures.adapters.filter((adapter) => adapter.starts > 0);
  expect(started).toHaveLength(1);
  expect(started[0]?.constructor.name).toBe('ElevenLabsAdapter');
});

it('shows actionable switch failure without changing the selected mode and allows retry', async () => {
  render(<HomePage />);
  fixtures.fail = true;
  fireEvent.click(screen.getByText('Voice').closest('summary')!);
  fireEvent.click(screen.getByRole('button', { name: 'OpenAI Realtime' }));
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toMatch(/switch.*try again/i),
  );
  expect(screen.getByRole('alert').closest('details')).toBeNull();
  expect(screen.getByRole('button', { name: 'GPT-Live' })).toBeDefined();
  expect(voiceProviderStore.state.provider).toBe('live');
  fixtures.fail = false;
  fireEvent.click(screen.getByRole('button', { name: 'OpenAI Realtime' }));
  await waitFor(() =>
    expect(voiceProviderStore.state.provider).toBe('realtime'),
  );
  expect(screen.queryByRole('alert')).toBeNull();
  expect(fixtures.adapters.every((adapter) => adapter.starts === 0)).toBe(true);
});
