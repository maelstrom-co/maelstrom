import { afterEach, describe, expect, it } from 'vitest';

import { voiceProviderStore } from '../lib/voice-provider';
import {
  talkingPointsDiagnosticCapture,
  talkingPointsLiveDiagnosticCapture,
} from './maelstrom';

const initialProvider = voiceProviderStore.state.provider;

afterEach(() => {
  voiceProviderStore.setState(() => ({ provider: initialProvider }));
  talkingPointsDiagnosticCapture.stop();
  talkingPointsLiveDiagnosticCapture.stop();
});

describe('Talking Points diagnostic captures', () => {
  it('keeps live-take diagnostics on the transcription provider, not preparation selection', () => {
    voiceProviderStore.setState(() => ({ provider: 'realtime' }));

    talkingPointsDiagnosticCapture.start('maelstrom');
    talkingPointsLiveDiagnosticCapture.start('maelstrom');

    expect(
      JSON.parse(talkingPointsDiagnosticCapture.export()).metadata.mode,
    ).toBe('realtime');
    expect(
      JSON.parse(talkingPointsLiveDiagnosticCapture.export()).metadata,
    ).toMatchObject({
      mode: 'realtime-transcription',
      voiceModel: 'gpt-4o-transcribe',
      voiceModelSource: 'configured',
      managedModel: null,
    });
    const liveTakeMetadata = JSON.parse(
      talkingPointsLiveDiagnosticCapture.export(),
    ).metadata;
    expect(liveTakeMetadata).not.toHaveProperty('defaultVoiceModel');
    expect(liveTakeMetadata.voiceModel).not.toMatch(/gpt-(?:live|realtime)/);
  });
});
