import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';

import { waitForPublishedPackages } from './lib/published-packages.ts';

type Step = {
  name?: string;
  if?: string;
  run?: string;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  'timeout-minutes'?: number;
};
type Workflow = {
  concurrency?: {
    group: string;
    queue?: string;
    'cancel-in-progress': boolean;
  };
  env?: Record<string, string>;
  on?: Record<string, unknown>;
  jobs: Record<
    string,
    {
      name?: string;
      needs?: string;
      if?: string;
      'runs-on': string;
      environment?: string;
      permissions?: Record<string, string>;
      'timeout-minutes'?: number;
      steps: Step[];
    }
  >;
};

const readWorkflow = async (name: string): Promise<Workflow> =>
  Bun.YAML.parse(
    await Bun.file(`.github/workflows/${name}.yml`).text(),
  ) as Workflow;

test.each(['release', 'publish-pr'])(
  '%s saves per-attempt records before waiting for registry visibility',
  async (name) => {
    const publish = (await readWorkflow(name)).jobs.publish!;
    const index = (step: string) =>
      publish.steps.findIndex((value) => value.name === step);
    const find = (step: string) => {
      const result = publish.steps[index(step)];
      if (!result) throw new Error(`Missing ${step}`);
      return result;
    };
    const publication = name === 'release' ? 'Publish' : 'Publish packages';
    const download = find('Download publication records');
    const save = find('Save publication record');
    const command = find(publication);
    expect(index('Download publication records')).toBeLessThan(
      index(publication),
    );
    expect(index(publication)).toBeLessThan(index('Save publication record'));
    expect(index('Save publication record')).toBeLessThan(
      index('Verify packages are live'),
    );
    expect(download.with?.pattern).toBe('npm-publication-records-*');
    expect(download.with?.['digest-mismatch']).toBe('error');
    expect(download.with?.['github-token']).toBeUndefined();
    expect(download.with?.['run-id']).toBeUndefined();
    expect(download.with?.repository).toBeUndefined();
    expect(save.if).toContain('always()');
    expect(save.with?.overwrite).toBe(false);
    expect(save.with?.['retention-days']).toBe(7);
    expect(save.with?.name).toBe(
      'npm-publication-records-' + '$' + '{{ github.run_attempt }}',
    );
    expect(command.run).toContain('--publication-record "$PUBLICATION_RECORD"');
    expect(command.run).toContain('--recovery-records "$RECOVERY_RECORDS"');
    expect(command.run).toContain('--source-commit "$SOURCE_COMMIT"');
    expect(command.env?.RECOVERY_RECORDS).toBe(
      '$' + '{{ runner.temp }}/prior-publication-records',
    );
    expect(command.env?.PUBLICATION_RECORD).toBe(
      '$' +
        '{{ runner.temp }}/current-publication-record/publication-record.json',
    );
    expect(command.env?.SOURCE_COMMIT).toBe(
      name === 'release'
        ? '$' + '{{ needs.prepare.outputs.commit }}'
        : '$' + '{{ inputs.head_sha }}',
    );
  },
);

test.each(['release', 'publish-pr'])(
  '%s reserves the full scanning deadline after the maximum setup and upload time',
  async (name) => {
    const publish = (await readWorkflow(name)).jobs.publish!;
    const verificationIndex = publish.steps.findIndex(
      (step) => step.name === 'Verify packages are live',
    );
    expect(verificationIndex).toBeGreaterThanOrEqual(0);
    const stepMinutes = publish.steps.map((step) => {
      const minutes = step['timeout-minutes'];
      expect(
        Number.isInteger(minutes),
        `${step.name} needs a bounded duration`,
      ).toBe(true);
      expect(minutes).toBeGreaterThan(0);
      return minutes!;
    });
    const jobMinutes = publish['timeout-minutes']!;
    expect(Number.isInteger(jobMinutes)).toBe(true);
    expect(jobMinutes).toBeGreaterThanOrEqual(
      stepMinutes.reduce((sum, minutes) => sum + minutes, 0) + 1,
    );

    const beforeVerificationMs =
      stepMinutes
        .slice(0, verificationIndex)
        .reduce((sum, minutes) => sum + minutes, 0) * 60_000;
    let elapsedMs = beforeVerificationMs;
    expect(
      waitForPublishedPackages(
        ['still-scanning'],
        { version: '0.2.0', registry: 'https://registry.npmjs.org' },
        {
          now: () => elapsedMs,
          isPublished: () => false,
          sleep: (milliseconds) => {
            elapsedMs += milliseconds;
            expect(elapsedMs).toBeLessThan(jobMinutes * 60_000);
          },
          log: () => {},
        },
      ),
    ).toEqual(['still-scanning']);
    expect(elapsedMs - beforeVerificationMs).toBeGreaterThanOrEqual(
      30 * 60_000,
    );
    expect(stepMinutes[verificationIndex]! * 60_000).toBeGreaterThanOrEqual(
      elapsedMs - beforeVerificationMs + 60_000,
    );
  },
);

