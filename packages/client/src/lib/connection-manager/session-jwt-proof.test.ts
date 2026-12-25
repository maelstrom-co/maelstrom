import { describe, expect, test } from 'bun:test';

import {
  buildSessionTokenProof,
  serializeSessionJwtAuthentication,
  serializeSessionTokenReplacement,
  sessionProofJwkThumbprint,
  type SessionProofPublicJwk,
} from './session-jwt-proof.js';

const token = `${'a'.repeat(43)}.${'b'.repeat(43)}.${'c'.repeat(86)}`;
const publicJwk: SessionProofPublicJwk = {
  crv: 'P-256',
  kty: 'EC',
  x: 'A'.repeat(43),
  y: 'A'.repeat(43),
};

function exactFrameId(
  serialize: (sessionId: string) => string,
  targetBytes: number,
): string {
  const prefix = '雪/"\\\\\ud800';
  const prefixFrameBytes = new TextEncoder().encode(
    serialize(prefix),
  ).byteLength;
  const padding = targetBytes - prefixFrameBytes;
  if (padding < 0) throw new Error('Frame prefix exceeds target budget.');
  return `${prefix}${'x'.repeat(padding)}`;
}

describe('session JWT frame serialization', () => {
  test('serializes the exact first authentication frame and preserves session identity', () => {
    expect(serializeSessionJwtAuthentication('é/1', token, 'a.b.c')).toBe(
      '{"type":"runtime.authenticate","protocol":"session-jwt-v2","sessionId":"é/1","token":"' +
        token +
        '","proof":"a.b.c"}',
    );
  });

  test('serializes replacement fields in the negotiated order', () => {
    expect(
      serializeSessionTokenReplacement({
        sessionId: 'session',
        connectionId: 'connection',
        token,
        replacementId: 'A'.repeat(43),
        exchangeId: '12',
        proof: 'a.b.c',
      }),
    ).toBe(
      '{"type":"runtime.token.replace","protocol":"session-jwt-v2","sessionId":"session","connectionId":"connection","token":"' +
        token +
        '","replacementId":"' +
        'A'.repeat(43) +
        '","exchangeId":"12","proof":"a.b.c"}',
    );
  });

  test('snapshots accessor fields exactly once before validation and serialization', () => {
    let reads = 0;
    const frame = {
      sessionId: 'session',
      connectionId: 'connection',
      token,
      replacementId: 'A'.repeat(43),
      exchangeId: '12',
      proof: 'a.b.c',
    };
    const changing = Object.defineProperty(frame, 'token', {
      enumerable: true,
      get() {
        reads += 1;
        return reads === 1 ? token : 'not-a-token';
      },
    });
    expect(JSON.parse(serializeSessionTokenReplacement(changing)).token).toBe(
      token,
    );
    expect(reads).toBe(1);
  });

  test('rejects noncanonical replacement identifiers and extra frame fields', () => {
    const valid = {
      sessionId: 'session',
      connectionId: 'connection',
      token,
      replacementId: 'A'.repeat(43),
      exchangeId: '12',
      proof: 'a.b.c',
    };
    expect(() =>
      serializeSessionTokenReplacement({ ...valid, exchangeId: '012' }),
    ).toThrow('Invalid session replacement frame.');
    expect(() =>
      serializeSessionTokenReplacement({
        ...valid,
        replacementId: 'replacement',
      }),
    ).toThrow('Invalid session replacement frame.');
    expect(() =>
      serializeSessionTokenReplacement({ ...valid, extra: true } as never),
    ).toThrow('Invalid session replacement frame.');
  });

  test('enforces JWT and complete UTF-8 frame budgets before returning text', () => {
    const huge = `${'a'.repeat(12_288)}.b.c`;
    expect(() =>
      serializeSessionJwtAuthentication('s', huge, 'a.b.c'),
    ).toThrow();
    expect(() =>
      serializeSessionJwtAuthentication('é'.repeat(8_200), token, 'a.b.c'),
    ).toThrow('Session JWT authentication frame is too large.');
  });

  test('accepts an exact 16KiB UTF-8 authentication frame and rejects 16KiB plus one byte', () => {
    const serialize = (sessionId: string) =>
      serializeSessionJwtAuthentication(sessionId, token, 'a.b.c');
    const atLimit = exactFrameId(serialize, 16_384);
    const raw = serialize(atLimit);
    expect(new TextEncoder().encode(raw).byteLength).toBe(16_384);
    expect(JSON.parse(raw).sessionId).toBe(atLimit);

    const overLimit = `${atLimit}x`;
    const overRaw = JSON.stringify({
      type: 'runtime.authenticate',
      protocol: 'session-jwt-v2',
      sessionId: overLimit,
      token,
      proof: 'a.b.c',
    });
    expect(new TextEncoder().encode(overRaw).byteLength).toBe(16_385);
    expect(() => serialize(overLimit)).toThrow(
      'Session JWT authentication frame is too large.',
    );
  });

  test('accepts an exact 16KiB UTF-8 replacement frame and rejects 16KiB plus one byte', () => {
    const serialize = (sessionId: string) =>
      serializeSessionTokenReplacement({
        sessionId,
        connectionId: 'connection',
        token,
        replacementId: 'A'.repeat(43),
        exchangeId: '12',
        proof: 'a.b.c',
      });
    const atLimit = exactFrameId(serialize, 16_384);
    const raw = serialize(atLimit);
    expect(new TextEncoder().encode(raw).byteLength).toBe(16_384);
    expect(JSON.parse(raw).sessionId).toBe(atLimit);

    const overLimit = `${atLimit}x`;
    const overRaw = JSON.stringify({
      type: 'runtime.token.replace',
      protocol: 'session-jwt-v2',
      sessionId: overLimit,
      connectionId: 'connection',
      token,
      replacementId: 'A'.repeat(43),
      exchangeId: '12',
      proof: 'a.b.c',
    });
    expect(new TextEncoder().encode(overRaw).byteLength).toBe(16_385);
    expect(() => serialize(overLimit)).toThrow(
      'Session JWT authentication frame is too large.',
    );
  });
});

