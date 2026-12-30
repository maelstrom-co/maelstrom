import type { SessionHolder } from '../../../../index.js';

export async function createSessionHolder(): Promise<SessionHolder> {
  const pair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const publicJwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as {
    crv: 'P-256';
    kty: 'EC';
    x: string;
    y: string;
  };
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    privateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  return {
    privateKey,
    publicJwk: {
      crv: publicJwk.crv,
      kty: publicJwk.kty,
      x: publicJwk.x,
      y: publicJwk.y,
    },
  };
}

export function testHolderShape(): SessionHolder {
  return {
    privateKey: {
      type: 'private',
      algorithm: { name: 'ECDSA', namedCurve: 'P-256' },
      extractable: false,
      usages: ['sign'],
    } as unknown as CryptoKey,
    publicJwk: {
      crv: 'P-256',
      kty: 'EC',
      x: 'A'.repeat(43),
      y: 'A'.repeat(43),
    },
  };
}

export function testGrant(id: string): string {
  let hash = 2_166_136_261;
  for (const char of id)
    hash = Math.imul(hash ^ char.charCodeAt(0), 16_777_619);
  const jti =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      id,
    )
      ? id
      : `00000000-0000-4000-8000-${(hash >>> 0).toString(16).padStart(12, '0')}`;
  const payload = btoa(JSON.stringify({ jti }))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `e30.${payload}.c2ln`;
}