test('a private repository cannot publish npm previews, including maintainer PRs', async () => {
  const workflow = await readWorkflow('publish-pr');
  const enabled = new Function(
    'github',
    `return (${workflow.jobs.dispatch!.if});`,
  );
  for (const privateRepository of [true, false]) {
    for (const sameRepository of [true, false]) {
      for (const label of ['publish-preview', 'bug']) {
        expect(
          enabled({
            event_name: 'pull_request_target',
            repository: 'maelstrom-co/maelstrom',
            event: {
              repository: { private: privateRepository },
              pull_request: {
                head: {
                  repo: {
                    full_name: sameRepository
                      ? 'maelstrom-co/maelstrom'
                      : 'fork/maelstrom',
                  },
                },
              },
              label: { name: label },
            },
          }),
        ).toBe(
          !privateRepository && sameRepository && label === 'publish-preview',
        );
      }
    }
  }
});

test('only a dispatch on main can build for the npm publisher', async () => {
  const { jobs, on, concurrency } = await readWorkflow('publish-pr');
  expect(on?.workflow_dispatch).toBeDefined();
  expect(concurrency?.group).toContain('inputs.pr_number');
  expect(concurrency?.queue).toBe('max');
  expect(concurrency?.['cancel-in-progress']).toBe(false);
  expect(jobs.dispatch!.name).toBe(
    'Request npm preview for PR ' +
      '$' +
      '{{ github.event.pull_request.number }}',
  );
  for (const job of [jobs.prepare!, jobs.publish!])
    expect(job.permissions?.actions).toBe('read');
  expect(jobs.dispatch!.permissions).toEqual({ actions: 'write' });
  expect(jobs.dispatch!.steps).toHaveLength(1);
  const request = jobs.dispatch!.steps[0]!;
  expect(request.env?.HEAD_SHA).toBe(
    '$' + '{{ github.event.pull_request.head.sha }}',
  );
  expect(request.env?.PR_NUMBER).toBe(
    '$' + '{{ github.event.pull_request.number }}',
  );
  const dispatch = spawnSync(
    'bash',
    ['-c', `gh() { printf '%s\\n' "$@"; }\n${request.run}`],
    {
      encoding: 'utf8',
      env: { GITHUB_RUN_ID: '42', PR_NUMBER: '584', HEAD_SHA: 'a'.repeat(40) },
    },
  );
  expect(dispatch.stdout.trim().split('\n')).toEqual([
    'workflow',
    'run',
    'publish-pr.yml',
    '--ref',
    'main',
    '-f',
    'pr_number=584',
    '-f',
    `head_sha=${'a'.repeat(40)}`,
    '-f',
    'label_run_id=42',
  ]);
  const build = new Function('github', `return (${jobs.prepare!.if});`);
  const context = {
    repository: 'maelstrom-co/maelstrom',
    ref: 'refs/heads/main',
    event_name: 'workflow_dispatch',
    event: { repository: { private: false } },
  };
  expect(build(context)).toBe(true);
  expect(build({ ...context, event_name: 'pull_request_target' })).toBe(false);
  expect(build({ ...context, ref: 'refs/heads/topic' })).toBe(false);
  expect(build({ ...context, event: { repository: { private: true } } })).toBe(
    false,
  );
  expect(jobs.publish!.needs).toBe('prepare');
  const steps = jobs.prepare!.steps;
  const checkout = steps.filter((s) => s.uses?.startsWith('actions/checkout@'));
  expect(checkout).toHaveLength(1);
  expect(checkout[0]!.with?.ref).toBe('$' + '{{ github.sha }}');
  expect(checkout[0]!.with?.['persist-credentials']).toBe(false);
  const buildStep = steps.find((s) => s.name === 'Build isolated preview');
  expect(buildStep?.env?.HEAD_SHA).toBe('$' + '{{ inputs.head_sha }}');
  expect(buildStep?.env?.PREVIEW_VERSION).toBe(
    '$' + '{{ steps.version.outputs.version }}',
  );
  expect(buildStep?.run).toBe(
    'bun --no-env-file --no-install scripts/build-preview.ts',
  );
  const tarballs = '$' + '{{ runner.temp }}/preview-tarballs';
  expect(buildStep?.env?.TARBALL_DIR).toBe(tarballs);
  expect(steps.find((s) => s.name === 'Upload tarballs')?.with?.path).toBe(
    tarballs,
  );
  const download = jobs.publish!.steps.find(
    (s) => s.name === 'Download tarballs',
  );
  expect(download?.with?.path).toBe(tarballs);
  expect(download?.with?.['digest-mismatch']).toBe('error');
  expect(
    jobs.publish!.steps.find((s) => s.name === 'Download publication records')
      ?.with?.path,
  ).toBe('$' + '{{ runner.temp }}/prior-publication-records');
  for (const name of [
    'Publish packages',
    'Verify packages are live',
    'Build install command list',
  ]) {
    expect(
      jobs.publish!.steps.find((s) => s.name === name)?.env?.TARBALL_DIR,
    ).toBe(tarballs);
  }
  expect(
    jobs.publish!.steps.find((s) => s.name === 'Checkout publisher code')?.with
      ?.ref,
  ).toBe('$' + '{{ github.sha }}');
});

