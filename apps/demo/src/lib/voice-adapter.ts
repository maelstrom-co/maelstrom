import type { SessionId } from '@maelstrom-co/protocol';
import type { RealtimeProviderAdapter } from '@maelstrom-co/realtime';
import {
  ElevenLabsAdapter,
  type ElevenLabsAdapterOptions,
} from '@maelstrom-co/realtime-elevenlabs';
import { LiveKitAdapter } from '@maelstrom-co/realtime-livekit';
import { OpenAIAdapter } from '@maelstrom-co/realtime-openai';
import { OpenAILiveAdapter } from '@maelstrom-co/realtime-openai-live';

import { isDebugRequested } from './debug-mode';
import {
  createHostedDemoGreetingSynthesizer,
  createLocalDemoGreetingSynthesizer,
  DEMO_OPENAI_VOICE,
} from './demo-greeting-tts';
import { isElevenLabsOriginAvailable } from './elevenlabs-origin-availability';
import { getElevenLabsSignedUrl } from './elevenlabs-signed-url';
import { isHosted, usesBrowserKey } from './hosted-mode';
import { HOSTED_VAD_MODEL } from './hosted-vad';
import { createDemoLiveExchange } from './live-exchange';
import { LIVE_BACKEND_MODEL, LIVE_MODEL } from './live-model';
import { createBrowserMintToken, mintOpenAIToken } from './mint-token';
import {
  getElevenLabsConversationSetupGeneration,
  isCurrentElevenLabsConversationSetup,
  playgroundKeyStore,
} from './playground-key-store';
import { DEFAULT_REALTIME_MODEL } from './realtime-model';
import { type DemoVoiceProvider, voiceProviderStore } from './voice-provider';
import { getLivekitToken } from './voice/get-livekit-token';

type ElevenLabsAdapterOverrides = Partial<
  Omit<ElevenLabsAdapterOptions, 'getSignedUrl' | 'voiceId'>
> & { readonly request?: typeof fetch };

// Factories only. No network at module load.
const localSynthesizeGreeting = createLocalDemoGreetingSynthesizer();
const hostedSynthesizeGreeting = createHostedDemoGreetingSynthesizer(
  () => playgroundKeyStore.state.apiKey,
);

const hostedMintToken = createBrowserMintToken(
  () => playgroundKeyStore.state.apiKey,
  DEFAULT_REALTIME_MODEL,
  DEMO_OPENAI_VOICE,
);

let preparedBrowserOpenAIAdapter: OpenAIAdapter | undefined;
let preparedProvider: DemoVoiceProvider | undefined;

/**
 * Creates and unlocks a browser-key OpenAI Realtime adapter inside the current
 * user gesture so the next `createAdapter` call for realtime can take it over.
 * Returns false and does nothing when the server owns the key or the selected
 * provider is not realtime.
 */
export function prepareBrowserOpenAIVoice(
  provider: DemoVoiceProvider = voiceProviderStore.state.provider,
): boolean {
  if (!usesBrowserKey() || provider !== 'realtime') return false;
  if (preparedProvider !== provider) preparedBrowserOpenAIAdapter = undefined;
  preparedProvider = provider;
  preparedBrowserOpenAIAdapter ??= createOpenAIAdapter(hostedMintToken);
  void Promise.resolve(preparedBrowserOpenAIAdapter.activateAudio()).catch(
    () => {},
  );
  return true;
}

