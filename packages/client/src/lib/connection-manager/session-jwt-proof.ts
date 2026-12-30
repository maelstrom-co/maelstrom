const SESSION_JWT_FRAME_LIMIT = 16_384;
const SESSION_JWT_LIMIT = 12_288;
const PROOF_TTL_SECONDS = 30;

/** Exact public P-256 JWK shape used for RFC 7638 holder thumbprints. */
export interface SessionProofPublicJwk {
  /** Elliptic curve. */
  crv: 'P-256';
  /** Key type. */
  kty: 'EC';
  /** Unpadded base64url x coordinate. */
  x: string;
  /** Unpadded base64url y coordinate. */
  y: string;
}

/** Browser-owned signing key and its exact public P-256 JWK. */
export interface SessionHolder {
  /** Non-extractable P-256 private signing key. */
  readonly privateKey: CryptoKey;
  /** Matching exact four-field public JWK. */
  readonly publicJwk: SessionProofPublicJwk;
}

/** Additional fields bound into a replacement proof. */
export interface SessionTokenReplacementBinding {
  /** Current admitted connection identifier. */
  connectionId: string;
  /** Identifier of the exact prior grant. */
  previousGrantId: string;
  /** Current durable binding revision. */
  bindingRevision: number;
  /** Stable secret replacement correlation identifier. */
  replacementId: string;
  /** Existing canonical exchange identifier. */
  exchangeId: string;
}

/** Input for building a fresh browser holder proof over a compact grant. */
export interface SessionTokenProofOptions {
  /** Non-extractable P-256 private signing key. */
  privateKey: CryptoKey;
  /** Matching exact four-field public JWK. */
  publicJwk: SessionProofPublicJwk;
  /** Compact signed grant, retained only in memory. */
  token: string;
  /** Trusted canonical Runtime connect endpoint. */
  audience: string;
  /** Exact browser Origin. */
  origin: string;
  /** Current wall-clock time in Unix epoch milliseconds. */
  nowMs: number;
  /** Grant expiry in Unix epoch milliseconds. */
  grantExpiresAt: number;
  /** Connect unless a replacement binding is supplied. */
  replacement?: SessionTokenReplacementBinding;
}

/** Exact fields required to serialize a replacement authentication frame. */
export interface SessionTokenReplacementFrame {
  /** Exact caller-owned session identity. */
  sessionId: string;
  /** Current admitted connection identifier. */
  connectionId: string;
  /** Compact signed grant. */
  token: string;
  /** Stable secret replacement correlation identifier. */
  replacementId: string;
  /** Existing canonical exchange identifier. */
  exchangeId: string;
  /** Fresh proof signed for this transmission. */
  proof: string;
}

/**
 * Computes the RFC 7638 thumbprint of an exact public P-256 JWK.
 *
 * @param publicJwk - The four non-private P-256 public key fields.
 * @returns Canonical unpadded base64url SHA-256 thumbprint.
 */
export async function sessionProofJwkThumbprint(
  publicJwk: SessionProofPublicJwk,
): Promise<string> {
  const snapshot = snapshotPublicJwk(publicJwk);
  assertPublicJwk(snapshot);
  const canonical = JSON.stringify({
    crv: snapshot.crv,
    kty: snapshot.kty,
    x: snapshot.x,
    y: snapshot.y,
  });
  return encodeBase64Url(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)),
  );
}

/**
 * Builds a compact ES256 holder proof for a connect or replacement attempt.
 * Each call creates a new UUID and signs fresh timestamps; replacement binding
 * identifiers must be retained by the caller across retries.
 *
 * @param options - Key, grant, trusted route and exact browser origin.
 * @returns Compact proof JWT with a lifetime no longer than 30 seconds or the grant.
 * @throws If input fields, key shape, grant size or freshness are invalid.
 */
