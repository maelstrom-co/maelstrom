import { DiagnosticCapture as CoreCapture } from '@maelstrom-co/devtools/production';

import { LIVE_TRANSCRIPTION_MODEL } from '../talking-points/live-transcription-config';
import { engineMetadata } from './engine-metadata';
import { LIVE_BACKEND_MODEL, LIVE_MODEL } from './live-model';
import { playgroundKeyStore } from './playground-key-store';
import { DEFAULT_REALTIME_MODEL } from './realtime-model';
import { type DemoVoiceProvider, voiceProviderStore } from './voice-provider';
type DiagnosticMode = DemoVoiceProvider | 'realtime-transcription';

export class DiagnosticCapture extends CoreCapture {
  constructor(
    getKey: () => string | null = () => null,
    getProvider: () => DiagnosticMode = () => voiceProviderStore.state.provider,
  ) {
    super(getKey, {
      metadata: (requestedMode) => {
        const mode =
          requestedMode === 'maelstrom' ? getProvider() : requestedMode;
        return {
          mode,
          voiceModel:
            mode === 'live'
              ? LIVE_MODEL
              : mode === 'realtime-transcription'
                ? LIVE_TRANSCRIPTION_MODEL
                : null,
          voiceModelSource:
            mode === 'live' || mode === 'realtime-transcription'
              ? 'configured'
              : 'unobserved',
          defaultVoiceModel:
            mode === 'realtime' ? DEFAULT_REALTIME_MODEL : undefined,
          managedModel: mode === 'live' ? LIVE_BACKEND_MODEL : null,
          engineModel:
            engineMetadata.getSnapshot()?.engineModel ??
            'unobserved: server-owned configuration',
          engineModelSource:
            engineMetadata.getSnapshot()?.source ?? 'unobserved',
        };
      },
    });
  }
}
export const diagnosticCapture = new DiagnosticCapture(
  () => playgroundKeyStore.state.apiKey,
);
