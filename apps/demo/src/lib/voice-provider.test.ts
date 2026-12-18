import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each(['0', '1'])(
  'starts fresh visits with Live (hosted=%s)',
  async (hosted) => {
    vi.stubEnv('VITE_HOSTED', hosted);
    vi.stubEnv('VITE_VOICE_PROVIDER', '');
    const { voiceProviderStore, selectVoiceProvider } =
      await import('./voice-provider');
    expect(voiceProviderStore.state.provider).toBe('live');
    selectVoiceProvider('realtime');
    expect(voiceProviderStore.state.provider).toBe('realtime');
  },
);

it.each([
  ['0', 'livekit', 'livekit'],
  ['1', 'livekit', 'live'],
  ['0', 'openai', 'realtime'],
  ['1', 'realtime', 'realtime'],
] as const)(
  'respects supported explicit configuration (%s, %s)',
  async (hosted, provider, expected) => {
    vi.stubEnv('VITE_HOSTED', hosted);
    vi.stubEnv('VITE_VOICE_PROVIDER', provider);
    const { voiceProviderStore } = await import('./voice-provider');
    expect(voiceProviderStore.state.provider).toBe(expected);
  },
);

it.each([
  ['localhost', 'http:', '0', true],
  ['127.0.0.1', 'https:', '0', true],
  ['[::1]', 'http:', '0', true],
  ['preview.example.com', 'https:', '1', true],
  ['public.example.com', 'https:', '0', true],
  ['localhost.evil.test', 'http:', '0', false],
  ['192.168.1.2', 'http:', '0', false],
  ['localhost', 'file:', '0', false],
  ['localhost', 'http:', '1', false],
] as const)(
  'allows secure origins and dev loopback HTTP (%s, %s, hosted=%s)',
  async (hostname, protocol, hosted, expected) => {
    vi.stubEnv('VITE_HOSTED', hosted);
    vi.stubEnv('DEV', true);
    vi.stubGlobal('window', { location: { hostname, protocol } });
    const { availableVoiceProviders } = await import('./voice-provider');
    expect(availableVoiceProviders().includes('elevenlabs')).toBe(expected);
  },
);

it('rejects insecure loopback HTTP in a production build', async () => {
  vi.stubEnv('VITE_HOSTED', '0');
  vi.stubEnv('DEV', false);
  vi.stubGlobal('window', {
    location: { hostname: 'localhost', protocol: 'http:' },
  });
  const { availableVoiceProviders } = await import('./voice-provider');
  expect(availableVoiceProviders()).not.toContain('elevenlabs');
});

it('rejects explicit ElevenLabs selection on insecure non-loopback origins without changing provider', async () => {
  vi.stubEnv('VITE_HOSTED', '0');
  vi.stubEnv('DEV', true);
  vi.stubGlobal('window', {
    location: { hostname: 'demo.example.com', protocol: 'http:' },
  });
  const { selectVoiceProvider, voiceProviderStore } =
    await import('./voice-provider');
  selectVoiceProvider('elevenlabs');
  expect(voiceProviderStore.state.provider).toBe('live');
});

it.each([
  ['0', ['live', 'realtime', 'livekit', 'elevenlabs']],
  ['1', ['live', 'realtime', 'elevenlabs']],
] as const)(
  'offers LiveKit only outside hosted mode (hosted=%s)',
  async (hosted, expected) => {
    vi.stubEnv('VITE_HOSTED', hosted);
    vi.stubEnv('DEV', true);
    vi.stubGlobal('window', {
      location: {
        hostname: hosted === '1' ? 'preview.example.test' : 'localhost',
        protocol: hosted === '1' ? 'https:' : 'http:',
      },
    });
    const { availableVoiceProviders } = await import('./voice-provider');
    expect(availableVoiceProviders()).toEqual(expected);
  },
);