export async function buildSessionTokenProof(
  options: SessionTokenProofOptions,
): Promise<string> {
  const {
    privateKey,
    publicJwk: suppliedPublicJwk,
    token,
    audience,
    origin,
    nowMs,
    grantExpiresAt,
    replacement: suppliedReplacement,
  } = options;
  const publicJwk = snapshotPublicJwk(suppliedPublicJwk);
  const replacement = suppliedReplacement
    ? Object.freeze({
        connectionId: suppliedReplacement.connectionId,
        previousGrantId: suppliedReplacement.previousGrantId,
        bindingRevision: suppliedReplacement.bindingRevision,
        replacementId: suppliedReplacement.replacementId,
        exchangeId: suppliedReplacement.exchangeId,
      })
    : undefined;
  assertPublicJwk(publicJwk);
  if (
    !privateKey ||
    privateKey.type !== 'private' ||
    privateKey.algorithm.name !== 'ECDSA' ||
    (privateKey.algorithm as EcKeyAlgorithm).namedCurve !== 'P-256' ||
    privateKey.extractable ||
    privateKey.usages.includes('sign') === false ||
    typeof token !== 'string' ||
    token.length === 0 ||
    token.length > SESSION_JWT_LIMIT ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token) ||
    !isCanonicalAudience(audience) ||
    !isCanonicalOrigin(origin) ||
    !Number.isSafeInteger(nowMs) ||
    nowMs < 0 ||
    !Number.isSafeInteger(grantExpiresAt) ||
    grantExpiresAt <= nowMs
  ) {
    throw new TypeError('Invalid session proof input.');
  }
  if (replacement && !validReplacement(replacement)) {
    throw new TypeError('Invalid session replacement binding.');
  }

  const issuedAt = Math.floor(nowMs / 1_000);
  const expiresAt = Math.min(
    issuedAt + PROOF_TTL_SECONDS,
    Math.floor(grantExpiresAt / 1_000),
  );
  if (expiresAt <= issuedAt)
    throw new TypeError('Session grant expires too soon.');

  const jwk = {
    crv: publicJwk.crv,
    kty: publicJwk.kty,
    x: publicJwk.x,
    y: publicJwk.y,
  };
  const header = {
    alg: 'ES256',
    typ: 'maelstrom-session-proof+jwt',
    jwk,
  };
  const claims: Record<string, unknown> = {
    aud: audience,
    purpose: replacement ? 'replace' : 'connect',
    origin,
    ath: encodeBase64Url(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)),
    ),
    jti: crypto.randomUUID(),
    iat: issuedAt,
    exp: expiresAt,
  };
  if (replacement) {
    claims.connectionId = replacement.connectionId;
    claims.previousGrantId = replacement.previousGrantId;
    claims.bindingRevision = replacement.bindingRevision;
    claims.replacementId = replacement.replacementId;
    claims.exchangeId = replacement.exchangeId;
  }

  const encodedHeader = encodeBase64Url(
    new TextEncoder().encode(canonicalJson(header)),
  );
  const encodedClaims = encodeBase64Url(
    new TextEncoder().encode(canonicalJson(claims)),
  );
  const signingInput = `${encodedHeader}.${encodedClaims}`;
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    new TextEncoder().encode(signingInput),
  );
  const proof = `${signingInput}.${encodeBase64Url(signature)}`;
  const verificationKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  const matchesPublicJwk = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    verificationKey,
    signature,
    new TextEncoder().encode(signingInput),
  );
  if (!matchesPublicJwk)
    throw new TypeError('Session proof key pair does not match.');
  if (proof.length > SESSION_JWT_LIMIT)
    throw new TypeError('Session proof is too large.');
  return proof;
}

/** Serializes the exact first-frame session JWT authentication contract. */
export function serializeSessionJwtAuthentication(
  sessionId: string,
  token: string,
  proof: string,
): string {
  assertFrameValues(sessionId, token, proof);
  return serializeBoundedFrame({
    type: 'runtime.authenticate',
    protocol: 'session-jwt-v2',
    sessionId,
    token,
    proof,
  });
}

/** Serializes one replacement frame; callers must make a fresh proof per send. */
export function serializeSessionTokenReplacement(
  frame: SessionTokenReplacementFrame,
): string {
  const snapshot = snapshotReplacementFrame(frame);
  if (
    !validText(snapshot.connectionId) ||
    !isSecret32(snapshot.replacementId) ||
    !isExchangeId(snapshot.exchangeId)
  ) {
    throw new TypeError('Invalid session replacement frame.');
  }
  assertFrameValues(snapshot.sessionId, snapshot.token, snapshot.proof);
  return serializeBoundedFrame({
    type: 'runtime.token.replace',
    protocol: 'session-jwt-v2',
    sessionId: snapshot.sessionId,
    connectionId: snapshot.connectionId,
    token: snapshot.token,
    replacementId: snapshot.replacementId,
    exchangeId: snapshot.exchangeId,
    proof: snapshot.proof,
  });
}

