import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// oxlint-disable-next-line @nx/enforce-module-boundaries -- Runs under bun --no-install and in the voice Docker image, where workspace package names do not resolve.
import {
  logVoiceDiagnostic,
  type VoiceDiagnostic,
  voiceDiagnosticConsumer,
} from '../../../../scripts/voice-benchmark-protocol/ci-diagnostics.ts';
// oxlint-disable-next-line @nx/enforce-module-boundaries -- Runs under bun --no-install and in the voice Docker image, where workspace package names do not resolve.
import {
  dockerOutputTokenEnvironment,
  encodeDockerOutput,
  logDockerOutput,
} from '../../../../scripts/voice-benchmark-protocol/docker-output.ts';
import { selectVoiceBenchmark } from './benchmark-selection.ts';
import { resolveTtsCacheDir } from './tts-cache-dir.ts';

process.umask(0o077);

const voiceRoot = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(voiceRoot, '../../../..');
const artifactRoot = join(repositoryRoot, 'apps/demo/dist/docker-voice');
const reportPath = join(artifactRoot, 'report/index.html');
const benchmark = process.argv.includes('--benchmark');
if (benchmark)
  selectVoiceBenchmark({
    singleTurn: process.env.VOICE_BENCHMARK_SINGLE_TURN,
    repetitions: process.env.VOICE_BENCHMARK_REPETITIONS,
  });
const voiceDevtoolsImage = 'ghcr.io/maelstrom-co/voice-devtools:0.1.0';
const ciRunId = process.env.MAELSTROM_VOICE_CI_RUN_ID;
const dockerOutputToken = process.env[dockerOutputTokenEnvironment];
delete process.env[dockerOutputTokenEnvironment];
if (ciRunId !== undefined && !/^[a-zA-Z0-9_-]{1,100}$/.test(ciRunId))
  throw new Error('Invalid voice CI run identity.');
let phase: VoiceDiagnostic['phase'] = 'initialization';
const diagnostic = (
  category: VoiceDiagnostic['category'],
  details: Pick<VoiceDiagnostic, 'exitCode' | 'signal'> = {},
) => {
  if (ciRunId) logVoiceDiagnostic({ phase, category, ...details });
};
const beginPhase = (next: VoiceDiagnostic['phase']) => {
  phase = next;
  diagnostic('started');
};
const fixtures = ['only-tasks', 'put-it-back', 'open-calendar'] as const;
const forwardedRunnerEnvironment = [
  'MAELSTROM_E2E_OPENAI_API_KEY',
  'MAELSTROM_APP_PORT',
  'MAELSTROM_WS_PORT',
  'MAELSTROM_HOST',
] as const;
const forwardedTtsEnvironment = [
  'ELEVENLABS_API_KEY',
  'ELEVENLABS_VOICE_ID',
] as const;
const privateEnvironment = [
  'MAELSTROM_E2E_OPENAI_API_KEY',
  'ELEVENLABS_API_KEY',
] as const;

interface CommandResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

let activeChild: ReturnType<typeof spawn> | undefined;
let receivedSignal: NodeJS.Signals | undefined;

function redact(text: string): string {
  let safe = text;
  for (const name of privateEnvironment) {
    const secret = process.env[name];
    if (secret) safe = safe.replaceAll(secret, '[REDACTED]');
  }
  return safe;
}

function runProcess(
  command: string,
  args: string[],
  forwardDiagnostics = false,
): Promise<CommandResult> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(command, args, {
      cwd: repositoryRoot,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    activeChild = child;
    let stdout = '';
    let stderr = '';
    const consume = forwardDiagnostics ? voiceDiagnosticConsumer() : undefined;
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
      consume?.(chunk);
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.once('error', (error) => {
      if (activeChild === child) activeChild = undefined;
      diagnostic('spawn-failed');
      reject(error);
    });
    child.once('close', (code, signal) => {
      if (signal) diagnostic('signal-exit', { signal });
      else if (code !== 0)
        diagnostic('nonzero-exit', {
          ...(code !== null ? { exitCode: code } : {}),
        });
      if (activeChild === child) activeChild = undefined;
      resolveResult({ code: code ?? 1, stdout, stderr });
    });
  });
}

async function runDocker(
  args: string[],
  options: { readonly allowFailure?: boolean; readonly quiet?: boolean } = {},
): Promise<CommandResult> {
  const result = await runProcess(
    'docker',
    args,
    !!ciRunId && args[0] === 'start',
  );
  if (!options.quiet && !ciRunId) {
    if (result.stdout) process.stdout.write(redact(result.stdout));
    if (result.stderr) process.stderr.write(redact(result.stderr));
  }
  if (result.code !== 0) {
    if (ciRunId) {
      if (dockerOutputToken) {
        const frame = encodeDockerOutput(
          result,
          dockerOutputToken,
          process.env,
        );
        await new Promise<void>((resolveWrite, reject) => {
          process.stdout.write(frame, (error) =>
            error ? reject(error) : resolveWrite(),
          );
        });
      } else logDockerOutput(result, process.env);
    }
    if (!options.allowFailure)
      throw new Error(`docker ${args[0]} exited with status ${result.code}.`);
  }
  return result;
}