describe('browser session proof construction', () => {
  test('signs the exact grant and audience/origin with a short-lived P-256 proof', async () => {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify'],
    );
    const exported = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const jwk: SessionProofPublicJwk = {
      crv: exported.crv as 'P-256',
      kty: exported.kty as 'EC',
      x: exported.x!,
      y: exported.y!,
    };
    const nowMs = 1_700_000_000_123;
    const proof = await buildSessionTokenProof({
      privateKey: pair.privateKey,
      publicJwk: jwk,
      token,
      audience: 'wss://runtime.example/connect',
      origin: 'https://app.example',
      nowMs,
      grantExpiresAt: nowMs + 120_000,
      replacement: {
        connectionId: 'connection',
        previousGrantId: '123e4567-e89b-42d3-a456-426614174000',
        bindingRevision: 7,
        replacementId: 'A'.repeat(43),
        exchangeId: '12',
      },
    });
    const [headerPart, claimsPart, signaturePart] = proof.split('.');
    const decode = (part: string) =>
      JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<
        string,
        unknown
      >;
    const header = decode(headerPart!);
    const claims = decode(claimsPart!);
    expect(Buffer.from(headerPart!, 'base64url').toString('utf8')).toBe(
      `{"alg":"ES256","jwk":{"crv":"P-256","kty":"EC","x":"${jwk.x}","y":"${jwk.y}"},"typ":"maelstrom-session-proof+jwt"}`,
    );
    expect(header).toEqual({
      alg: 'ES256',
      typ: 'maelstrom-session-proof+jwt',
      jwk,
    });
    const canonicalClaims = Buffer.from(claimsPart!, 'base64url').toString(
      'utf8',
    );
    expect(Object.keys(claims)).toEqual(Object.keys(claims).sort());
    expect(canonicalClaims).toMatch(
      /^\{"ath":"[A-Za-z0-9_-]+","aud":"wss:\/\/runtime\.example\/connect"/,
    );
    expect(claims).toMatchObject({
      aud: 'wss://runtime.example/connect',
      purpose: 'replace',
      origin: 'https://app.example',
      iat: Math.floor(nowMs / 1_000),
      exp: Math.floor(nowMs / 1_000) + 30,
      connectionId: 'connection',
      previousGrantId: '123e4567-e89b-42d3-a456-426614174000',
      bindingRevision: 7,
      replacementId: 'A'.repeat(43),
      exchangeId: '12',
    });
    expect(claims.ath).toBe(
      Buffer.from(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)),
      ).toString('base64url'),
    );
    expect(claims.jti).toMatch(/^[0-9a-f-]{36}$/);
    expect(signaturePart).toHaveLength(86);
    expect(
      await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        pair.publicKey,
        Buffer.from(signaturePart!, 'base64url'),
        new TextEncoder().encode(`${headerPart}.${claimsPart}`),
      ),
    ).toBe(true);
  });

  test('thumbprint snapshots getter-backed JWK values exactly once', async () => {
    let xReads = 0;
    const jwk = {
      crv: 'P-256' as const,
      kty: 'EC' as const,
      get x() {
        xReads += 1;
        return xReads === 1 ? publicJwk.x : 'invalid';
      },
      y: publicJwk.y,
    };
    await sessionProofJwkThumbprint(jwk);
    expect(xReads).toBe(1);
  });

  test('thumbprint follows the RFC 7638 canonical member order', async () => {
    const actual = await sessionProofJwkThumbprint(publicJwk);
    const expected = Buffer.from(
      await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(
          `{"crv":"P-256","kty":"EC","x":"${publicJwk.x}","y":"${publicJwk.y}"}`,
        ),
      ),
    ).toString('base64url');
    expect(actual).toBe(expected);
  });

  test('rejects non-exact audiences, non-string prior grant IDs and same-second expiry', async () => {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify'],
    );
    const common = {
      privateKey: pair.privateKey,
      publicJwk,
      token,
      origin: 'https://app.example',
      nowMs: 1_700_000_000_123,
      grantExpiresAt: 1_700_000_120_123,
    };
    await expect(
      buildSessionTokenProof({
        ...common,
        audience: 'wss://runtime.example/connect?',
      }),
    ).rejects.toThrow('Invalid session proof input.');
    await expect(
      buildSessionTokenProof({
        ...common,
        audience: 'wss://runtime.example/connect#',
      }),
    ).rejects.toThrow('Invalid session proof input.');
    await expect(
      buildSessionTokenProof({
        ...common,
        audience: 'wss://runtime.example/connect',
        replacement: {
          connectionId: 'connection',
          previousGrantId: ['123e4567-e89b-42d3-a456-426614174000'] as never,
          bindingRevision: 7,
          replacementId: 'A'.repeat(43),
          exchangeId: '12',
        },
      }),
    ).rejects.toThrow('Invalid session replacement binding.');
    await expect(
      buildSessionTokenProof({
        ...common,
        audience: 'wss://runtime.example/connect',
        grantExpiresAt: 1_700_000_000_999,
      }),
    ).rejects.toThrow('Session grant expires too soon.');
    await expect(
      sessionProofJwkThumbprint({ ...publicJwk, d: 'private' } as never),
    ).rejects.toThrow();
  });
});
