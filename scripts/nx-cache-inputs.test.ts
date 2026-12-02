import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('docs migration tests cannot reuse cached results after their lint contract changes', async () => {
  // Nx exits before draining a pipe, so its large JSON output goes to a file.
  const outputDirectory = await mkdtemp(join(tmpdir(), 'nx-cache-inputs-'));
  const outputPath = join(outputDirectory, 'inputs.json');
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
        stdout: Bun.file(outputPath),
        stderr: 'pipe',
      },
    );
    const [stderr, exitCode] = await Promise.all([
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const stdout = await readFile(outputPath, 'utf8');
    if (exitCode !== 0) throw new Error(stderr || stdout);
    const inputs = JSON.parse(stdout) as { files: string[] };
    expect(inputs.files.includes('.oxlintrc.json')).toBe(true);
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
}, 60_000);
