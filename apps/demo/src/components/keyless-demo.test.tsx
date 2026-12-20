// @vitest-environment happy-dom

import {
  cleanupElevenLabsAgent,
  ElevenLabsSetupError,
} from '@maelstrom-co/realtime-elevenlabs';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearPlaygroundKey,
  setPlaygroundKey,
  setSpeechElevenLabsSetup,
} from '../lib/playground-key-store';
import { selectVoiceProvider, voiceProviderStore } from '../lib/voice-provider';
import { CAPABILITY_NOTE } from './capability-note';
import { KeylessDemo } from './keyless-demo';

const localTesting = vi.hoisted(() => ({ available: true }));

vi.mock('posthog-js', () => ({ PostHog: class {} }));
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
  isElevenLabsOriginAvailable: () => localTesting.available,
}));

afterEach(() => {
  cleanup();
  clearPlaygroundKey();
  vi.mocked(cleanupElevenLabsAgent).mockReset();
  vi.mocked(cleanupElevenLabsAgent).mockResolvedValue(undefined);
});

function renderKeylessDemo() {
  return render(
    <KeylessDemo
      intent=""
      onIntentChange={vi.fn()}
      onRequireKey={vi.fn()}
      onBlockedSubmit={vi.fn()}
    />,
  );
}

describe('KeylessDemo', () => {
  it('presents Dayline as a sample app powered by Maelstrom', () => {
    renderKeylessDemo();

    expect(
      screen.getByRole('heading', { level: 1, name: 'Dayline' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Powered by Maelstrom' }),
    ).toBeTruthy();
    expect(screen.getByText('Sample app')).toBeTruthy();
    expect(
      screen.getByRole('heading', {
        name: 'Plan your day by saying what you need.',
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole('region', { name: 'Example Dayline workspace' }),
    ).toBeTruthy();
  });

  it('hydrates the server-rendered provider menu without adding ElevenLabs before mount', async () => {
    localTesting.available = false;
    const props = {
      intent: '',
      onIntentChange: vi.fn(),
      onRequireKey: vi.fn(),
      onBlockedSubmit: vi.fn(),
    };
    const serverMarkup = renderToString(<KeylessDemo {...props} />);
    expect(serverMarkup).not.toContain('ElevenLabs Agents');

    const host = document.createElement('div');
    host.innerHTML = serverMarkup;
    document.body.appendChild(host);
    localTesting.available = true;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let root!: ReturnType<typeof hydrateRoot>;
    await act(async () => {
      root = hydrateRoot(host, <KeylessDemo {...props} />);
    });

    expect(errors).not.toHaveBeenCalled();
    fireEvent.click(host.querySelector('summary')!);
    expect(
      [...host.querySelectorAll('button')].some((button) =>
        button.textContent?.includes('ElevenLabs Agents'),
      ),
    ).toBe(true);
    root.unmount();
    host.remove();
    errors.mockRestore();
    localTesting.available = true;
  });

  it('explains the host-app relationship before the key step', () => {
    renderKeylessDemo();

    const intro = screen.getByText('Sample app').parentElement;
    const paragraphs = [...(intro?.querySelectorAll('p') ?? [])].map(
      (p) => p.textContent,
    );
    expect(paragraphs).toEqual([
      'Sample app',
      "Dayline is a sample day planner with Maelstrom built in. Say what you need and Maelstrom uses Dayline's own Vessels (views) and Actions to do it.",
      CAPABILITY_NOTE,
      'Add an OpenAI API key to try it. The key is sent to the demo server and held in memory only. It is not saved in browser storage.',
    ]);
    const keyButton = screen.getByRole('button', {
      name: 'Start interactive demo',
    });
    expect(intro?.lastElementChild).toBe(keyButton);
  });

  it('offers the unified Voice menu and reachable ElevenLabs setup and speech without starting voice', () => {
    const onRequireKey = vi.fn();
    const onBlockedSubmit = vi.fn();
    selectVoiceProvider('live');
    render(
      <KeylessDemo
        intent=""
        onIntentChange={vi.fn()}
        onRequireKey={onRequireKey}
        onBlockedSubmit={onBlockedSubmit}
      />,
    );

    expect(
      screen.getByRole('button', { name: 'Start interactive demo' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'API key' })).toBeTruthy();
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
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    setPlaygroundKey('visitor-openai-key-for-keyless-transition');
    expect(voiceProviderStore.state.provider).toBe('live');

    const setupButton = screen.getByRole('button', {
      name: 'Set up ElevenLabs',
    });
    setupButton.focus();
    fireEvent.click(setupButton);
    const dialog = screen.getByRole('dialog', {
      name: /add your elevenlabs key/i,
    });
    expect(dialog.parentElement).toBe(document.body);
    expect(document.activeElement).toBe(
      screen.getByLabelText('ElevenLabs API key'),
    );

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(setupButton);
    fireEvent.click(
      screen.getByRole('button', { name: 'ElevenLabs text-to-speech' }),
    );
    expect(
      screen.getByRole('dialog', { name: /add your elevenlabs key/i }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(voiceProviderStore.state.provider).toBe('live');
    expect(onRequireKey).not.toHaveBeenCalled();
    expect(onBlockedSubmit).not.toHaveBeenCalled();
  });

  it('saves setup from the Voice menu into ElevenLabs conversation without opening speech', async () => {
    selectVoiceProvider('live');
    renderKeylessDemo();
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
    await screen.findByRole('button', {
      name: /elevenlabs agents/i,
    });

    expect(voiceProviderStore.state.provider).toBe('live');
    expect(
      screen
        .getByRole('button', {
          name: /elevenlabs agents/i,
        })
        .getAttribute('aria-pressed'),
    ).toBe('false');
    expect(screen.queryByLabelText('Complete text')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByText('Voice').closest('summary')!);
    fireEvent.click(screen.getByRole('button', { name: /elevenlabs agents/i }));
    await waitFor(() =>
      expect(voiceProviderStore.state.provider).toBe('elevenlabs'),
    );

    const voiceMenu = screen.getByText('Voice').closest('details')!;
    fireEvent.click(screen.getByText('Voice').closest('summary')!);
    fireEvent.click(
      screen.getByRole('button', { name: 'ElevenLabs text-to-speech' }),
    );
    expect(
      screen.getByRole('dialog', { name: /add your elevenlabs key/i }),
    ).toBeTruthy();
    expect(screen.queryByLabelText('Complete text')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(voiceMenu.open).toBe(false);
  });

  it('keeps cleanup outcome visible outside the closed embedded Voice menu and retains receipt after permission denial', async () => {
    selectVoiceProvider('live');
    renderKeylessDemo();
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
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    act(() => setSpeechElevenLabsSetup('speech-key', 'speech-voice'));

    fireEvent.click(screen.getByText('Voice').closest('summary')!);
    fireEvent.click(
      screen.getByRole('button', { name: 'ElevenLabs text-to-speech' }),
    );
    vi.mocked(cleanupElevenLabsAgent).mockRejectedValueOnce(
      new ElevenLabsSetupError('PERMISSION_DENIED', 'Permission denied.'),
    );
    fireEvent.click(
      screen.getByRole('button', { name: /delete provisioned agent/i }),
    );
    await waitFor(() =>
      expect(
        screen
          .getAllByRole('status')
          .some((status) => status.textContent?.includes('Permission denied.')),
      ).toBe(true),
    );
    expect(
      screen.getByRole('button', { name: /delete provisioned agent/i }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: /delete provisioned agent/i }),
    );
    await waitFor(() =>
      expect(cleanupElevenLabsAgent).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(
        screen
          .getAllByRole('status')
          .some((status) =>
            status.textContent?.includes('three client tools remain'),
          ),
      ).toBe(true),
    );
    expect(screen.getByText('Voice').closest('details')?.open).toBe(false);
    expect(
      screen
        .getAllByRole('status')
        .find((status) => status.textContent?.includes('three client tools'))
        ?.parentElement,
    ).toBe(document.body);
  });

  it('asks what the visitor would like to do', () => {
    renderKeylessDemo();

    expect(screen.getByRole('textbox').getAttribute('placeholder')).toBe(
      'What would you like to do?',
    );
  });
});