function assertFrameValues(
  sessionId: string,
  token: string,
  proof: string,
): void {
  if (
    !validText(sessionId) ||
    typeof token !== 'string' ||
    token.length === 0 ||
    token.length > SESSION_JWT_LIMIT ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token) ||
    typeof proof !== 'string' ||
    proof.length === 0 ||
    proof.length > SESSION_JWT_LIMIT ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(proof)
  ) {
    throw new TypeError('Invalid session JWT authentication frame.');
  }
}

function serializeBoundedFrame(value: object): string {
  const raw = JSON.stringify(value);
  if (new TextEncoder().encode(raw).byteLength > SESSION_JWT_FRAME_LIMIT) {
    throw new TypeError('Session JWT authentication frame is too large.');
  }
  return raw;
}

function snapshotPublicJwk(
  value: SessionProofPublicJwk,
): SessionProofPublicJwk {
  try {
    if (
      !value ||
      typeof value !== 'object' ||
      Reflect.ownKeys(value).length !== 4 ||
      !['crv', 'kty', 'x', 'y'].every((key) => Object.hasOwn(value, key))
    ) {
      throw new TypeError();
    }
    return Object.freeze({
      crv: value.crv,
      kty: value.kty,
      x: value.x,
      y: value.y,
    });
  } catch {
    throw new TypeError('Invalid exact P-256 public JWK.');
  }
}

function snapshotReplacementFrame(
  frame: SessionTokenReplacementFrame,
): Readonly<SessionTokenReplacementFrame> {
  try {
    if (
      !frame ||
      typeof frame !== 'object' ||
      Reflect.ownKeys(frame).length !== 6 ||
      ![
        'sessionId',
        'connectionId',
        'token',
        'replacementId',
        'exchangeId',
        'proof',
      ].every((key) => Object.hasOwn(frame, key))
    ) {
      throw new TypeError();
    }
    return Object.freeze({
      sessionId: frame.sessionId,
      connectionId: frame.connectionId,
      token: frame.token,
      replacementId: frame.replacementId,
      exchangeId: frame.exchangeId,
      proof: frame.proof,
    });
  } catch {
    throw new TypeError('Invalid session replacement frame.');
  }
}

function assertPublicJwk(value: SessionProofPublicJwk): void {
  if (
    !value ||
    typeof value !== 'object' ||
    Reflect.ownKeys(value).length !== 4 ||
    value.crv !== 'P-256' ||
    value.kty !== 'EC' ||
    !isCoordinate(value.x) ||
    !isCoordinate(value.y)
  ) {
    throw new TypeError('Invalid exact P-256 public JWK.');
  }
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
    .join(',')}}`;
}

function isCanonicalAudience(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === 'wss:' &&
      url.pathname === '/connect' &&
      url.username === '' &&
      url.password === '' &&
      `${url.origin}/connect` === value
    );
  } catch {
    return false;
  }
}

function isCanonicalOrigin(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      url.origin === value &&
      url.username === '' &&
      url.password === ''
    );
  } catch {
    return false;
  }
}

function isSecret32(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value)
  );
}

function isExchangeId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[1-9][0-9]{0,15}$/.test(value) &&
    Number.isSafeInteger(Number(value))
  );
}

function isCoordinate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value))
    return false;
  try {
    const decoded = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '=');
    return (
      decoded.length === 32 &&
      encodeBase64Url(
        Uint8Array.from(decoded, (char) => char.charCodeAt(0)),
      ) === value
    );
  } catch {
    return false;
  }
}

function validReplacement(value: SessionTokenReplacementBinding): boolean {
  return (
    Reflect.ownKeys(value).length === 5 &&
    [
      'connectionId',
      'previousGrantId',
      'bindingRevision',
      'replacementId',
      'exchangeId',
    ].every((key) => Object.hasOwn(value, key)) &&
    validText(value.connectionId) &&
    typeof value.previousGrantId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value.previousGrantId,
    ) &&
    Number.isSafeInteger(value.bindingRevision) &&
    value.bindingRevision > 0 &&
    isSecret32(value.replacementId) &&
    isExchangeId(value.exchangeId)
  );
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function encodeBase64Url(value: ArrayBuffer | Uint8Array): string {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}
