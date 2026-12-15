import { Store } from '@tanstack/store';

import { isElevenLabsLocalTestingAvailable } from './elevenlabs-local-testing';
import { isHosted } from './hosted-mode';

export type DemoVoiceProvider = 'realtime' | 'live' | 'livekit' | 'elevenlabs';

export const DEMO_VOICE_PROVIDERS: readonly DemoVoiceProvider[] = [
  'live',
  'realtime',
  'livekit',
  'elevenlabs',
];

const configuredProvider = import.meta.env.VITE_VOICE_PROVIDER;

export const voiceProviderStore = new Store<{ provider: DemoVoiceProvider }>({
  provider:
    !isHosted() && configuredProvider === 'livekit'
      ? 'livekit'
      : configuredProvider === 'openai' || configuredProvider === 'realtime'
        ? 'realtime'
        : 'live',
});

export function availableVoiceProviders(): readonly DemoVoiceProvider[] {
  return DEMO_VOICE_PROVIDERS.filter(
    (provider) =>
      (provider !== 'livekit' || !isHosted()) &&
      (provider !== 'elevenlabs' || isElevenLabsLocalTestingAvailable()),
  );
}

export function selectVoiceProvider(provider: DemoVoiceProvider) {
  if (isHosted() && provider === 'livekit') return;
  if (provider === 'elevenlabs' && !isElevenLabsLocalTestingAvailable()) return;
  voiceProviderStore.setState(() => ({ provider }));
}