async function previewGuard() {
  const { jobs } = await readWorkflow('publish-pr');
  const guard = jobs.prepare!.steps[0]!;
  const publish = jobs.publish!.steps;
  const index = publish.findIndex((s) => s.name === 'Publish packages');
  expect(publish[index - 1]).toEqual(guard);
  expect(guard.env?.HEAD_SHA).toBe('$' + '{{ inputs.head_sha }}');
  expect(guard.env?.PR_NUMBER).toBe('$' + '{{ inputs.pr_number }}');
  expect(guard.env?.LABEL_RUN_ID).toBe('$' + '{{ inputs.label_run_id }}');
  const repo = 'maelstrom-co/maelstrom';
  const sha = 'a'.repeat(40);
  const pr = {
    state: 'open',
    head: { sha, repo: { full_name: repo } },
    labels: [{ name: 'publish-preview' }],
  };
  const run = {
    event: 'pull_request_target',
    path: '.github/workflows/publish-pr.yml',
    head_repository: { full_name: repo },
    head_sha: sha,
  };
  const dispatch = {
    name: 'Request npm preview for PR 584',
    status: 'completed',
    conclusion: 'success',
  };
  const check = (
    options: {
      input?: Record<string, string>;
      pr?: object;
      run?: object;
      job?: object;
    } = {},
  ) => {
    const result = spawnSync(
      'bash',
      [
        '-c',
        `
      gh() {
        echo "request $*" >&2
        case "$*" in
          'api repos/maelstrom-co/maelstrom/actions/runs/42') echo "$RUN" ;;
          'api repos/maelstrom-co/maelstrom/actions/runs/42/jobs') echo "$JOBS" ;;
          'api repos/maelstrom-co/maelstrom/pulls/584') echo "$PR" ;;
          *) return 1 ;;
        esac
      }
      ${guard.run}`,
      ],
      {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          GH_REPO: repo,
          GITHUB_REF: 'refs/heads/main',
          PR_NUMBER: '584',
          HEAD_SHA: sha,
          LABEL_RUN_ID: '42',
          ...options.input,
          PR: JSON.stringify({ ...pr, ...options.pr }),
          RUN: JSON.stringify({ ...run, ...options.run }),
          JOBS: JSON.stringify({ jobs: [{ ...dispatch, ...options.job }] }),
        },
      },
    );
    return {
      allowed: result.status === 0,
      called: result.stderr.includes('request '),
    };
  };
  return { check, pr };
}

test('a stale label cannot authorize a new head even when the dispatch names it', async () => {
  const { check, pr } = await previewGuard();
  const sha = 'b'.repeat(40);
  const changed = { head: { ...pr.head, sha } };
  expect(check().allowed).toBe(true);
  expect(check({ pr: changed }).allowed).toBe(false);
  const current = { pr: changed, input: { HEAD_SHA: sha } };
  expect(check(current).allowed).toBe(false);
  expect(check({ ...current, run: { head_sha: sha } }).allowed).toBe(true);
  expect(check({ pr: { state: 'closed' } }).allowed).toBe(false);
  expect(check({ pr: { labels: [] } }).allowed).toBe(false);
  expect(
    check({
      pr: { head: { ...pr.head, repo: { full_name: 'fork/maelstrom' } } },
    }).allowed,
  ).toBe(false);
});