function mount(source: string, destination: string, readOnly = false): string {
  if (/[\r\n,]/.test(source)) {
    throw new Error(
      'Docker bind-mount paths must not contain commas or line breaks.',
    );
  }
  return `type=bind,src=${source},dst=${destination}${readOnly ? ',readonly' : ''}`;
}

function onInterrupt(signal: NodeJS.Signals): void {
  diagnostic('cancelled', { signal });
  receivedSignal = signal;
  activeChild?.kill('SIGTERM');
}

async function prepareFixtures(
  fixtureDirectory: string,
  cacheDirectory: string,
) {
  const provider = process.env.TTS_PROVIDER || 'elevenlabs';
  for (const fixture of fixtures) {
    const text = (
      await readFile(join(voiceRoot, 'tests/audio', `${fixture}.txt`), 'utf8')
    ).trim();
    if (!text) throw new Error(`Audio fixture text is empty: ${fixture}.txt`);

    console.log(`Preparing voice fixture: ${fixture}`);
    const args = [
      'run',
      '--rm',
      ...(ciRunId ? ['--label', `maelstrom.voice.ci=${ciRunId}`] : []),
      '--mount',
      mount(cacheDirectory, '/cache/tts2mic'),
      '--mount',
      mount(fixtureDirectory, '/work/audio'),
      '--env',
      `TTS_PROVIDER=${provider}`,
      '--env',
      'TTS_CACHE_DIR=/cache/tts2mic',
      '--env',
      `ELEVENLABS_OUTPUT_FORMAT=${process.env.ELEVENLABS_OUTPUT_FORMAT || 'pcm_16000'}`,
    ];
    for (const name of forwardedTtsEnvironment) {
      if (process.env[name] !== undefined) args.push('--env', name);
    }
    args.push(
      '--entrypoint',
      '/usr/local/bin/tts2mic-mcp',
      voiceDevtoolsImage,
      'prepare',
      '--text',
      text,
      '--out',
      `/work/audio/${fixture}.wav`,
    );
    await runDocker(args);
    await access(join(fixtureDirectory, `${fixture}.wav`));
  }
}

async function makeArtifactTreePrivate(path: string): Promise<void> {
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) await makeArtifactTreePrivate(child);
    else if (entry.isFile()) await chmod(child, 0o600);
  }
  await chmod(path, 0o700);
}

async function collectArtifacts(runnerName: string): Promise<number> {
  let status = 0;
  const copy = await runDocker(
    ['cp', `${runnerName}:/work/artifacts/.`, artifactRoot],
    { allowFailure: true },
  );
  if (copy.code !== 0) status = copy.code || 1;

  const logs = await runDocker(['logs', runnerName], {
    allowFailure: true,
    quiet: true,
  });
  await writeFile(
    join(artifactRoot, 'docker.log'),
    redact(`${logs.stdout}${logs.stderr}`),
  );
  if (logs.code !== 0 && status === 0) status = logs.code || 1;
  return status;
}

