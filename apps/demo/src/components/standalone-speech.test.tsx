import {
  cleanupElevenLabsAgent,
  ElevenLabsSetupError,
  setupElevenLabsAgent,
} from '@maelstrom-co/realtime-elevenlabs';
import type {
  SpeechFrame,
  SpeechTransport,
} from '@maelstrom-co/speech-elevenlabs';
// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createElevenLabsTTDTransport } from '../lib/elevenlabs-ttd-transport';
import {
  clearElevenLabsApiKey,
  clearPlaygroundKey,
  playgroundKeyStore,
  setElevenLabsConversationSetup,
  setSpeechElevenLabsSetup,
} from '../lib/playground-key-store';
import {
  releaseSpeechAdmission,
  reserveSpeechAdmission,
  speechAdmissionStore,
} from '../lib/speech-admission';
import {
  availableVoiceProviders,
  selectVoiceProvider,
  voiceProviderStore,
  type DemoVoiceProvider,
} from '../lib/voice-provider';
import { StandaloneSpeech } from './standalone-speech';
import { VoiceProviderSelect } from './voice-provider-select';

vi.mock('@maelstrom-co/realtime-elevenlabs', () => ({
  ElevenLabsSetupError: class extends Error {
    constructor(
      readonly code = 'UNKNOWN_OUTCOME',
      message = 'Setup failed',
    ) {
      super(message);
    }
  },
  cleanupElevenLabsAgent: vi.fn(async () => {}),
  setupElevenLabsAgent: vi.fn(async () => ({
    agentId: 'fixture-agent',
    receipt: {},
  })),
}));
vi.mock('../lib/elevenlabs-origin-availability', () => ({
  isElevenLabsOriginAvailable: () => true,
}));

const disconnect = vi.fn(async () => {});
const audioSources: { stopped: boolean }[] = [];
const createAudioContext = () =>
  ({
    currentTime: 0,
    destination: {},
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createBuffer: (_channels: number, length: number, sampleRate: number) => ({
      duration: length / sampleRate,
      getChannelData: () => new Float32Array(length),
    }),
    createBufferSource: () => {
      const source = {
        buffer: null as unknown,
        onended: null as (() => void) | null,
        stopped: false,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(() => {
          source.stopped = true;
        }),
      };
      audioSources.push(source);
      return source;
    },
  }) as unknown as AudioContext;

beforeEach(() => {
  vi.stubEnv('VITE_HOSTED', '0');
  vi.stubEnv('DEV', true);
  disconnect.mockClear();
  vi.mocked(cleanupElevenLabsAgent).mockReset();
  vi.mocked(cleanupElevenLabsAgent).mockResolvedValue(undefined);
  vi.mocked(setupElevenLabsAgent).mockReset();
  vi.mocked(setupElevenLabsAgent).mockResolvedValue({
    agentId: 'fixture-agent',
    receipt: {},
  });
  audioSources.length = 0;
  clearElevenLabsApiKey();
  clearPlaygroundKey();
  const owner = speechAdmissionStore.state.owner;
  if (owner) releaseSpeechAdmission(owner);
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllEnvs();
  clearElevenLabsApiKey();
  clearPlaygroundKey();
  const owner = speechAdmissionStore.state.owner;
  if (owner) releaseSpeechAdmission(owner);
});