test('the dispatch needs the matching label job from the trusted workflow', async () => {
  const { check } = await previewGuard();
  expect(
    check({ job: { status: 'in_progress', conclusion: null } }).allowed,
  ).toBe(true);
  expect(check({ job: { conclusion: 'skipped' } }).allowed).toBe(false);
  expect(check({ job: { conclusion: 'failure' } }).allowed).toBe(false);
  expect(
    check({ job: { name: 'Request npm preview for PR 123' } }).allowed,
  ).toBe(false);
  expect(check({ run: { event: 'workflow_dispatch' } }).allowed).toBe(false);
  expect(check({ run: { path: '.github/workflows/other.yml' } }).allowed).toBe(
    false,
  );
  expect(
    check({ run: { head_repository: { full_name: 'fork/maelstrom' } } })
      .allowed,
  ).toBe(false);
});

test('wrong refs and malformed inputs stop before any GitHub request', async () => {
  const { check } = await previewGuard();
  expect(check()).toEqual({ allowed: true, called: true });
  const invalid: Record<string, string>[] = [
    { GITHUB_REF: 'refs/heads/Main' },
    { GITHUB_REF: 'refs/tags/main' },
    { PR_NUMBER: '../584' },
    { HEAD_SHA: 'main' },
    { LABEL_RUN_ID: '1/jobs' },
  ];
  for (const input of invalid) {
    expect(check({ input })).toEqual({ allowed: false, called: false });
  }
});

test('a real release fails closed until the manual repository visibility change', async () => {
  const workflow = await readWorkflow('release');
  const guard = workflow.jobs.prepare!.steps.find(
    (s) => s.name === 'Keep packages private until the repository launch',
  );
  expect(guard?.if).toBe("steps.meta.outputs.dry_run != 'true'");
  expect(guard?.env?.REPOSITORY_PRIVATE).toBe(
    '\u0024' + '{{ github.event.repository.private }}',
  );
  expect(guard?.run).toBeDefined();
  for (const repositoryPrivate of ['true', '', 'false']) {
    const result = spawnSync('bash', ['-c', guard!.run!], {
      env: { PATH: process.env.PATH, REPOSITORY_PRIVATE: repositoryPrivate },
    });
    expect(result.status).toBe(repositoryPrivate === 'false' ? 0 : 1);
  }
});

test.each(['release', 'publish-pr'])(
  '%s cannot fall back to a stored npm credential when OIDC fails',
  async (name) => {
    const workflow = await readWorkflow(name);
    const publish = workflow.jobs.publish!;
    const upload = publish.steps.find((step) =>
      step.run?.includes('scripts/publish-tarballs.ts'),
    );
    expect(upload?.env?.NPM_CONFIG_USERCONFIG).toBe('/dev/null');
    expect(JSON.stringify(workflow)).not.toMatch(
      /NPM_TOKEN|NODE_AUTH_TOKEN|_authToken/i,
    );
  },
);

test('only the protected publisher can request npm identity and it verifies anonymous registry visibility', async () => {
  for (const name of ['release', 'publish-pr']) {
    const workflow = await readWorkflow(name);
    const prepare = workflow.jobs.prepare!;
    const publish = workflow.jobs.publish!;
    expect(prepare.permissions?.['id-token']).toBeUndefined();
    expect(publish['runs-on']).toBe('ubuntu-latest');
    expect(publish.environment).toBe('production');
    expect(publish.permissions?.['id-token']).toBe('write');
    expect(publish.permissions?.packages).toBeUndefined();
    expect(
      publish.steps.some((s) => /bun install|nx .*build/.test(s.run ?? '')),
    ).toBe(false);
    expect(
      publish.steps.find((s) => s.name === 'Verify packages are live')?.env
        ?.NPM_CONFIG_USERCONFIG,
    ).toBe('/dev/null');
  }
});

test('a release rehearsal always passes --dry-run and a live release omits the argument', async () => {
  const workflow = await readWorkflow('release');
  const step = workflow.jobs.publish!.steps.find((s) => s.name === 'Publish')!;
  const flag = new Function(
    'needs',
    `return (${step.env!.DRY_RUN!.slice(3, -2)});`,
  );
  for (const dry_run of ['true', 'false']) {
    const command = spawnSync(
      'bash',
      ['-c', `bun() { printf '%s\\n' "$@"; }\n${step.run}`],
      {
        env: { DRY_RUN: flag({ prepare: { outputs: { dry_run } } }) },
        encoding: 'utf8',
      },
    );
    expect(command.status).toBe(0);
    const args = command.stdout.trimEnd().split('\n');
    expect(args.slice(args.indexOf('--skip-published'))).toEqual(
      dry_run === 'true'
        ? ['--skip-published', '--dry-run']
        : ['--skip-published'],
    );
  }
});

