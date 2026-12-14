// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearPlaygroundKey,
  setPlaygroundKey,
} from '../lib/playground-key-store';
import { selectVoiceProvider, voiceProviderStore } from '../lib/voice-provider';
import { CAPABILITY_NOTE } from './capability-note';
import { KeylessDemo } from './keyless-demo';

vi.mock('posthog-js', () => ({ PostHog: class {} }));
vi.mock('@maelstrom-co/realtime-elevenlabs', () => ({
  setupElevenLabsAgent: vi.fn(async () => ({
    agentId: 'fixture-agent',
    receipt: {},
  })),
}));
vi.mock('../lib/elevenlabs-local-testing', () => ({
  isElevenLabsLocalTestingAvailable: () => true,
}));

afterEach(() => {
  cleanup();
  clearPlaygroundKey();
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
        name: /elevenlabs agents \(local testing\)/i,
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
        name: /elevenlabs agents \(local testing\)/i,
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
      name: /elevenlabs agents \(local testing\)/i,
    });

    expect(voiceProviderStore.state.provider).toBe('elevenlabs');
    expect(
      screen
        .getByRole('button', {
          name: /elevenlabs agents \(local testing\)/i,
        })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(screen.queryByLabelText('Complete text')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();

    const voiceMenu = screen.getByText('Voice').closest('details')!;
    fireEvent.click(screen.getByText('Voice').closest('summary')!);
    fireEvent.click(
      screen.getByRole('button', { name: 'ElevenLabs text-to-speech' }),
    );
    const speechPanel = screen.getByLabelText('Complete text').closest('div');
    expect(speechPanel?.parentElement).toBe(document.body);
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(voiceMenu.open).toBe(false);
  });

  it('asks what the visitor would like to do', () => {
    renderKeylessDemo();

    expect(screen.getByRole('textbox').getAttribute('placeholder')).toBe(
      'What would you like to do?',
    );
  });
});
