import { useStore } from '@tanstack/react-store';
import { type ReactNode, useEffect, useState } from 'react';

import { playgroundKeyStore } from '../lib/playground-key-store';
import {
  type DemoVoiceProvider,
  selectVoiceProvider,
  voiceProviderStore,
} from '../lib/voice-provider';

const PROVIDER_LABELS: Record<DemoVoiceProvider, string> = {
  live: 'GPT-Live',
  realtime: 'OpenAI Realtime',
  livekit: 'LiveKit',
  elevenlabs: 'ElevenLabs Agents (local testing)',
};

interface VoiceProviderSwitch<Provider extends DemoVoiceProvider> {
  readonly provider: Provider;
  readonly switching: boolean;
  readonly switchProvider: (provider: Provider) => Promise<void>;
}

export function KeylessVoiceProviderSelect({
  options,
  children,
  compactMenu = false,
  onSetupRequired,
}: {
  readonly options: readonly DemoVoiceProvider[];
  readonly children?: ReactNode;
  readonly compactMenu?: boolean;
  readonly onSetupRequired?: () => void;
}) {
  const provider = useStore(voiceProviderStore, (state) => state.provider);
  const onChange = (next: DemoVoiceProvider) => {
    if (next === 'elevenlabs') {
      const setup = playgroundKeyStore.state;
      if (
        !setup.apiKey ||
        !setup.elevenLabsApiKey ||
        !setup.elevenLabsAgentId ||
        !setup.elevenLabsVoiceId
      ) {
        onSetupRequired?.();
        return;
      }
    }
    selectVoiceProvider(next);
  };
  if (compactMenu) {
    return (
      <VoiceMenu provider={provider} options={options} onChange={onChange}>
        {children}
      </VoiceMenu>
    );
  }
  return (
    <ProviderSelect options={options} value={provider} onChange={onChange} />
  );
}

export function VoiceProviderSelect<Provider extends DemoVoiceProvider>({
  useVoice,
  options,
  children,
  compactMenu = false,
  onSetupRequired,
  onSwitchSuccess,
}: {
  readonly useVoice: () => VoiceProviderSwitch<Provider>;
  readonly options: readonly Provider[];
  readonly children?: ReactNode;
  readonly compactMenu?: boolean;
  readonly onSetupRequired?: () => void;
  readonly onSwitchSuccess?: (provider: Provider) => void;
}) {
  const { provider, switching, switchProvider } = useVoice();
  const [switchFailed, setSwitchFailed] = useState(false);
  const onChange = (next: Provider) => {
    setSwitchFailed(false);
    if (next === 'elevenlabs') {
      const setup = playgroundKeyStore.state;
      if (
        !setup.apiKey ||
        !setup.elevenLabsApiKey ||
        !setup.elevenLabsAgentId ||
        !setup.elevenLabsVoiceId
      ) {
        onSetupRequired?.();
        return;
      }
    }
    void switchProvider(next).then(
      () => onSwitchSuccess?.(next),
      () => setSwitchFailed(true),
    );
  };
  // The keyless page and key-save remounts start from the stored choice.
  useEffect(() => selectVoiceProvider(provider), [provider]);
  if (!compactMenu) {
    return (
      <>
        <ProviderSelect
          options={options}
          value={provider}
          disabled={switching}
          onChange={onChange}
        />
        {switchFailed && (
          <span role="alert" className="text-xs text-pink">
            Could not switch voice provider. Try again.
          </span>
        )}
      </>
    );
  }
  return (
    <VoiceMenu
      provider={provider}
      options={options}
      disabled={switching}
      onChange={onChange}
      switchFailed={switchFailed}
    >
      {children}
    </VoiceMenu>
  );
}

function VoiceMenu<Provider extends DemoVoiceProvider>({
  provider,
  options,
  disabled = false,
  children,
  onChange,
  switchFailed = false,
}: {
  readonly provider: Provider;
  readonly options: readonly Provider[];
  readonly disabled?: boolean;
  readonly children?: ReactNode;
  readonly onChange: (provider: Provider) => void;
  readonly switchFailed?: boolean;
}) {
  const selected = options.find((option) => option === provider) ?? options[0];
  return (
    <>
      <details
        className="relative"
        onClick={(event) => {
          if ((event.target as HTMLElement).closest('button')) {
            event.currentTarget.open = false;
          }
        }}
        onKeyDown={(event) => {
          if (
            (event.key === 'Enter' || event.key === ' ') &&
            (event.target as HTMLElement).closest('button')
          ) {
            event.currentTarget.open = false;
          }
        }}
      >
        <summary className="status-pill flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-full px-3 text-xs text-ink">
          <span className="text-ink-2">Voice</span>
          <span>{PROVIDER_LABELS[selected]}</span>
        </summary>
        <div className="surface absolute left-0 right-auto top-full z-40 my-2 w-[min(90vw,22rem)] space-y-3 rounded-xl p-3 sm:left-auto sm:right-0">
          <fieldset disabled={disabled} className="space-y-1">
            <legend className="px-2 text-xs text-ink-3">Conversation</legend>
            {options.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={selected === option}
                className="flex min-h-10 w-full items-center justify-between rounded-lg px-2 text-left text-sm text-ink hover:bg-bg-2"
                onClick={() => onChange(option)}
              >
                {PROVIDER_LABELS[option]}
                {selected === option && <span aria-hidden="true">✓</span>}
              </button>
            ))}
          </fieldset>
          {children}
        </div>
      </details>
      {switchFailed && (
        <span role="alert" className="text-xs text-pink">
          Could not switch voice provider. Try again.
        </span>
      )}
    </>
  );
}

// A stored choice outside the offered list shows as the first option, which
// is the provider a session started from that choice falls back to.
function ProviderSelect<Provider extends DemoVoiceProvider>({
  options,
  value,
  disabled,
  onChange,
}: {
  readonly options: readonly Provider[];
  readonly value: DemoVoiceProvider;
  readonly disabled?: boolean;
  readonly onChange: (value: Provider) => void;
}) {
  const selected = options.find((option) => option === value) ?? options[0];
  return (
    <label className="flex items-center gap-2 text-xs text-ink-2">
      <span className="voice-provider-label">Voice</span>
      <select
        aria-label="Voice provider"
        className="status-pill min-h-11 rounded-full bg-bg-1 px-3 text-ink"
        value={selected}
        disabled={disabled}
        onChange={(event) => {
          const next = options.find((option) => option === event.target.value);
          if (next !== undefined) onChange(next);
        }}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {PROVIDER_LABELS[option]}
          </option>
        ))}
      </select>
    </label>
  );
}