async function main(): Promise<number> {
  beginPhase('fixtures');
  const runId = `${Date.now()}-${process.pid}-${randomUUID().slice(0, 8)}`;
  const label = `maelstrom.voice.run=${runId}`;
  const image = `maelstrom-voice-test:${runId}`;
  const runnerName = `maelstrom-voice-${runId}`;
  const cacheDirectory = await resolveTtsCacheDir(repositoryRoot, {
    override: process.env.MAELSTROM_TTS_CACHE_DIR,
    xdgCacheHome: process.env.XDG_CACHE_HOME,
    home: process.env.HOME,
    workingDirectory: process.cwd(),
  });
  const fixtureDirectory = await mkdtemp(
    join(tmpdir(), 'maelstrom-voice-audio-'),
  );

  let imageBuilt = false;
  let runnerCreationAttempted = false;
  let runnerCreated = false;
  let testStatus = 0;
  let artifactStatus = 0;
  const onSigint = () => onInterrupt('SIGINT');
  const onSigterm = () => onInterrupt('SIGTERM');
  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);

  try {
    await rm(artifactRoot, { recursive: true, force: true });
    await mkdir(artifactRoot, { recursive: true });
    await prepareFixtures(fixtureDirectory, cacheDirectory);
    diagnostic('completed');

    beginPhase('docker-build');
    console.log('Building voice E2E container.');
    await runDocker([
      'build',
      '--build-context',
      `voice-benchmark-protocol=${join(repositoryRoot, 'scripts/voice-benchmark-protocol')}`,
      '--tag',
      image,
      voiceRoot,
    ]);
    imageBuilt = true;
    diagnostic('completed');
    beginPhase('docker-create');

    const createArgs = [
      'create',
      '--name',
      runnerName,
      '--label',
      label,
      ...(ciRunId ? ['--label', `maelstrom.voice.ci=${ciRunId}`] : []),
      '--init',
      '--shm-size=1g',
    ];
    const runnerEnvironment = benchmark
      ? [
          'MAELSTROM_APP_PORT',
          'MAELSTROM_WS_PORT',
          'MAELSTROM_HOST',
          'VOICE_BENCHMARK_REPETITIONS',
          'VOICE_BENCHMARK_SINGLE_TURN',
          'MAELSTROM_VOICE_CI_RUN_ID',
          'VOICE_BENCHMARK_TARGET_SHA',
          'VOICE_BENCHMARK_RUN_ID',
          'VOICE_BENCHMARK_RUN_ATTEMPT',
          ...(process.env.MAELSTROM_E2E_OPENAI_API_KEY
            ? ['MAELSTROM_E2E_OPENAI_API_KEY']
            : []),
        ]
      : forwardedRunnerEnvironment;
    for (const name of runnerEnvironment) {
      if (process.env[name] !== undefined) createArgs.push('--env', name);
    }
    if (process.env.MAELSTROM_BASE_URL?.trim()) {
      createArgs.push('--env', 'MAELSTROM_BASE_URL');
    }
    createArgs.push(
      '--mount',
      mount(fixtureDirectory, '/work/maelstrom/audio', true),
      image,
    );
    runnerCreationAttempted = true;
    if (benchmark)
      createArgs.push(
        '/work/maelstrom/node_modules/.bin/tsx',
        '/work/maelstrom/docker-run-tests.ts',
        '--benchmark',
      );
    await runDocker(createArgs, { quiet: true });
    runnerCreated = true;
    diagnostic('completed');
    beginPhase('docker-start');

    console.log('Running Playwright voice scenarios in Docker.');
    const result = await runDocker(['start', '--attach', runnerName], {
      allowFailure: true,
    });
    testStatus = result.code;
    if (testStatus === 0) diagnostic('completed');
    if (receivedSignal) testStatus = receivedSignal === 'SIGINT' ? 130 : 143;
  } catch (error) {
    diagnostic(receivedSignal ? 'cancelled' : 'unexpected-error');
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${redact(message)}\n`);
    testStatus = receivedSignal === 'SIGINT' ? 130 : receivedSignal ? 143 : 1;
  } finally {
    beginPhase('artifacts');
    if (runnerCreated) {
      try {
        artifactStatus = await collectArtifacts(runnerName);
      } catch (error) {
        diagnostic('unexpected-error');
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(`${redact(message)}\n`);
        artifactStatus = 1;
      }
    }
    try {
      await makeArtifactTreePrivate(artifactRoot);
    } catch {
      diagnostic('unexpected-error');
      if (artifactStatus === 0) artifactStatus = 1;
    }
    if (artifactStatus === 0) diagnostic('completed');
    beginPhase('cleanup');
    let cleanupFailed = false;
    if (runnerCreationAttempted) {
      const result = await runDocker(['rm', '--force', runnerName], {
        allowFailure: true,
        quiet: true,
      });
      cleanupFailed ||= result.code !== 0;
    }
    if (imageBuilt) {
      const result = await runDocker(['image', 'rm', '--force', image], {
        allowFailure: true,
        quiet: true,
      });
      cleanupFailed ||= result.code !== 0;
    }
    await rm(fixtureDirectory, { recursive: true, force: true });
    diagnostic(cleanupFailed ? 'cleanup-failed' : 'completed');
    process.removeListener('SIGINT', onSigint);
    process.removeListener('SIGTERM', onSigterm);
  }

  beginPhase('artifacts');
  try {
    await access(reportPath);
    if (process.platform === 'darwin') {
      const opened = await runProcess('open', [reportPath]);
      if (opened.stdout) process.stdout.write(redact(opened.stdout));
      if (opened.stderr) process.stderr.write(redact(opened.stderr));
      if (opened.code !== 0 && testStatus === 0 && artifactStatus === 0) {
        artifactStatus = opened.code || 1;
      }
    }
  } catch {
    diagnostic('unexpected-error');
    if (testStatus === 0 && artifactStatus === 0) artifactStatus = 1;
  }

  return testStatus || artifactStatus;
}

const status = await main().catch((error) => {
  diagnostic(phase === 'cleanup' ? 'cleanup-failed' : 'unexpected-error');
  throw error;
});
process.exitCode = status;
