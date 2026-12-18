// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { voiceProviderStore } from '../lib/voice-provider';
import { ShopKeylessPreview } from './shop-keyless-preview';

afterEach(() => {
  cleanup();
  voiceProviderStore.setState(() => ({ provider: 'live' }));
});

function renderPreview() {
  return render(
    <ShopKeylessPreview
      intent=""
      onIntentChange={vi.fn()}
      onRequireKey={vi.fn()}
      onBlockedSubmit={vi.fn()}
    />,
  );
}

describe('ShopKeylessPreview voice menu', () => {
  it('keeps GPT-Live selected and offers conversation plus standalone speech', () => {
    renderPreview();
    const voice = screen.getByText('Voice');
    expect(voice.parentElement?.textContent).toContain('GPT-Live');
    fireEvent.click(voice);
    expect(screen.getByRole('button', { name: 'GPT-Live' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'OpenAI Realtime' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'ElevenLabs Agents' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /elevenlabs text-to-speech/i }),
    ).toBeTruthy();
  });

  it('stores the chosen provider for the session the key starts', () => {
    renderPreview();
    fireEvent.click(screen.getByText('Voice'));
    fireEvent.click(screen.getByRole('button', { name: 'OpenAI Realtime' }));
    expect(voiceProviderStore.state.provider).toBe('realtime');
  });

  it('shows GPT-Live when the stored choice is LiveKit', () => {
    voiceProviderStore.setState(() => ({ provider: 'livekit' }));
    renderPreview();
    expect(screen.getByText('Voice').parentElement?.textContent).toContain(
      'GPT-Live',
    );
  });
});
