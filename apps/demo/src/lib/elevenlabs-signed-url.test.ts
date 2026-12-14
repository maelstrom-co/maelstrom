import { describe, expect, it, vi } from 'vitest';

import { getElevenLabsSignedUrl } from './elevenlabs-signed-url';

describe('getElevenLabsSignedUrl', () => {
  it('sends the visitor credential directly to the fixed endpoint without cookies', async () => {
    const request = vi.fn<typeof fetch>(
      async (_input, _init) =>
        new Response(
          JSON.stringify({
            signed_url:
              'wss://api.elevenlabs.io/v1/convai/conversation?token=opaque',
          }),
          {
            status: 200,
          },
        ),
    );
    const controller = new AbortController();

    const result = await getElevenLabsSignedUrl(
      'visitor-key',
      'private agent/with spaces',
      controller.signal,
      request as typeof fetch,
    );

    expect(result).toBe(
      'wss://api.elevenlabs.io/v1/convai/conversation?token=opaque',
    );
    const [url, options] = request.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      'https://api.elevenlabs.io/v1/convai/conversation/get-signed-url?agent_id=private+agent%2Fwith+spaces&include_conversation_id=true',
    );
    expect(options).toMatchObject({
      method: 'GET',
      headers: { 'xi-api-key': 'visitor-key' },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: controller.signal,
    });
  });

  it('replaces request, response and JSON errors with a fixed safe message', async () => {
    const secret = 'ELEVENLABS-KEY-SENTINEL';
    const rejected = await getElevenLabsSignedUrl(
      secret,
      'agent',
      new AbortController().signal,
      vi.fn().mockRejectedValue(new Error(`failed ${secret}`)) as typeof fetch,
    ).catch((error: unknown) => error);
    expect(rejected).toEqual(new Error('ElevenLabs connection setup failed'));
    expect(JSON.stringify(rejected)).not.toContain(secret);

    const badJson = await getElevenLabsSignedUrl(
      secret,
      'agent',
      new AbortController().signal,
      vi
        .fn()
        .mockResolvedValue(new Response('{', { status: 200 })) as typeof fetch,
    ).catch((error: unknown) => error);
    expect(badJson).toEqual(new Error('ElevenLabs connection setup failed'));
  });

  it('does not request a URL without visitor key and agent ID', async () => {
    const request = vi.fn();
    await expect(
      getElevenLabsSignedUrl(
        null,
        'agent',
        new AbortController().signal,
        request,
      ),
    ).rejects.toThrow('ElevenLabs setup is incomplete');
    expect(request).not.toHaveBeenCalled();
  });
});
