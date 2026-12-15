// @vitest-environment happy-dom

import type { EngineConnector } from '@maelstrom-co/client';
import { createTestConnector } from '@maelstrom-co/client/_testing';
import { createMaelstrom } from '@maelstrom-co/react';
import { RealtimeVoiceError } from '@maelstrom-co/realtime';
import { LiveTransportError } from '@maelstrom-co/realtime-protocol/openai-live';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearPlaygroundKey,
  playgroundKeyStore,
  setElevenLabsAgentId,
  setElevenLabsApiKey,
  setElevenLabsVoiceId,
  setPlaygroundKey,
} from '../lib/playground-key-store';
import { speechAdmissionStore } from '../lib/speech-admission';
import { selectVoiceProvider, voiceProviderStore } from '../lib/voice-provider';

interface VoiceResultStub {
  state: string;
  error: unknown;
  provider?: 'live' | 'elevenlabs';
  switching?: boolean;
  connect: () => Promise<void>;
  switchProvider?: (provider: 'elevenlabs') => Promise<void>;
}

let voiceResult: VoiceResultStub;
let browserKeyMode = true;
const createDemoConnectorMock = vi.hoisted(() => vi.fn());
const m = createMaelstrom({ vessels: [] });
type ProviderProps = ComponentProps<typeof m.Provider>;

vi.doMock('../lib/maelstrom', () => ({
  m: {
    ...m,
    // The home Vessels are not registered here, so the seeded first screen
    // stays out of the real Provider.
    Provider: ({
      initialLayout: _initialLayout,
      ...props
    }: ProviderProps & { initialLayout?: unknown }) => (
      <m.Provider {...(props as ProviderProps)} />
    ),
    useVoice: () => voiceResult,
    useTouchedInstances: () => new Set<string>(),
    Chart: () => null,
    Devtools: () => null,
  },
  prepareBrowserOpenAIVoice: () => false,
}));
vi.doMock('../lib/connector', () => ({
  createDemoConnector: createDemoConnectorMock,
}));
vi.doMock('../lib/hosted-mode', () => ({
  isHosted: () => false,
  usesBrowserKey: () => browserKeyMode,
  usesBrowserOpenAIVoice: () => true,
}));
vi.doMock('../lib/hosted-vad', () => ({
  preloadHostedVadAssets: async () => {},
}));
vi.doMock('../lib/diagnostic-capture', () => ({
  diagnosticCapture: { stop: () => {} },
}));
vi.doMock('../lib/use-touched-instances', () => ({
  useFlashInstances: () => {},
}));
vi.doMock('./demo-header', () => ({
  DemoHeader: ({ children }: { children: ReactNode }) => (
    <header>{children}</header>
  ),
}));
vi.doMock('./first-run-hint', () => ({ FirstRunHint: () => null }));
vi.doMock('./intent-input', () => ({ IntentInput: () => null }));
vi.doMock('./keyless-demo', () => ({
  KeylessDemo: ({ cleanupMessage }: { cleanupMessage?: string }) => (
    <p>{cleanupMessage}</p>
  ),
}));
vi.doMock('./suggestion-chips', () => ({ SuggestionChips: () => null }));
vi.doMock('./vessel-option-sync', () => ({ VesselOptionSync: () => null }));
vi.doMock('./standalone-speech', () => ({
  StandaloneSpeech: ({
    onOpenAIApiKeySave,
    onConversationSetupSaved,
    setCleanupMessage,
  }: {
    onOpenAIApiKeySave: (apiKey: string) => void;
    onConversationSetupSaved?: () => void;
    setCleanupMessage?: (message: string) => void;
  }) => (
    <>
      <button
        type="button"
        onClick={() => onOpenAIApiKeySave('visitor-openai-key-for-setup')}
      >
        Save standalone OpenAI key
      </button>
      <button
        type="button"
        onClick={() => {
          selectVoiceProvider('elevenlabs');
          onConversationSetupSaved?.();
        }}
      >
        Complete ElevenLabs setup
      </button>
      <button
        type="button"
        onClick={() => setCleanupMessage?.('Agent deletion succeeded.')}
      >
        Complete agent cleanup
      </button>
    </>
  ),
}));
vi.doMock('./key-drawer', () => ({
  KeyDrawer: ({
    isOpen,
    errorMessage,
    onSave,
  }: {
    isOpen: boolean;
    errorMessage?: string | null;
    onSave: (key: string) => void;
  }) =>
    isOpen ? (
      <div role="dialog" aria-label="API key">
        {errorMessage}
        {!errorMessage && (
          <button
            type="button"
            onClick={() => onSave('test-only-not-a-provider-key')}
          >
            Save key
          </button>
        )}
      </div>
    ) : null,
}));
const { HomePage } = await import('./home-page');

class MeasuredResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe() {
    this.callback(
      [{ contentRect: { width: 1024 } } as ResizeObserverEntry],
      this as unknown as ResizeObserver,
    );
  }
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', MeasuredResizeObserver);
  browserKeyMode = true;
  createDemoConnectorMock.mockReset();
  createDemoConnectorMock.mockImplementation(() => idleConnector());
  setPlaygroundKey('test-only-not-a-provider-key');
  selectVoiceProvider('live');
  voiceResult = {
    state: 'idle',
    error: undefined,
    provider: 'live',
    switching: false,
    connect: async () => {},
    switchProvider: async () => {},
  };
});

afterEach(() => {
  cleanup();
  clearPlaygroundKey();
  speechAdmissionStore.setState(() => ({ owner: null }));
  vi.unstubAllGlobals();
});

describe('HomePage voice key errors', () => {
  it('reports a failed setup switch and restores the active provider selection', async () => {
    voiceResult = {
      ...voiceResult,
      provider: 'live',
      switchProvider: async () => {
        throw new Error('private switch detail');
      },
    };
    const view = await renderHome();
    const menu = view.getByText('Voice').closest('details');
    fireEvent.click(view.getByText('Voice'));
    fireEvent.click(
      view.getByRole('button', { name: /complete elevenlabs setup/i }),
    );
    await waitFor(() => expect(voiceProviderStore.state.provider).toBe('live'));
    expect(menu?.open).toBe(false);
    expect(view.getByRole('alert').textContent).toContain(
      'Could not switch voice provider. Try again.',
    );
    expect(view.getByRole('alert').textContent).not.toContain(
      'private switch detail',
    );
  });

  it('clears the setup-switch alert when a menu retry activates ElevenLabs', async () => {
    let switchAttempts = 0;
    voiceResult = {
      ...voiceResult,
      provider: 'live',
      switchProvider: async () => {
        switchAttempts++;
        if (switchAttempts === 1) throw new Error('private switch detail');
        voiceResult.provider = 'elevenlabs';
      },
    };
    const view = await renderHome();
    openVoiceMenu(view);
    fireEvent.click(
      view.getByRole('button', { name: /complete elevenlabs setup/i }),
    );
    await waitFor(() => expect(view.getByRole('alert')).toBeTruthy());
    setElevenLabsApiKey('visitor-elevenlabs-key');
    setElevenLabsAgentId('visitor-agent');
    setElevenLabsVoiceId('visitor-voice');

    openVoiceMenu(view);
    fireEvent.click(view.getByRole('button', { name: /elevenlabs agents/i }));
    view.rerender(<HomePage />);

    await waitFor(() => expect(view.queryByRole('alert')).toBeNull());
    expect(voiceProviderStore.state.provider).toBe('elevenlabs');
  });

  it('reports a refused automatic voice start and lets visitors retry after speech cleanup', async () => {
    clearPlaygroundKey();
    selectVoiceProvider('live');
    const owner = Symbol('test-speech-owner');
    speechAdmissionStore.setState(() => ({ owner }));
    const connect = vi.fn(async () => {});
    voiceResult = { ...voiceResult, connect };
    const view = await renderHome();

    fireEvent.click(view.getByRole('button', { name: /save key/i }));
    expect((await view.findByRole('alert')).textContent).toContain(
      'Voice is busy with speech playback. Try starting voice again.',
    );
    expect(connect).not.toHaveBeenCalled();

    speechAdmissionStore.setState(() => ({ owner: null }));
    fireEvent.click(view.getByRole('button', { name: /retry voice start/i }));
    expect(connect).toHaveBeenCalledOnce();
    expect(view.queryByRole('alert')).toBeNull();
  });

  it('clears blocked-start feedback when ordinary voice startup succeeds', async () => {
    clearPlaygroundKey();
    selectVoiceProvider('live');
    const owner = Symbol('test-speech-owner');
    speechAdmissionStore.setState(() => ({ owner }));
    const connect = vi.fn(async () => {});
    voiceResult = { ...voiceResult, connect };
    const view = await renderHome();

    fireEvent.click(view.getByRole('button', { name: /save key/i }));
    expect((await view.findByRole('alert')).textContent).toContain(
      'Voice is busy with speech playback.',
    );
    expect(connect).not.toHaveBeenCalled();

    speechAdmissionStore.setState(() => ({ owner: null }));
    expect(view.getByRole('alert').textContent).toContain(
      'Voice is busy with speech playback.',
    );

    voiceResult.state = 'connected';
    view.rerender(<HomePage />);
    await waitFor(() => expect(view.queryByRole('alert')).toBeNull());
  });

  it('preserves cleanup status when removing the OpenAI key swaps the demo subtree', async () => {
    const view = await renderHome();
    openVoiceMenu(view);
    fireEvent.click(
      view.getByRole('button', { name: /complete agent cleanup/i }),
    );
    clearPlaygroundKey();
    await waitFor(() =>
      expect(view.getByText('Agent deletion succeeded.')).toBeTruthy(),
    );
  });

  it('saves standalone setup keys without remounting the local server-key session', async () => {
    browserKeyMode = false;
    const view = await renderHome();
    openVoiceMenu(view);
    const connectorCount = createDemoConnectorMock.mock.calls.length;

    fireEvent.click(
      view.getByRole('button', { name: /save standalone openai key/i }),
    );
    await waitFor(() =>
      expect(playgroundKeyStore.state.apiKey).toBe(
        'visitor-openai-key-for-setup',
      ),
    );

    expect(createDemoConnectorMock).toHaveBeenCalledTimes(connectorCount);
  });

  it.each([
    [
      'an HTTP 401 exchange',
      new LiveTransportError('exchange_rejected', { status: 401 }),
    ],
    ['a missing key', new LiveTransportError('missing_key')],
  ])(
    'reopens the key drawer with the Live key message for %s',
    async (_case, cause) => {
      voiceResult = {
        ...voiceResult,
        state: 'error',
        error: new RealtimeVoiceError(
          'CONNECTION_FAILED',
          'Live connection failed',
          cause,
        ),
      };

      const view = await renderHome();

      expect(view.getByRole('dialog', { name: 'API key' }).textContent).toBe(
        'Live could not use this API key. Update the key, then reconnect.',
      );
    },
  );

  it('leaves the key drawer closed when Live fails for a reason other than the key', async () => {
    voiceResult = {
      ...voiceResult,
      state: 'error',
      error: new RealtimeVoiceError(
        'CONNECTION_FAILED',
        'Live connection failed',
        new LiveTransportError('exchange_rejected', { status: 429 }),
      ),
    };

    const view = await renderHome();

    expect(view.queryByRole('dialog')).toBeNull();
  });

  it('keeps reopening the key drawer with the mint message when a token mint fails', async () => {
    voiceResult = {
      ...voiceResult,
      state: 'error',
      error: new RealtimeVoiceError(
        'TOKEN_MINT_FAILED',
        'Token mint failed',
        new Error('That key was rejected.'),
      ),
    };

    const view = await renderHome();

    expect(view.getByRole('dialog', { name: 'API key' }).textContent).toBe(
      'That key was rejected.',
    );
  });
});

async function renderHome() {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<HomePage />);
  });
  return view;
}

function openVoiceMenu(view: ReturnType<typeof render>) {
  fireEvent.click(view.getByText('Voice'));
}

function idleConnector(): EngineConnector {
  return createTestConnector({ process: () => new Promise(() => {}) });
}