async function chooseAndSaveKey(
  transport?: SpeechTransport,
  contextFactory = createAudioContext,
) {
  render(
    <StandaloneSpeech
      embedded
      disconnectConversation={disconnect}
      createAudioContext={contextFactory}
      testTransport={transport}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /set up elevenlabs/i }));
  fireEvent.change(screen.getByLabelText(/elevenlabs api key/i), {
    target: { value: 'visitor-key' },
  });
  fireEvent.change(screen.getByLabelText(/openai planning api key/i), {
    target: { value: 'sk-test-openai-planning-key-123456' },
  });
  fireEvent.change(screen.getByLabelText(/elevenlabs voice id/i), {
    target: { value: 'visitor-voice' },
  });
  fireEvent.click(screen.getByRole('button', { name: /save/i }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  act(() => setSpeechElevenLabsSetup('visitor-key', 'visitor-voice'));
  fireEvent.click(
    screen.getByRole('button', { name: /elevenlabs text-to-speech/i }),
  );
  disconnect.mockClear();
}

class CandidateSocket {
  static current: CandidateSocket | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() {
    CandidateSocket.current = this;
  }
  send() {}
  close() {}
  open() {
    this.onopen?.();
  }
  frame(data: string) {
    this.onmessage?.({ data });
  }
  end() {
    this.onclose?.();
  }
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('StandaloneSpeech', () => {
  it('offers secure-origin ElevenLabs setup in hosted mode', () => {
    vi.stubEnv('VITE_HOSTED', '1');
    render(<StandaloneSpeech embedded disconnectConversation={disconnect} />);

    expect(
      screen.getByText(/add an OpenAI planning key, separate ElevenLabs key/i),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /set up elevenlabs/i }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /elevenlabs text-to-speech/i }),
    ).toBeTruthy();
  });

  it('exposes local conversation setup and a separate speech action without selecting a provider', () => {
    selectVoiceProvider('live');
    render(<StandaloneSpeech embedded disconnectConversation={disconnect} />);

    expect(
      screen.getByText(
        /openai planning key, separate elevenlabs key, and voice id/i,
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /set up elevenlabs/i }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    fireEvent.click(screen.getByRole('button', { name: /set up elevenlabs/i }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    fireEvent.click(
      screen.getByRole('button', { name: /elevenlabs text-to-speech/i }),
    );
    expect(
      screen.getByRole('dialog', { name: /add your elevenlabs key/i }),
    ).toBeTruthy();
    expect(voiceProviderStore.state.provider).toBe('live');
    expect(disconnect).not.toHaveBeenCalled();
  });

  it('saves standalone speech with only an ElevenLabs key and voice and creates no conversation agent', async () => {
    selectVoiceProvider('live');
    render(<StandaloneSpeech disconnectConversation={disconnect} />);
    fireEvent.click(screen.getByRole('button', { name: /elevenlabs speech/i }));
    fireEvent.change(screen.getByLabelText(/elevenlabs api key/i), {
      target: { value: 'speech-only-key' },
    });
    fireEvent.change(screen.getByLabelText(/elevenlabs voice id/i), {
      target: { value: 'speech-only-voice' },
    });
    expect(screen.queryByLabelText(/openai planning api key/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() =>
      expect(playgroundKeyStore.state.speechElevenLabsVoiceId).toBe(
        'speech-only-voice',
      ),
    );
    expect(setupElevenLabsAgent).not.toHaveBeenCalled();
    expect(playgroundKeyStore.state.apiKey).toBeNull();
    expect(playgroundKeyStore.state.elevenLabsAgentId).toBeNull();
    expect(voiceProviderStore.state.provider).toBe('live');
    expect(disconnect).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/complete text/i)).toBeTruthy();
    expect(
      screen.getByText(/visitor-selected voice: speech-only-voice/i),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: /manage elevenlabs key/i }),
    );
    expect(screen.getByLabelText(/elevenlabs api key/i)).toBeTruthy();
    expect(screen.queryByLabelText(/openai planning api key/i)).toBeNull();
    expect(
      screen.getByRole('button', { name: /remove speech setup/i }),
    ).toBeTruthy();
  });

  it('uses speech-only credentials for synthesis without a conversation key', async () => {
    const transport: SpeechTransport = async (request, emit) => {
      expect(request.voiceId).toBe('speech-only-voice');
      emit({ type: 'audio', audio: new Uint8Array([0, 64]) });
      emit({ type: 'completed' });
    };
    selectVoiceProvider('live');
    render(
      <StandaloneSpeech
        disconnectConversation={disconnect}
        createAudioContext={createAudioContext}
        testTransport={transport}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /elevenlabs speech/i }));
    fireEvent.change(screen.getByLabelText(/elevenlabs api key/i), {
      target: { value: 'speech-only-key' },
    });
    fireEvent.change(screen.getByLabelText(/elevenlabs voice id/i), {
      target: { value: 'speech-only-voice' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() =>
      expect(screen.getByLabelText(/complete text/i)).toBeTruthy(),
    );
    fireEvent.change(screen.getByLabelText(/complete text/i), {
      target: { value: 'speak this' },
    });
    fireEvent.click(screen.getByRole('button', { name: /speak/i }));
    await waitFor(() => expect(audioSources).toHaveLength(1));
    expect(disconnect).toHaveBeenCalledOnce();
    expect(playgroundKeyStore.state.apiKey).toBeNull();
    expect(playgroundKeyStore.state.elevenLabsApiKey).toBeNull();
  });

  it('removes speech overrides without clearing conversation setup or its receipt', async () => {
    const receipt = {};
    setElevenLabsConversationSetup({
      apiKey: 'conversation-key',
      voiceId: 'conversation-voice',
      agentId: 'conversation-agent',
      receipt,
    });
    act(() => setSpeechElevenLabsSetup('speech-key', 'speech-voice'));
    render(<StandaloneSpeech disconnectConversation={disconnect} />);
    fireEvent.click(screen.getByRole('button', { name: /elevenlabs speech/i }));
    fireEvent.click(
      screen.getByRole('button', { name: /manage elevenlabs key/i }),
    );
    fireEvent.change(screen.getByLabelText(/elevenlabs api key/i), {
      target: { value: 'speech-key' },
    });
    fireEvent.change(screen.getByLabelText(/elevenlabs voice id/i), {
      target: { value: 'speech-voice' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() =>
      expect(playgroundKeyStore.state.speechElevenLabsApiKey).toBe(
        'speech-key',
      ),
    );
    fireEvent.click(
      screen.getByRole('button', { name: /manage elevenlabs key/i }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: /remove speech setup/i }),
    );

    expect(playgroundKeyStore.state).toMatchObject({
      elevenLabsApiKey: 'conversation-key',
      elevenLabsVoiceId: 'conversation-voice',
      elevenLabsAgentId: 'conversation-agent',
      elevenLabsSetupReceipt: receipt,
      speechElevenLabsApiKey: null,
      speechElevenLabsVoiceId: null,
    });
    fireEvent.click(screen.getByRole('button', { name: /elevenlabs speech/i }));
    expect(
      (screen.getByLabelText(/elevenlabs api key/i) as HTMLInputElement).value,
    ).toBe('');
    expect(
      (screen.getByLabelText(/elevenlabs voice id/i) as HTMLInputElement).value,
    ).toBe('');
  });

  it('does not use conversation credentials when separate speech setup is absent', () => {
    setElevenLabsConversationSetup({
      apiKey: 'conversation-key',
      voiceId: 'conversation-voice',
      agentId: 'conversation-agent',
      receipt: {},
    });
    render(<StandaloneSpeech disconnectConversation={disconnect} />);
    fireEvent.click(screen.getByRole('button', { name: /elevenlabs speech/i }));

    expect(
      (screen.getByLabelText(/elevenlabs api key/i) as HTMLInputElement).value,
    ).toBe('');
    expect(
      (screen.getByLabelText(/elevenlabs voice id/i) as HTMLInputElement).value,
    ).toBe('');
    expect(screen.queryByLabelText(/complete text/i)).toBeNull();
  });

  it('prompts for the separate key and cancellation leaves provider/session untouched', () => {
    render(<StandaloneSpeech disconnectConversation={disconnect} />);
    fireEvent.click(screen.getByRole('button', { name: /elevenlabs speech/i }));

    expect(
      screen.getByRole('dialog', { name: /add your elevenlabs key/i }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));

    expect(screen.queryByLabelText(/complete text/i)).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(disconnect).not.toHaveBeenCalled();
  });

  it('clears a stale setup error when the drawer closes', async () => {
    vi.mocked(setupElevenLabsAgent).mockRejectedValueOnce(
      new ElevenLabsSetupError('REQUEST_FAILED', 'Safe setup failure.'),
    );
    render(<StandaloneSpeech embedded disconnectConversation={disconnect} />);
    fireEvent.click(screen.getByRole('button', { name: /set up elevenlabs/i }));
    fireEvent.change(screen.getByLabelText(/elevenlabs api key/i), {
      target: { value: 'visitor-key' },
    });
    fireEvent.change(screen.getByLabelText(/openai planning api key/i), {
      target: { value: 'sk-test-openai-planning-key-123456' },
    });
    fireEvent.change(screen.getByLabelText(/elevenlabs voice id/i), {
      target: { value: 'visitor-voice' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'Safe setup failure.',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    fireEvent.click(screen.getByRole('button', { name: /set up elevenlabs/i }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('retires the current conversation when visitor agent or voice configuration changes', async () => {
    await chooseAndSaveKey();
    fireEvent.click(screen.getByRole('button', { name: /set up elevenlabs/i }));
    fireEvent.change(screen.getByLabelText(/elevenlabs voice id/i), {
      target: { value: 'replacement-voice' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('retires the conversation when only the visitor ElevenLabs key changes', async () => {
    await chooseAndSaveKey();
    fireEvent.click(screen.getByRole('button', { name: /set up elevenlabs/i }));
    fireEvent.change(screen.getByLabelText(/elevenlabs api key/i), {
      target: { value: 'replacement-visitor-key' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('reports shutdown rejection when replacing visitor agent setup', async () => {
    await chooseAndSaveKey();
    vi.mocked(setupElevenLabsAgent).mockResolvedValueOnce({
      agentId: 'replacement-agent',
      receipt: {},
    });
    disconnect.mockRejectedValueOnce(new Error('private shutdown detail'));
    fireEvent.click(screen.getByRole('button', { name: /set up elevenlabs/i }));
    fireEvent.change(screen.getByLabelText(/elevenlabs voice id/i), {
      target: { value: 'replacement-voice' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByRole('dialog')).toBeTruthy();
    const shutdownStatus = screen.getByRole('alert');
    expect(shutdownStatus.textContent).toContain(
      'Voice could not be shut down safely. End the current conversation and try again.',
    );
    expect(shutdownStatus?.textContent).not.toContain(
      'private shutdown detail',
    );
  });

  it('lets visitors dismiss stale shutdown feedback after recovery', async () => {
    await chooseAndSaveKey();
    disconnect.mockRejectedValueOnce(new Error('private shutdown detail'));
    fireEvent.click(screen.getByRole('button', { name: /set up elevenlabs/i }));
    fireEvent.click(screen.getByRole('button', { name: /remove key/i }));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain(
        'Voice shutdown failed. Your ElevenLabs key was still removed.',
      ),
    );

    fireEvent.click(
      screen.getByRole('button', { name: /dismiss voice shutdown message/i }),
    );
    expect(
      screen.queryByRole('button', { name: /dismiss voice shutdown message/i }),
    ).toBeNull();
  });

  it('keeps shutdown failure visible after the compact voice menu closes', async () => {
    await chooseAndSaveKey();
    cleanup();
    disconnect.mockRejectedValueOnce(new Error('private shutdown detail'));
    render(
      <VoiceProviderSelect
        useVoice={() => ({
          provider: 'live' as DemoVoiceProvider,
          switching: false,
          switchProvider: async () => {},
        })}
        options={availableVoiceProviders()}
        compactMenu
      >
        <StandaloneSpeech
          embedded
          disconnectConversation={disconnect}
          createAudioContext={createAudioContext}
        />
      </VoiceProviderSelect>,
    );
    const details = screen.getByText('Voice').closest('details');
    fireEvent.click(screen.getByText('Voice'));
    fireEvent.click(
      screen.getByRole('button', { name: /elevenlabs text-to-speech/i }),
    );
    expect(details?.open).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /set up elevenlabs/i }));
    fireEvent.click(screen.getByRole('button', { name: /remove key/i }));

    await waitFor(() =>
      expect(playgroundKeyStore.state.elevenLabsApiKey).toBeNull(),
    );
    const status = screen
      .getAllByRole('status')
      .find((item) => item.textContent?.includes('Your ElevenLabs key'));
    expect(status?.textContent).toContain(
      'Voice shutdown failed. Your ElevenLabs key was still removed.',
    );
    expect(status?.textContent).not.toContain('private shutdown detail');
  });

  it('keeps local key removal effective and reports shutdown rejection', async () => {
    await chooseAndSaveKey();
    disconnect.mockRejectedValueOnce(new Error('private shutdown detail'));
    fireEvent.click(screen.getByRole('button', { name: /set up elevenlabs/i }));
    fireEvent.click(screen.getByRole('button', { name: /remove key/i }));

    await waitFor(() =>
      expect(playgroundKeyStore.state.elevenLabsApiKey).toBeNull(),
    );
    const shutdownStatus = screen
      .getAllByRole('status')
      .find((status) => status.textContent?.includes('Voice shutdown failed.'));
    expect(shutdownStatus?.textContent).toContain(
      'Voice shutdown failed. Your ElevenLabs key was still removed.',
    );
    expect(shutdownStatus?.textContent).not.toContain(
      'private shutdown detail',
    );
  });

  it('requires all four visitor inputs and keeps ordinary Speak disabled without an injected acceptance transport', async () => {
    await chooseAndSaveKey();

    expect(screen.getByLabelText(/complete text/i)).toBeTruthy();
    expect(screen.getByLabelText(/model/i)).toBeTruthy();
    expect(
      screen.getByText(/visitor-selected voice: visitor-voice/i),
    ).toBeTruthy();
    expect(screen.getByText(/synthesis sends the complete text/i)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: /speak/i }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      screen.getByText(/complete text is sent directly to elevenlabs/i),
    ).toBeTruthy();
    expect(disconnect).not.toHaveBeenCalled();
  });

  it('offers explicit agent-only cleanup only for a current-session receipt', async () => {
    await chooseAndSaveKey();
    fireEvent.click(
      screen.getByRole('button', { name: /delete provisioned agent/i }),
    );
    await waitFor(() =>
      expect(cleanupElevenLabsAgent).toHaveBeenCalledWith({
        apiKey: 'visitor-key',
        agentId: 'fixture-agent',
        receipt: expect.any(Object),
        signal: expect.any(AbortSignal),
      }),
    );
    expect(screen.getByText(/three client tools remain/i)).toBeTruthy();
    expect(disconnect).toHaveBeenCalled();
  });

  it('bounds cleanup with its owned signal and releases admission after an unknown timeout outcome', async () => {
    await chooseAndSaveKey();
    vi.useFakeTimers();
    vi.mocked(cleanupElevenLabsAgent).mockImplementationOnce(
      ({ signal }) =>
        new Promise((_, reject) => {
          signal?.addEventListener(
            'abort',
            () =>
              reject(
                new ElevenLabsSetupError(
                  'UNKNOWN_OUTCOME',
                  'Cleanup outcome is unknown.',
                ),
              ),
            { once: true },
          );
        }),
    );

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: /delete provisioned agent/i }),
      );
      await Promise.resolve();
    });
    expect(cleanupElevenLabsAgent).toHaveBeenCalledOnce();
    const signal = vi.mocked(cleanupElevenLabsAgent).mock.calls[0]?.[0].signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(speechAdmissionStore.state.owner).not.toBeNull();
    const replacementReceipt = {};
    playgroundKeyStore.setState((state) => ({
      ...state,
      elevenLabsSetupReceipt: replacementReceipt,
    }));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(signal?.aborted).toBe(true);
    expect(speechAdmissionStore.state.owner).toBeNull();
    expect(
      screen
        .getAllByRole('status')
        .some((status) =>
          status.textContent?.includes('Cleanup outcome is unknown.'),
        ),
    ).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(playgroundKeyStore.state.elevenLabsSetupReceipt).toBe(
      replacementReceipt,
    );
    vi.useRealTimers();
  });

  it('reactively retires a receipt after an aborted cleanup settles across remount', async () => {
    await chooseAndSaveKey();
    const cleanupRequest = deferred();
    vi.mocked(cleanupElevenLabsAgent).mockImplementationOnce(async () => {
      await cleanupRequest.promise;
      throw new ElevenLabsSetupError('UNKNOWN_OUTCOME', 'Deletion is unknown.');
    });
    cleanup();
    const first = render(
      <StandaloneSpeech disconnectConversation={disconnect} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /elevenlabs speech/i }));
    fireEvent.click(
      screen.getByRole('button', { name: /delete provisioned agent/i }),
    );
    await waitFor(() => expect(cleanupElevenLabsAgent).toHaveBeenCalledOnce());
    first.unmount();

    render(<StandaloneSpeech disconnectConversation={disconnect} />);
    fireEvent.click(screen.getByRole('button', { name: /elevenlabs speech/i }));
    cleanupRequest.resolve();
    await waitFor(() =>
      expect(playgroundKeyStore.state.elevenLabsSetupReceipt).toBeNull(),
    );
    expect(
      screen.queryByRole('button', { name: /delete provisioned agent/i }),
    ).toBeNull();
    expect(screen.getByText(/not created by this page session/i)).toBeTruthy();
  });

  it('keeps the cleanup receipt retryable after a definitive predispatch failure', async () => {
    await chooseAndSaveKey();
    vi.mocked(cleanupElevenLabsAgent).mockRejectedValueOnce(
      new ElevenLabsSetupError(
        'REQUEST_FAILED',
        'Verification request failed.',
      ),
    );
    fireEvent.click(
      screen.getByRole('button', { name: /delete provisioned agent/i }),
    );
    await waitFor(() =>
      expect(
        screen
          .getAllByRole('status')
          .some((status) =>
            status.textContent?.includes('Verification request failed.'),
          ),
      ).toBe(true),
    );

    const retry = screen.getByRole('button', {
      name: /delete provisioned agent/i,
    });
    expect(retry).toBeTruthy();
    fireEvent.click(retry);
    await waitFor(() =>
      expect(cleanupElevenLabsAgent).toHaveBeenCalledTimes(2),
    );
  });

  it('stops speech-only synthesis when Manage replaces the ElevenLabs key', async () => {
    const transport: SpeechTransport = (request, emit) =>
      new Promise<void>((resolve) => {
        emit({ type: 'audio', audio: new Uint8Array([0, 64]) });
        request.signal?.addEventListener('abort', () => resolve(), {
          once: true,
        });
      });
    selectVoiceProvider('live');
    render(
      <StandaloneSpeech
        disconnectConversation={disconnect}
        createAudioContext={createAudioContext}
        testTransport={transport}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /elevenlabs speech/i }));
    fireEvent.change(screen.getByLabelText(/elevenlabs api key/i), {
      target: { value: 'speech-only-key' },
    });
    fireEvent.change(screen.getByLabelText(/elevenlabs voice id/i), {
      target: { value: 'speech-only-voice' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() =>
      expect(screen.getByLabelText(/complete text/i)).toBeTruthy(),
    );
    disconnect.mockClear();
    fireEvent.change(screen.getByLabelText(/complete text/i), {
      target: { value: 'complete text' },
    });
    fireEvent.click(screen.getByRole('button', { name: /speak/i }));
    await waitFor(() => expect(audioSources).toHaveLength(1));

    fireEvent.click(
      screen.getByRole('button', { name: /manage elevenlabs key/i }),
    );
    fireEvent.change(screen.getByLabelText(/elevenlabs api key/i), {
      target: { value: 'replacement-speech-key' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(audioSources[0]?.stopped).toBe(true);
  });

  it('disables agent deletion while synthesis owns the admission reservation', async () => {
    let started!: () => void;
    const transport: SpeechTransport = (request, emit) =>
      new Promise<void>((resolve) => {
        started = resolve;
        emit({ type: 'audio', audio: new Uint8Array([0, 64]) });
        request.signal?.addEventListener('abort', () => resolve(), {
          once: true,
        });
      });
    await chooseAndSaveKey(transport);
    fireEvent.change(screen.getByLabelText(/complete text/i), {
      target: { value: 'complete text' },
    });
    fireEvent.click(screen.getByRole('button', { name: /speak/i }));
    await waitFor(() => expect(audioSources).toHaveLength(1));

    const deletion = screen.getByRole('button', {
      name: /delete provisioned agent/i,
    }) as HTMLButtonElement;
    expect(deletion.disabled).toBe(true);
    expect(speechAdmissionStore.state.owner).not.toBeNull();
    fireEvent.click(deletion);
    expect(cleanupElevenLabsAgent).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /stop/i }));
    await waitFor(() => expect(speechAdmissionStore.state.owner).toBeNull());
    started();
  });

  it('keeps cleanup admission reserved through explicit Stop until cleanup settles', async () => {
    await chooseAndSaveKey();
    const pendingDisconnect = deferred();
    disconnect.mockImplementationOnce(() => pendingDisconnect.promise);
    fireEvent.click(
      screen.getByRole('button', { name: /delete provisioned agent/i }),
    );
    await waitFor(() => expect(disconnect).toHaveBeenCalledOnce());

    expect(speechAdmissionStore.state.owner).not.toBeNull();
    expect(reserveSpeechAdmission()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(speechAdmissionStore.state.owner).not.toBeNull();
    expect(cleanupElevenLabsAgent).not.toHaveBeenCalled();

    pendingDisconnect.resolve();
    await waitFor(() => expect(speechAdmissionStore.state.owner).toBeNull());
    expect(cleanupElevenLabsAgent).toHaveBeenCalledOnce();
  });

  it('cancels cleanup before vendor deletion when unmounted during shutdown', async () => {
    await chooseAndSaveKey();
    const pendingDisconnect = deferred();
    disconnect.mockImplementationOnce(() => pendingDisconnect.promise);
    fireEvent.click(
      screen.getByRole('button', { name: /delete provisioned agent/i }),
    );
    await waitFor(() => expect(disconnect).toHaveBeenCalledOnce());
    cleanup();

    expect(speechAdmissionStore.state.owner).not.toBeNull();
    expect(reserveSpeechAdmission()).toBeNull();
    pendingDisconnect.resolve();
    await waitFor(() => expect(speechAdmissionStore.state.owner).toBeNull());
    expect(cleanupElevenLabsAgent).not.toHaveBeenCalled();
  });

  it('aborts pending destructive cleanup before visitor credential removal', async () => {
    await chooseAndSaveKey();
    const cleanupRequest = deferred();
    vi.mocked(cleanupElevenLabsAgent).mockImplementationOnce(
      () => cleanupRequest.promise,
    );
    fireEvent.click(
      screen.getByRole('button', { name: /delete provisioned agent/i }),
    );
    await waitFor(() => expect(cleanupElevenLabsAgent).toHaveBeenCalledOnce());
    const signal = vi.mocked(cleanupElevenLabsAgent).mock.calls[0]?.[0].signal;
    expect(signal?.aborted).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /set up elevenlabs/i }));
    fireEvent.click(screen.getByRole('button', { name: /remove key/i }));

    expect(signal?.aborted).toBe(true);
    await waitFor(() =>
      expect(playgroundKeyStore.state.elevenLabsApiKey).toBeNull(),
    );
    cleanupRequest.resolve();
  });

  it('does not let late cleanup completion clear a replacement setup', async () => {
    const originalReceipt = {};
    const cleanupRequest = deferred();
    vi.mocked(setupElevenLabsAgent).mockResolvedValueOnce({
      agentId: 'original-agent',
      receipt: originalReceipt,
    });
    vi.mocked(cleanupElevenLabsAgent).mockImplementationOnce(
      () => cleanupRequest.promise,
    );
    await chooseAndSaveKey();
    fireEvent.click(
      screen.getByRole('button', { name: /delete provisioned agent/i }),
    );
    await waitFor(() => expect(cleanupElevenLabsAgent).toHaveBeenCalledOnce());
    const cleanupSignal = vi.mocked(cleanupElevenLabsAgent).mock.calls[0]?.[0]
      .signal;

    fireEvent.click(screen.getByRole('button', { name: /set up elevenlabs/i }));
    fireEvent.change(screen.getByLabelText(/elevenlabs voice id/i), {
      target: { value: 'replacement-voice' },
    });
    vi.mocked(setupElevenLabsAgent).mockResolvedValueOnce({
      agentId: 'replacement-agent',
      receipt: { replacement: true },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(cleanupSignal?.aborted).toBe(true);

    cleanupRequest.resolve();
    await waitFor(() =>
      expect(screen.getByText(/three client tools remain/i)).toBeTruthy(),
    );
    expect(playgroundKeyStore.state.elevenLabsAgentId).toBe(
      'replacement-agent',
    );
    expect(playgroundKeyStore.state.elevenLabsVoiceId).toBe(
      'replacement-voice',
    );
  });

  it('releases synthesis admission when audio resume stalls', async () => {
    const transport = vi.fn<SpeechTransport>(async (_request, emit) => {
      emit({ type: 'completed' });
    });
    const resume = vi.fn(() => new Promise<void>(() => {}));
    const context = { ...createAudioContext(), resume };
    await chooseAndSaveKey(transport, () => context);
    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText(/complete text/i), {
      target: { value: 'complete text' },
    });
    fireEvent.click(screen.getByRole('button', { name: /speak/i }));
    expect(resume).toHaveBeenCalledOnce();
    expect(transport).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(speechAdmissionStore.state.owner).toBeNull();
    expect(screen.getByRole('button', { name: /speak/i })).toHaveProperty(
      'disabled',
      false,
    );
    expect(
      screen.getByText(/speech generation or playback failed/i),
    ).toBeTruthy();
  });

  it('disconnects the conversation before admitting synthesis and never reconnects it', async () => {
    const events: string[] = [];
    const transport: SpeechTransport = async (_request, emit) => {
      events.push('transport');
      emit({ type: 'completed' });
    };
    await chooseAndSaveKey(transport);
    disconnect.mockImplementationOnce(async () => {
      events.push('disconnect');
    });
    fireEvent.change(screen.getByLabelText(/complete text/i), {
      target: { value: 'complete text' },
    });
    fireEvent.click(screen.getByRole('button', { name: /speak/i }));

    await waitFor(() => expect(events).toEqual(['disconnect', 'transport']));
    await waitFor(() =>
      expect(screen.getByText(/generation complete/i)).toBeTruthy(),
    );
    expect(events).not.toContain('connect');
  });

  it('Stop while conversation shutdown is pending fences vendor admission', async () => {
    const pendingDisconnect = deferred();
    const transport = vi.fn<SpeechTransport>(async (_request, emit) => {
      emit({ type: 'completed' });
    });
    await chooseAndSaveKey(transport);
    disconnect.mockImplementationOnce(() => pendingDisconnect.promise);
    fireEvent.change(screen.getByLabelText(/complete text/i), {
      target: { value: 'complete text' },
    });
    fireEvent.click(screen.getByRole('button', { name: /speak/i }));
    expect(disconnect).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: /stop/i }));
    pendingDisconnect.resolve();
    await waitFor(() => expect(transport).not.toHaveBeenCalled());
  });

  it('Stop during setup aborts and fences late transport frames', async () => {
    let lateEmit!: (frame: SpeechFrame) => void;
    let release!: () => void;
    const transport: SpeechTransport = (_request, emit) => {
      lateEmit = emit;
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    await chooseAndSaveKey(transport);
    fireEvent.change(screen.getByLabelText(/complete text/i), {
      target: { value: 'complete text' },
    });
    fireEvent.click(screen.getByRole('button', { name: /speak/i }));
    await waitFor(() => expect(lateEmit).toBeTypeOf('function'));
    fireEvent.click(screen.getByRole('button', { name: /stop/i }));
    expect(() =>
      lateEmit({ type: 'audio', audio: new Uint8Array([0, 0]) }),
    ).toThrow();
    release();
  });

  it('Stop during playback immediately stops scheduled audio', async () => {
    const transport: SpeechTransport = async (_request, emit) => {
      emit({ type: 'audio', audio: new Uint8Array([0, 64]) });
      emit({ type: 'completed' });
    };
    await chooseAndSaveKey(transport);
    fireEvent.change(screen.getByLabelText(/complete text/i), {
      target: { value: 'complete text' },
    });
    fireEvent.click(screen.getByRole('button', { name: /speak/i }));
    await waitFor(() => expect(audioSources).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: /stop/i }));
    expect(audioSources[0]?.stopped).toBe(true);
  });

  it('stale shutdown completion cannot release a newer reservation owner', async () => {
    const pendingDisconnect = deferred();
    const transport = vi.fn<SpeechTransport>(async (_request, emit) => {
      emit({ type: 'completed' });
    });
    await chooseAndSaveKey(transport);
    disconnect.mockImplementationOnce(() => pendingDisconnect.promise);
    fireEvent.change(screen.getByLabelText(/complete text/i), {
      target: { value: 'complete text' },
    });
    fireEvent.click(screen.getByRole('button', { name: /speak/i }));
    expect(disconnect).toHaveBeenCalledOnce();
    expect(transport).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /stop/i }));
    const newerOwner = reserveSpeechAdmission();
    expect(newerOwner).not.toBeNull();
    pendingDisconnect.resolve();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await waitFor(() => expect(transport).not.toHaveBeenCalled());
    expect(speechAdmissionStore.state.owner).toBe(newerOwner);
  });

  it('releases the conversation reservation after synthesis errors following partial audio', async () => {
    const transport: SpeechTransport = async (_request, emit) => {
      emit({ type: 'audio', audio: new Uint8Array([0, 64]) });
      throw new Error('partial test failure');
    };
    await chooseAndSaveKey(transport);
    fireEvent.change(screen.getByLabelText(/complete text/i), {
      target: { value: 'complete text' },
    });
    fireEvent.click(screen.getByRole('button', { name: /speak/i }));

    await waitFor(() => expect(speechAdmissionStore.state.owner).toBeNull());
    expect(screen.getByText(/generation or playback failed/i)).toBeTruthy();
  });

  it('does not mark a playback fallback as partial when no audio bytes arrived', async () => {
    await chooseAndSaveKey(async () => {
      throw new Error('private failure text');
    });
    fireEvent.change(screen.getByLabelText(/complete text/i), {
      target: { value: 'complete text' },
    });
    fireEvent.click(screen.getByRole('button', { name: /speak/i }));
    await waitFor(() =>
      expect(screen.getByText(/generation or playback failed/i)).toBeTruthy(),
    );
    const statuses = screen
      .getAllByRole('status')
      .map((item) => item.textContent)
      .join(' ');
    expect(statuses).not.toContain('Audio data arrived');
    expect(statuses).not.toContain('private failure text');
  });

  it.each([
    {
      label: 'playback error',
      audio: true,
      payload: 'AQ==',
      raw: JSON.stringify({ is_final: true }),
      partial: true,
    },
    { label: 'close', audio: true, raw: null, partial: true },
    { label: 'close', audio: false, raw: null, partial: false },
    { label: 'malformed data', audio: true, raw: '{bad', partial: true },
    { label: 'malformed data', audio: false, raw: '{bad', partial: false },
    {
      label: 'vendor error',
      audio: true,
      raw: JSON.stringify({
        error: 'ELEVENLABS-SECRET-SENTINEL-123',
        message: 'ELEVENLABS-SECRET-SENTINEL-123',
        code: 'unknown-code',
      }),
      partial: true,
    },
  ])(
    'renders sanitized $label failure with audio received=$partial',
    async ({ label, audio, raw, partial, payload }) => {
      CandidateSocket.current = null;
      const transport = createElevenLabsTTDTransport({
        getSetup: () => ({
          openAIApiKey: 'openai-planning-key',
          apiKey: 'visitor-key',
          agentId: 'visitor-agent',
          voiceId: 'visitor-voice',
        }),
        socketFactory: () => new CandidateSocket() as unknown as WebSocket,
      });
      await chooseAndSaveKey(transport);
      fireEvent.change(screen.getByLabelText(/complete text/i), {
        target: { value: 'complete text' },
      });
      fireEvent.click(screen.getByRole('button', { name: /speak/i }));
      await waitFor(() => expect(CandidateSocket.current).not.toBeNull());
      const socket = CandidateSocket.current!;
      socket.open();
      if (audio) socket.frame(JSON.stringify({ audio: payload ?? 'AQI=' }));
      if (raw !== null) socket.frame(raw);
      else socket.end();
      await waitFor(() =>
        expect(
          screen
            .getAllByRole('status')
            .some((item) => /retry/i.test(item.textContent ?? '')),
        ).toBe(true),
      );
      const status = screen
        .getAllByRole('status')
        .map((item) => item.textContent)
        .join(' ');
      expect(status).not.toContain('ELEVENLABS-SECRET-SENTINEL-123');
      expect(status).not.toContain('unknown-code');
      expect(
        status.includes('Audio data arrived, but playback is not confirmed.'),
      ).toBe(partial);
      expect(status).toMatch(/retry the complete request/i);
      if (label === 'close') expect(status).toMatch(/connection interrupted/i);
      if (label === 'malformed data')
        expect(status).toMatch(/response stream was invalid/i);
      if (label === 'vendor error')
        expect(status).toMatch(/generation failed/i);
      if (label === 'playback error')
        expect(status).toMatch(/generation or playback failed/i);
    },
  );

  it('unmount while shutdown is pending fences vendor admission', async () => {
    const pendingDisconnect = deferred();
    const transport = vi.fn<SpeechTransport>(async (_request, emit) => {
      emit({ type: 'completed' });
    });
    await chooseAndSaveKey(transport);
    disconnect.mockImplementationOnce(() => pendingDisconnect.promise);
    fireEvent.change(screen.getByLabelText(/complete text/i), {
      target: { value: 'complete text' },
    });
    fireEvent.click(screen.getByRole('button', { name: /speak/i }));
    expect(disconnect).toHaveBeenCalledOnce();
    expect(transport).not.toHaveBeenCalled();
    cleanup();
    pendingDisconnect.resolve();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await waitFor(() => expect(transport).not.toHaveBeenCalled());
  });

  it('key replacement silences active playback before changing custody', async () => {
    const transport: SpeechTransport = async (_request, emit) => {
      emit({ type: 'audio', audio: new Uint8Array([0, 64]) });
      emit({ type: 'completed' });
    };
    await chooseAndSaveKey(transport);
    fireEvent.change(screen.getByLabelText(/complete text/i), {
      target: { value: 'complete text' },
    });
    fireEvent.click(screen.getByRole('button', { name: /speak/i }));
    await waitFor(() => expect(audioSources).toHaveLength(1));
    fireEvent.click(
      screen.getByRole('button', { name: /manage elevenlabs key/i }),
    );
    fireEvent.change(screen.getByLabelText(/elevenlabs api key/i), {
      target: { value: 'replacement-key' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    expect(audioSources[0]?.stopped).toBe(true);
  });

  it('voice configuration replacement silences active playback before changing the voice', async () => {
    const transport: SpeechTransport = async (_request, emit) => {
      emit({ type: 'audio', audio: new Uint8Array([0, 64]) });
      emit({ type: 'completed' });
    };
    await chooseAndSaveKey(transport);
    fireEvent.change(screen.getByLabelText(/complete text/i), {
      target: { value: 'complete text' },
    });
    fireEvent.click(screen.getByRole('button', { name: /speak/i }));
    await waitFor(() => expect(audioSources).toHaveLength(1));
    fireEvent.click(
      screen.getByRole('button', { name: /manage elevenlabs key/i }),
    );
    fireEvent.change(screen.getByLabelText(/elevenlabs voice id/i), {
      target: { value: 'replacement-voice' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    expect(audioSources[0]?.stopped).toBe(true);
  });

  it('key clear silences active playback before clearing custody', async () => {
    const transport: SpeechTransport = async (_request, emit) => {
      emit({ type: 'audio', audio: new Uint8Array([0, 64]) });
      emit({ type: 'completed' });
    };
    await chooseAndSaveKey(transport);
    fireEvent.change(screen.getByLabelText(/complete text/i), {
      target: { value: 'complete text' },
    });
    fireEvent.click(screen.getByRole('button', { name: /speak/i }));
    await waitFor(() => expect(audioSources).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: /set up elevenlabs/i }));
    fireEvent.click(screen.getByRole('button', { name: /remove key/i }));

    expect(audioSources[0]?.stopped).toBe(true);
  });

  it('key replacement while shutdown is pending fences the old request', async () => {
    const pendingDisconnect = deferred();
    const transport = vi.fn<SpeechTransport>(async (_request, emit) => {
      emit({ type: 'completed' });
    });
    await chooseAndSaveKey(transport);
    disconnect.mockImplementationOnce(() => pendingDisconnect.promise);
    fireEvent.change(screen.getByLabelText(/complete text/i), {
      target: { value: 'complete text' },
    });
    fireEvent.click(screen.getByRole('button', { name: /speak/i }));
    expect(disconnect).toHaveBeenCalledOnce();
    expect(transport).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: /manage elevenlabs key/i }),
    );
    fireEvent.change(screen.getByLabelText(/elevenlabs api key/i), {
      target: { value: 'replacement-key' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    pendingDisconnect.resolve();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await waitFor(() => expect(transport).not.toHaveBeenCalled());
  });

  it('key clear while shutdown is pending fences the old request', async () => {
    const pendingDisconnect = deferred();
    const transport = vi.fn<SpeechTransport>(async (_request, emit) => {
      emit({ type: 'completed' });
    });
    await chooseAndSaveKey(transport);
    disconnect.mockImplementationOnce(() => pendingDisconnect.promise);
    fireEvent.change(screen.getByLabelText(/complete text/i), {
      target: { value: 'complete text' },
    });
    fireEvent.click(screen.getByRole('button', { name: /speak/i }));
    expect(disconnect).toHaveBeenCalledOnce();
    expect(transport).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /set up elevenlabs/i }));
    fireEvent.click(screen.getByRole('button', { name: /remove key/i }));
    pendingDisconnect.resolve();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await waitFor(() => expect(transport).not.toHaveBeenCalled());
    expect(screen.queryByLabelText(/complete text/i)).toBeNull();
  });

  it('clearing the ElevenLabs key closes the selected synthesis panel', async () => {
    await chooseAndSaveKey();
    fireEvent.click(screen.getByRole('button', { name: /set up elevenlabs/i }));
    fireEvent.click(screen.getByRole('button', { name: /remove key/i }));

    expect(screen.queryByLabelText(/complete text/i)).toBeNull();
  });
});
