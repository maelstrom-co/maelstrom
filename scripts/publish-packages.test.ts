import { describe, expect, test } from 'bun:test';

import {
  applyVersionOverrides,
  packedFilename,
  type SubstitutionContext,
  substituteManifest,
} from './publish-packages.ts';

describe('applyVersionOverrides', () => {
  test('rehearses the version and internal dependencies that Nx does not write during a dry run', () => {
    const ctx: SubstitutionContext = {
      catalog: { '@maelstrom-co/realtime': '^0.2.0' },
      workspaceVersions: new Map([
        ['@maelstrom-co/client', '0.0.0'],
        ['@maelstrom-co/engine', '0.0.0'],
        ['@maelstrom-co/protocol', '0.0.0'],
        ['@maelstrom-co/react', '0.0.0'],
        ['@maelstrom-co/realtime', '0.0.0'],
      ]),
    };
    const overrides = new Map([
      ['@maelstrom-co/client', '0.1.0-alpha.0'],
      ['@maelstrom-co/engine', '0.1.0-alpha.0'],
      ['@maelstrom-co/protocol', '0.1.0-alpha.0'],
      ['@maelstrom-co/react', '0.1.0-alpha.0'],
      ['@maelstrom-co/realtime', '0.1.0-alpha.0'],
    ]);
    const result = applyVersionOverrides(
      ctx,
      {
        name: '@maelstrom-co/client',
        version: '0.0.0',
        dependencies: {
          '@maelstrom-co/protocol': '0.0.0',
          '@maelstrom-co/react': 'workspace:^',
          '@maelstrom-co/engine': 'workspace:~',
          '@maelstrom-co/realtime': 'catalog:',
        },
      },
      overrides,
    );

    expect(substituteManifest(result.ctx, result.manifest)).toMatchObject({
      version: '0.1.0-alpha.0',
      dependencies: {
        '@maelstrom-co/protocol': '0.1.0-alpha.0',
        '@maelstrom-co/react': '^0.1.0-alpha.0',
        '@maelstrom-co/engine': '~0.1.0-alpha.0',
        '@maelstrom-co/realtime': '^0.2.0',
      },
    });
    expect(ctx.workspaceVersions.get('@maelstrom-co/protocol')).toBe('0.0.0');
  });
});

describe('packedFilename', () => {
  const pkg = { name: '@maelstrom-co/client', version: '0.0.0-bootstrap.0' };
  const archive = {
    ...pkg,
    filename: 'maelstrom-co-client-0.0.0-bootstrap.0.tgz',
  };
  test('a new package enters the manifest with the tarball npm actually wrote on npm 11 and 12', () => {
    for (const report of [[archive], { [pkg.name]: archive }]) {
      expect(packedFilename(JSON.stringify(report), pkg)).toBe(
        archive.filename,
      );
    }
  });
  test('ambiguous or mismatched reports cannot select a tarball for publication', () => {
    for (const report of [
      [],
      [archive, archive],
      [{ ...archive, name: '@maelstrom-co/react' }],
      { [pkg.name]: { ...archive, version: '0.3.0' } },
      [pkg],
    ]) {
      expect(() => packedFilename(JSON.stringify(report), pkg)).toThrow(
        pkg.name,
      );
    }
  });
});
