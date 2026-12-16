const SIGNED_URL_ENDPOINT =
  'https://api.elevenlabs.io/v1/convai/conversation/get-signed-url';

/** Requests a fresh private-agent conversation URL directly from ElevenLabs. */
export async function getElevenLabsSignedUrl(
  apiKey: string | null,
  agentId: string | null,
  signal: AbortSignal,
  request: typeof fetch = fetch,
): Promise<string> {
  if (!apiKey || !agentId) throw new Error('ElevenLabs setup is incomplete');
  const url = new URL(SIGNED_URL_ENDPOINT);
  url.searchParams.set('agent_id', agentId);
  url.searchParams.set('include_conversation_id', 'true');
  let response: Response;
  try {
    response = await request(url, {
      method: 'GET',
      headers: { 'xi-api-key': apiKey },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal,
    });
  } catch {
    throw new Error('ElevenLabs connection setup failed');
  }
  if (!response.ok) throw new Error('ElevenLabs connection setup failed');
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error('ElevenLabs connection setup failed');
  }
  if (
    typeof body !== 'object' ||
    body === null ||
    !('signed_url' in body) ||
    typeof body.signed_url !== 'string'
  ) {
    throw new Error('ElevenLabs connection setup failed');
  }
  return body.signed_url;
}
