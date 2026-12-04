import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('docs migration tests cannot reuse cached results after their lint contract changes', async () => {
  // Nx exits right after printing, and Node drops whatever has not drained
  // from a Linux pipe by then. A file receives the whole output.
  const dir = mkdtempSync(join(tmpdir(), 'nx-inputs-'));
  const outPath = join(dir, 'inputs.json');
  try {
    const child = Bun.spawn(
      [
        'bunx',
        '--no-install',
        'nx',
        'show',
        'target',
        'inputs',
        '@maelstrom-co/docs:test',
        '--json',
      ],
      {
        cwd: resolve(import.meta.dir, '..'),
        env: {
          ...process.env,
          NX_DAEMON: 'false',
          NX_ISOLATE_PLUGINS: 'false',
          NX_NO_CLOUD: 'true',
        },
        stdout: Bun.file(outPath),
        stderr: 'pipe',
      },
    );
    const [stderr, exitCode] = await Promise.all([
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const stdout = readFileSync(outPath, 'utf8');
    if (exitCode !== 0) throw new Error(stderr || stdout);
    const inputs = JSON.parse(stdout) as { files: string[] };
    expect(inputs.files.includes('.oxlintrc.json')).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
