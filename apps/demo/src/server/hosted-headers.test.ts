import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  headersForPath,
  parseHeaderRules,
  pathMatches,
  resolveClientFile,
} from './hosted-headers';

describe('hosted e2e header stand-in', () => {
  it('serves the exact ElevenLabs origins in the hosted CSP', () => {
    const source = readFileSync(
      new URL('../../public/_headers', import.meta.url),
      'utf8',
    );
    const responseHeaders = headersForPath('/', parseHeaderRules(source));
    const policy = responseHeaders.get('Content-Security-Policy');
    const connectSrc = policy
      ?.split(';')
      .map((directive) => directive.trim())
      .find((directive) => directive.startsWith('connect-src '));

    const sources = connectSrc?.split(/\s+/).slice(1) ?? [];
    const elevenLabs = sources.filter((source) => {
      try {
        const parsed = new URL(source);
        return (
          (parsed.protocol === 'https:' || parsed.protocol === 'wss:') &&
          parsed.hostname === 'api.elevenlabs.io'
        );
      } catch {
        return false;
      }
    });
    expect(elevenLabs.sort()).toEqual([
      'https://api.elevenlabs.io',
      'wss://api.elevenlabs.io',
    ]);
    expect(sources).not.toContain('https:');
    expect(sources).not.toContain('wss:');
    expect(sources).not.toContain('*');
  });

  it('applies the catch-all CSP and the fingerprinted asset cache policy', () => {
    const rules = parseHeaderRules(`
/*
  Content-Security-Policy: default-src 'self'; connect-src wss://*.maelstrom-dev.workers.dev
  X-Content-Type-Options: nosniff

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/vad-web/*
  Cache-Control: public, max-age=3600
`);

    const document = headersForPath('/', rules);
    expect(document.get('Content-Security-Policy')).toContain(
      'wss://*.maelstrom-dev.workers.dev',
    );
    expect(document.get('Cache-Control')).toBeNull();

    const asset = headersForPath('/assets/index-abc.js', rules);
    expect(asset.get('Cache-Control')).toContain('max-age=31536000');
    expect(asset.get('Content-Security-Policy')).toContain(
      "default-src 'self'",
    );
  });

  it('rejects path traversal before touching the client tree', () => {
    expect(pathMatches('/assets/index.js', '/assets/*')).toBe(true);
    expect(
      resolveClientFile('/../package.json', '/tmp/client'),
    ).toBeUndefined();
    expect(resolveClientFile('/%2e%2e/package.json', '/tmp/client')).toBe(
      undefined,
    );
  });
});
