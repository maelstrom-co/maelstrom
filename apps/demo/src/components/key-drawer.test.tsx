// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearElevenLabsApiKey,
  clearPlaygroundKey,
  playgroundKeyStore,
  setElevenLabsConversationSetup,
  setPlaygroundKey,
  setSpeechElevenLabsSetup,
} from '../lib/playground-key-store';
import { KeyDrawer } from './key-drawer';

beforeEach(() => {
  localStorage.clear();
  clearPlaygroundKey();
  clearElevenLabsApiKey();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  clearPlaygroundKey();
  clearElevenLabsApiKey();
});

describe('KeyDrawer', () => {
  it('uses unique accessible identifiers when provider drawers are open concurrently', () => {
    render(
      <>
        <KeyDrawer
          provider="elevenlabs"
          isOpen
          onClose={() => {}}
          onSave={() => {}}
        />
        <KeyDrawer
          provider="openai"
          isOpen
          onClose={() => {}}
          onSave={() => {}}
        />
      </>,
    );
    const dialogs = screen.getAllByRole('dialog');
    expect(dialogs).toHaveLength(2);
    const labelledIds = dialogs.map((dialog) =>
      dialog.getAttribute('aria-labelledby'),
    );
    expect(new Set(labelledIds).size).toBe(2);
    const inputIds = [
      within(dialogs[0]!).getByLabelText('ElevenLabs API key').id,
      within(dialogs[1]!).getByLabelText('API key').id,
    ];
    expect(new Set(inputIds).size).toBe(2);
    expect(within(dialogs[1]!).getByLabelText('API key')).toBeTruthy();
  });

  it('collects the three setup inputs in memory and provisions only on Save', async () => {
    const onSave = vi.fn();
    const onSaveElevenLabsSetup = vi.fn().mockResolvedValue(undefined);
    render(
      <KeyDrawer
        provider="elevenlabs"
        isOpen
        onClose={() => {}}
        onSave={onSave}
        onSaveElevenLabsSetup={onSaveElevenLabsSetup}
      />,
    );

    expect(
      screen.getByRole('heading', { name: /elevenlabs key/i }),
    ).toBeTruthy();
    expect(
      screen.getByText(/openai key is only for maelstrom engine planning/i),
    ).toBeTruthy();
    expect(screen.getByText(/vendor-side resources are durable/i)).toBeTruthy();
    expect(screen.getByText(/sent directly to elevenlabs/i)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/elevenlabs api key/i), {
      target: { value: 'short-key' },
    });
    fireEvent.change(screen.getByLabelText(/openai planning api key/i), {
      target: { value: 'sk-test-openai-planning-key-123456' },
    });
    fireEvent.change(screen.getByLabelText(/elevenlabs voice id/i), {
      target: { value: 'shared-voice' },
    });
    expect(onSaveElevenLabsSetup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await vi.waitFor(() => expect(onSaveElevenLabsSetup).toHaveBeenCalled());

    expect(onSave).not.toHaveBeenCalled();
    expect(onSaveElevenLabsSetup).toHaveBeenCalledWith({
      purpose: 'conversation',
      openAIApiKey: 'sk-test-openai-planning-key-123456',
      apiKey: 'short-key',
      voiceId: 'shared-voice',
      signal: expect.any(AbortSignal),
    });
    expect(playgroundKeyStore.state.apiKey).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('collects only the ElevenLabs key and voice ID for standalone speech', async () => {
    const onSaveElevenLabsSetup = vi.fn().mockResolvedValue(undefined);
    render(
      <KeyDrawer
        provider="elevenlabs"
        elevenLabsPurpose="speech"
        isOpen
        onClose={() => {}}
        onSave={() => {}}
        onSaveElevenLabsSetup={onSaveElevenLabsSetup}
      />,
    );
    expect(screen.queryByLabelText(/openai planning api key/i)).toBeNull();
    fireEvent.change(screen.getByLabelText(/elevenlabs api key/i), {
      target: { value: 'speech-key' },
    });
    fireEvent.change(screen.getByLabelText(/elevenlabs voice id/i), {
      target: { value: 'speech-voice' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await vi.waitFor(() => expect(onSaveElevenLabsSetup).toHaveBeenCalled());
    expect(onSaveElevenLabsSetup).toHaveBeenCalledWith({
      purpose: 'speech',
      apiKey: 'speech-key',
      voiceId: 'speech-voice',
      signal: expect.any(AbortSignal),
    });
  });

  it('accepts a visitor-provided voice ID without requiring a manual agent ID', () => {
    const onSaveElevenLabsSetup = vi.fn();
    render(
      <KeyDrawer
        provider="elevenlabs"
        isOpen
        onClose={() => {}}
        onSave={() => {}}
        onSaveElevenLabsSetup={onSaveElevenLabsSetup}
      />,
    );
    fireEvent.change(screen.getByLabelText(/elevenlabs api key/i), {
      target: { value: 'visitor-key' },
    });
    fireEvent.change(screen.getByLabelText(/openai planning api key/i), {
      target: { value: 'sk-test-openai-planning-key-123456' },
    });
    const voiceField = screen.getByLabelText(/elevenlabs voice id/i);
    fireEvent.change(voiceField, { target: { value: 'voice-id' } });
    expect(
      (screen.getByRole('button', { name: /save/i }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(onSaveElevenLabsSetup).not.toHaveBeenCalled();
  });

  it('aborts an in-flight provisioning request when setup is cancelled', async () => {
    let resolveSetup!: () => void;
    const onSaveElevenLabsSetup = vi.fn(
      (_setup: {
        readonly openAIApiKey?: string;
        readonly apiKey: string;
        readonly voiceId: string;
        readonly signal: AbortSignal;
      }) =>
        new Promise<void>((resolve) => {
          resolveSetup = resolve;
        }),
    );
    render(
      <KeyDrawer
        provider="elevenlabs"
        isOpen
        onClose={() => {}}
        onSave={() => {}}
        onSaveElevenLabsSetup={onSaveElevenLabsSetup}
      />,
    );
    fireEvent.change(screen.getByLabelText(/elevenlabs api key/i), {
      target: { value: 'visitor-key' },
    });
    fireEvent.change(screen.getByLabelText(/openai planning api key/i), {
      target: { value: 'sk-test-openai-planning-key-123456' },
    });
    fireEvent.change(screen.getByLabelText(/elevenlabs voice id/i), {
      target: { value: 'voice-id' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await vi.waitFor(() => expect(onSaveElevenLabsSetup).toHaveBeenCalled());
    const signal = onSaveElevenLabsSetup.mock.calls[0]?.[0].signal;
    fireEvent.click(screen.getByRole('button', { name: /cancel setup/i }));
    expect(signal?.aborted).toBe(true);
    resolveSetup();
  });

  it('cancelling an incomplete setup does not store any entered value', () => {
    render(
      <KeyDrawer
        provider="elevenlabs"
        isOpen
        onClose={() => {}}
        onSave={() => {}}
        onSaveElevenLabsSetup={async () => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText(/elevenlabs api key/i), {
      target: { value: 'visitor-secret' },
    });
    fireEvent.change(screen.getByLabelText(/openai planning api key/i), {
      target: { value: 'sk-test-openai-planning-key-123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));

    expect(playgroundKeyStore.state.apiKey).toBeNull();
    expect(playgroundKeyStore.state.elevenLabsApiKey).toBeNull();
    expect(playgroundKeyStore.state.elevenLabsAgentId).toBeNull();
    expect(playgroundKeyStore.state.elevenLabsVoiceId).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('renders nothing when closed', () => {
    const { container } = render(
      <KeyDrawer isOpen={false} onClose={() => {}} onSave={() => {}} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('explains that the browser keeps the key only for the page session', () => {
    render(<KeyDrawer isOpen onClose={() => {}} onSave={() => {}} />);

    const drawer = screen.getByRole('dialog');
    expect(drawer.textContent).toContain('stays in browser memory');
    expect(drawer.textContent).toContain('disappears when you reload');
    expect(screen.queryByRole('checkbox', { name: /remember/i })).toBeNull();
  });

  it('does not claim the key never reaches our servers because the text path sends it to the Durable Object', () => {
    render(<KeyDrawer isOpen onClose={() => {}} onSave={() => {}} />);
    const drawerText = screen.getByRole('dialog').textContent ?? '';
    expect(drawerText).not.toContain('never reaches our servers');
  });

  it('exposes dialog semantics with an accessible heading', () => {
    render(<KeyDrawer isOpen onClose={() => {}} onSave={() => {}} />);
    const dialog = screen.getByRole('dialog', {
      name: /add your openai key/i,
    });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
  });

  it('portals the dialog outside filtered ancestors and moves focus to the key field', () => {
    render(
      <div className="surface" style={{ backdropFilter: 'blur(8px)' }}>
        <KeyDrawer isOpen onClose={() => {}} onSave={() => {}} />
      </div>,
    );
    const dialog = screen.getByRole('dialog');

    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.classList.contains('fixed')).toBe(true);
    expect(dialog.classList.contains('inset-0')).toBe(true);
    expect(document.activeElement).toBe(screen.getByLabelText(/api key/i));
  });

  it('closes on Escape so keyboard users are not trapped', () => {
    const onClose = vi.fn();
    render(<KeyDrawer isOpen onClose={onClose} onSave={() => {}} />);

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(onClose).toHaveBeenCalledOnce();
  });

  it('contains keyboard focus within the open dialog', () => {
    render(<KeyDrawer isOpen onClose={() => {}} onSave={() => {}} />);
    const input = screen.getByLabelText(/api key/i) as HTMLElement;
    const cancel = screen.getByRole('button', { name: /cancel/i });

    cancel.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(input);

    input.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(cancel);
  });

  it('restores focus to the control that opened the dialog', () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();
    const { rerender } = render(
      <KeyDrawer isOpen onClose={() => {}} onSave={() => {}} />,
    );

    rerender(<KeyDrawer isOpen={false} onClose={() => {}} onSave={() => {}} />);

    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it('passes only the trimmed key to onSave and does not persist it', () => {
    const onSave = vi.fn();
    render(<KeyDrawer isOpen onClose={() => {}} onSave={onSave} />);

    fireEvent.change(screen.getByLabelText(/api key/i), {
      target: { value: '  sk-test-key-1234567890  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    expect(onSave).toHaveBeenCalledWith('sk-test-key-1234567890');
    expect(localStorage.length).toBe(0);
  });

  it('surfaces an error message when provided', () => {
    render(
      <KeyDrawer
        isOpen
        onClose={() => {}}
        onSave={() => {}}
        errorMessage="Invalid API key."
      />,
    );
    expect(screen.getByText('Invalid API key.')).toBeTruthy();
  });

  it('links to local setup without discarding the current session', () => {
    render(<KeyDrawer isOpen onClose={() => {}} onSave={() => {}} />);
    const link = screen.getByRole('link', { name: /run it locally instead/i });

    expect(link.getAttribute('href')).toContain('README');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(link.getAttribute('rel')).toContain('noreferrer');
  });

  it('shows Remove speech setup only for an independent speech override', () => {
    setElevenLabsConversationSetup({
      apiKey: 'conversation-key',
      voiceId: 'conversation-voice',
      agentId: 'conversation-agent',
      receipt: {},
    });
    const props = {
      provider: 'elevenlabs' as const,
      elevenLabsPurpose: 'speech' as const,
      isOpen: true,
      onClose: () => {},
      onSave: () => {},
    };
    const { rerender } = render(<KeyDrawer {...props} />);

    expect(
      screen.queryByRole('button', { name: /remove speech setup/i }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: /remove key/i })).toBeNull();

    setSpeechElevenLabsSetup('speech-key', 'speech-voice');
    rerender(<KeyDrawer {...props} />);

    expect(
      screen.getByRole('button', { name: /remove speech setup/i }),
    ).toBeTruthy();
  });

  it('shows Remove key only when a key exists in memory', () => {
    const { rerender } = render(
      <KeyDrawer isOpen onClose={() => {}} onSave={() => {}} />,
    );
    expect(screen.queryByRole('button', { name: /remove key/i })).toBeNull();

    setPlaygroundKey('sk-session-only');
    rerender(<KeyDrawer isOpen onClose={() => {}} onSave={() => {}} />);

    expect(screen.getByRole('button', { name: /remove key/i })).toBeTruthy();
    const input = screen.getByLabelText(/api key/i) as HTMLInputElement;
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('set for this session');
  });

  it('does not retain the typed key across a save and reopen cycle', () => {
    const onSave = vi.fn();
    const { rerender } = render(
      <KeyDrawer isOpen onClose={() => {}} onSave={onSave} />,
    );

    fireEvent.change(screen.getByLabelText(/api key/i), {
      target: { value: 'sk-typed-key-1234567890' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    rerender(<KeyDrawer isOpen={false} onClose={() => {}} onSave={onSave} />);
    rerender(<KeyDrawer isOpen onClose={() => {}} onSave={onSave} />);

    expect((screen.getByLabelText(/api key/i) as HTMLInputElement).value).toBe(
      '',
    );
  });

  it('does not retain the typed key after Cancel', () => {
    const { rerender } = render(
      <KeyDrawer isOpen onClose={() => {}} onSave={() => {}} />,
    );

    fireEvent.change(screen.getByLabelText(/api key/i), {
      target: { value: 'sk-typed-key-1234567890' },
    });
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));

    rerender(<KeyDrawer isOpen={false} onClose={() => {}} onSave={() => {}} />);
    rerender(<KeyDrawer isOpen onClose={() => {}} onSave={() => {}} />);

    expect((screen.getByLabelText(/api key/i) as HTMLInputElement).value).toBe(
      '',
    );
  });

  it('rejects short values before they can corrupt redacted protocol frames', () => {
    render(<KeyDrawer isOpen onClose={() => {}} onSave={() => {}} />);

    const input = screen.getByLabelText(/api key/i) as HTMLInputElement;
    const saveButton = screen.getByRole('button', {
      name: /save/i,
    }) as HTMLButtonElement;

    expect(saveButton.disabled).toBe(true);
    expect(screen.queryByText(/at least 20 characters/i)).toBeNull();

    fireEvent.change(input, { target: { value: 'sk-short' } });
    expect(saveButton.disabled).toBe(true);
    expect(screen.getByText(/enter the complete api key/i)).toBeTruthy();

    fireEvent.change(input, { target: { value: 'sk-long-enough-key-123456' } });
    expect(saveButton.disabled).toBe(false);
    expect(screen.queryByText(/at least 20 characters/i)).toBeNull();
  });

  it('Remove key clears the in-memory custody state', () => {
    setPlaygroundKey('sk-session-key');
    const onRemove = vi.fn(() => clearPlaygroundKey());
    render(
      <KeyDrawer
        isOpen
        onClose={() => {}}
        onSave={() => {}}
        onRemove={onRemove}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /remove key/i }));

    expect(onRemove).toHaveBeenCalledOnce();
    expect(playgroundKeyStore.state.apiKey).toBeNull();
    expect(localStorage.length).toBe(0);
  });
});