test('previews and manual recovery cannot attest the event revision as their artifact source', async () => {
  const preview = await readWorkflow('publish-pr');
  expect(
    preview.jobs.publish!.steps.find((step) => step.name === 'Publish packages')
      ?.env?.NPM_CONFIG_PROVENANCE,
  ).toBe('false');

  const release = await readWorkflow('release');
  const expression = release.jobs.publish!.steps.find(
    (step) => step.name === 'Publish',
  )?.env?.NPM_CONFIG_PROVENANCE;
  expect(expression).toBeDefined();
  const enabled = new Function(
    'github',
    `return (${expression!.slice(3, -2)});`,
  );
  expect(enabled({ event_name: 'release' })).toBe(true);
  expect(enabled({ event_name: 'push' })).toBe(false);
  expect(enabled({ event_name: 'workflow_dispatch' })).toBe(false);
});

test('merging preparation cannot deploy public installation claims before npm is ready', async () => {
  const workflow = await readWorkflow('deploy-production');
  const enabled = new Function(
    'github',
    'vars',
    `return (${workflow.jobs.platform!.if});`,
  );
  for (const privateRepository of [true, false]) {
    for (const ready of [undefined, 'false', 'true']) {
      for (const conclusion of ['success', 'failure']) {
        expect(
          enabled(
            {
              event: {
                repository: { private: privateRepository },
                workflow_run: {
                  conclusion,
                  event: 'push',
                  head_branch: 'main',
                },
              },
            },
            { PUBLIC_LAUNCH_READY: ready },
          ),
        ).toBe(
          !privateRepository && ready === 'true' && conclusion === 'success',
        );
      }
    }
  }
});

test('forks use hosted CI without shared caching and cannot run owner operations', async () => {
  const ci = await readWorkflow('ci');
  const evaluate = (expression: string, github: object, vars = {}) =>
    new Function(
      'github',
      'vars',
      `return (${expression.replace(/^\$\{\{|\}\}$/g, '')});`,
    )(github, vars);
  for (const repository of [
    'maelstrom-co/maelstrom',
    'contributor/maelstrom',
  ]) {
    for (const fork of [false, true]) {
      const github = {
        repository,
        event: { pull_request: { head: { repo: { fork } } } },
      };
      const external = repository !== 'maelstrom-co/maelstrom' || fork;
      for (const jobName of ['verify', 'e2e']) {
        expect(evaluate(ci.jobs[jobName]!['runs-on']!, github)).toBe(
          external ? 'ubuntu-latest' : 'blacksmith-4vcpu-ubuntu-2404',
        );
      }
      expect(ci.jobs.main!['runs-on']).toBe('ubuntu-latest');
      expect(evaluate(ci.env!.NX_NO_CLOUD!, github)).toBe(external);
      expect(
        evaluate(ci.env!.NX_NO_CLOUD!, github, { NX_NO_CLOUD: 'true' }),
      ).toBe(true);
    }
  }
  for (const [workflowName, jobName] of [
    ['release', 'prepare'],
    ['reconcile-previews', 'discover'],
    ['deploy-playground', 'deploy'],
  ]) {
    const workflow = await readWorkflow(workflowName!);
    const guard = workflow.jobs[jobName!]!.if!;
    expect(evaluate(guard, { repository: 'maelstrom-co/maelstrom' })).toBe(
      true,
    );
    expect(evaluate(guard, { repository: 'contributor/maelstrom' })).toBe(
      false,
    );
  }
});

test('only publishing a GitHub release starts automatic npm publication', async () => {
  const workflow = await readWorkflow('release');
  expect(workflow.on?.release).toEqual({ types: ['published'] });
  expect(workflow.on?.push).toBeUndefined();
  const guard = workflow.jobs.prepare!.steps.find(
    (s) => s.name === 'Assert the release commit is on main',
  );
  const enabled = new Function('github', 'inputs', `return (${guard!.if});`);
  expect(enabled({ event_name: 'release' }, {})).toBe(true);
  expect(enabled({ event_name: 'workflow_dispatch' }, { tag: 'v1.0.0' })).toBe(
    true,
  );
  expect(enabled({ event_name: 'workflow_dispatch' }, { tag: '' })).toBe(false);
});