/** Hands a browser-key realtime session the adapter prepared by `prepareBrowserOpenAIVoice` exactly once, otherwise constructs a new adapter. */
export function createAdapter(
  provider: DemoVoiceProvider,
  sessionId: SessionId,
  elevenLabsOverrides: ElevenLabsAdapterOverrides = {},
): RealtimeProviderAdapter {
  const browserKeyMode = usesBrowserKey();
  if (provider === 'elevenlabs') {
    if (!isElevenLabsOriginAvailable()) {
      throw new Error(
        'ElevenLabs requires HTTPS, or local development over loopback HTTP',
      );
    }
    const setup = playgroundKeyStore.state;
    const initialVoiceId = setup.elevenLabsVoiceId ?? 'setup-required';
    const { request, ...transportOverrides } = elevenLabsOverrides;
    let connectionSetup = setup;
    return new ElevenLabsAdapter({
      ...transportOverrides,
      get voiceId() {
        return connectionSetup.elevenLabsVoiceId ?? initialVoiceId;
      },
      getSignedUrl: async (signal) => {
        const setupGeneration = getElevenLabsConversationSetupGeneration();
        const currentSetup = playgroundKeyStore.state;
        if (
          signal.aborted ||
          !isElevenLabsOriginAvailable() ||
          !currentSetup.apiKey ||
          !currentSetup.elevenLabsApiKey ||
          !currentSetup.elevenLabsAgentId ||
          !currentSetup.elevenLabsVoiceId
        ) {
          throw new Error('ElevenLabs connection setup failed');
        }
        connectionSetup = currentSetup;
        const signedUrl = await getElevenLabsSignedUrl(
          currentSetup.elevenLabsApiKey,
          currentSetup.elevenLabsAgentId,
          signal,
          request,
        );
        if (
          signal.aborted ||
          !isCurrentElevenLabsConversationSetup(setupGeneration)
        ) {
          throw new Error('ElevenLabs connection setup failed');
        }
        return signedUrl;
      },
    });
  }
  if (provider === 'livekit') {
    return new LiveKitAdapter({
      mintToken: (roomName) => getLivekitToken({ data: { roomName } }),
      roomName: `maelstrom-${sessionId}`,
      vad: {
        assetBaseUrl: '/vad-web/',
        // Revisit this aggressive demo tuning with real app speech data before production reuse.
        providerOptions: {
          positiveSpeechThreshold: 0.8,
          negativeSpeechThreshold: 0.65,
          redemptionMs: 200,
          preSpeechPadMs: 100,
          minSpeechMs: 100,
        },
      },
      debug: isDebugRequested(),
    });
  }
  if (
    browserKeyMode &&
    preparedBrowserOpenAIAdapter &&
    preparedProvider === provider
  ) {
    const adapter = preparedBrowserOpenAIAdapter;
    preparedBrowserOpenAIAdapter = undefined;
    return adapter;
  }
  if (provider === 'live') return createLiveAdapter();
  return createOpenAIAdapter(
    browserKeyMode ? hostedMintToken : () => mintOpenAIToken(sessionId),
  );
}

function createLiveAdapter(): OpenAILiveAdapter {
  return new OpenAILiveAdapter({
    model: LIVE_MODEL,
    playbackBargeIn: { providerOptions: { model: HOSTED_VAD_MODEL } },
    responses: { model: LIVE_BACKEND_MODEL },
    exchange: createDemoLiveExchange(
      usesBrowserKey() ? () => playgroundKeyStore.state.apiKey : undefined,
    ),
  });
}

function createOpenAIAdapter(
  mintToken: ConstructorParameters<typeof OpenAIAdapter>[0]['mintToken'],
): OpenAIAdapter {
  const hosted = isHosted();
  const browserKeyMode = usesBrowserKey();
  return new OpenAIAdapter({
    mintToken,
    playbackBargeIn: { providerOptions: { model: HOSTED_VAD_MODEL } },
    ...(hosted
      ? {
          serverVad: {
            threshold: 0.8,
            bargeInMode: 'immediate',
          },
        }
      : {}),
    voice: DEMO_OPENAI_VOICE,
    transcription: { model: 'gpt-4o-transcribe' },
    synthesizeGreeting: browserKeyMode
      ? hostedSynthesizeGreeting
      : localSynthesizeGreeting,
    greetingInterruption: hosted
      ? { providerOptions: { model: HOSTED_VAD_MODEL } }
      : true,
    debug: isDebugRequested(),
  });
}
