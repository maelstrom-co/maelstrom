import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import {
  OSS_PREVIEW_STACKS,
  OSS_PREVIEW_STAGE_PATTERN,
} from '@maelstrom-co/scripts/preview-state-store-contract';

import {
  inspectNarrationStorage,
  reconcileNarrationStorage,
  reconcileProductionDelivery,
} from '../narration-storage.js';
import {
  narrationDelivery,
  narrationDeliveryRoutes,
} from '../src/NarrationDeliveryContract.js';
import { narrationBucketProps } from '../src/NarrationStorage.js';
import {
  narrationProfile,
  narrationStorage,
  narrationTarget,
  requireNarrationTarget,
  type NarrationStorageKind,
} from '../src/NarrationStorageContract.js';

const production = 'a'.repeat(32);
const preview = 'b'.repeat(32);
const bucketId = 'c'.repeat(32);
const domain = `pub-${bucketId}.r2.dev`;
const accounts = {
  PRODUCTION_ACCOUNT_ID: production,
  PREVIEW_ACCOUNT_ID: preview,
};

function fixture(kind: NarrationStorageKind) {
  const target = narrationTarget(kind, accounts);
  const desired = narrationBucketProps(kind);
  let saved = desired;
  let stateReady = false;
  let exists = false;
  let apiStatus = 200;
  let probeStatus = 404;
  let lockRules: unknown;
  let createOnDryRun = false;
  let stdoutOverride: string | undefined;
  let exitCode = 0;
  const extraRows: string[] = [];
  let addRowOnDryRun = false;
  let ownershipOverrides: Record<string, unknown> = {};
  const commands: { args: readonly string[]; accountId: string }[] = [];
  const requests: string[] = [];
  const envelope = (result: object) =>
    Response.json({ result, success: true, errors: [] });
  const error = (status: number, code: number) =>
    Response.json({ success: false, errors: [{ code }] }, { status });

  const deps = {
    token: 'fixture-management-token',
    async runAlchemy(args: readonly string[], accountId: string) {
      commands.push({ args, accountId });
      if (args[0] === 'state' && args[1] === 'inventory') {
        return {
          code: 0,
          stdout: JSON.stringify([
            ...(stateReady ? [target.fqn] : []),
            ...extraRows,
          ]),
        };
      }
      if (args[0] === 'deploy') {
        if (createOnDryRun && args.includes('--dry-run')) exists = true;
        if (args.includes('--dry-run') && addRowOnDryRun)
          extraRows.push('Other/DestroyableResource');
        if (!args.includes('--dry-run')) {
          stateReady = exists = true;
          saved = desired;
          ownershipOverrides = {};
        }
        return { code: 0, stdout: '' };
      }
      if (args[0] !== 'state' || args[1] !== 'get') {
        throw new Error(
          `Unexpected Alchemy fixture command: ${args.join(' ')}`,
        );
      }
      return {
        code: exitCode,
        stdout:
          stdoutOverride ??
          (stateReady
            ? JSON.stringify({
                resourceType: 'Cloudflare.R2.Bucket',
                fqn: target.fqn,
                logicalId: target.fqn,
                providerMode: 'live',
                status: 'created',
                removalPolicy: 'retain',
                props: saved,
                attr: {
                  bucketName: target.bucket,
                  accountId: target.accountId,
                  domains: [],
                  cors: saved.cors,
                  lifecycleRules: saved.lifecycleRules,
                  publicDomain: target.public ? domain : undefined,
                },
                ...ownershipOverrides,
              })
            : `(not found: ${target.stack}/${target.stage}/${target.fqn})\n`),
      };
    },
    async request(url: string, init: RequestInit) {
      requests.push(url);
      expect(init.redirect).toBe('error');
      if (url.startsWith(`https://${domain}/`)) {
        expect(init.method).toBe('HEAD');
        expect(init.credentials).toBe('omit');
        expect(init.headers).toBeUndefined();
        return new Response(null, { status: probeStatus });
      }
      expect(url).toStartWith(
        `https://api.cloudflare.com/client/v4/accounts/${target.accountId}/r2/buckets/${target.bucket}`,
      );
      expect(new Headers(init.headers).get('authorization')).toBe(
        'Bearer fixture-management-token',
      );
      if (apiStatus !== 200) return error(apiStatus, 10006);
      if (!exists) return error(404, 10006);
      if (url.endsWith('/managed'))
        return envelope({ domain, bucketId, enabled: target.public });
      if (url.endsWith('/custom')) return envelope({ domains: [] });
      if (url.endsWith('/lifecycle'))
        return envelope({
          rules: saved.lifecycleRules.map(({ prefix, ...rule }) => ({
            ...rule,
            conditions: { prefix },
          })),
        });
      if (url.endsWith('/lock')) return envelope({ rules: lockRules });
      if (url.endsWith('/cors')) {
        return saved.cors.length
          ? envelope({
              rules: saved.cors.map((rule) => ({
                id: rule.id,
                maxAgeSeconds: rule.maxAgeSeconds,
                exposeHeaders: rule.exposeHeaders,
                allowed: {
                  methods: rule.allowedMethods,
                  origins: rule.allowedOrigins,
                  headers: rule.allowedHeaders,
                },
              })),
            })
          : error(404, 10059);
      }
      return envelope({ name: target.bucket, jurisdiction: 'default' });
    },
  };

  return {
    target,
    deps,
    commands,
    requests,
    seed(props = desired) {
      stateReady = exists = true;
      saved = props;
    },
    seedCreating() {
      stateReady = true;
      exists = false;
      ownershipOverrides = { status: 'creating', attr: undefined };
    },
    onPlanCreateBucket() {
      createOnDryRun = true;
    },
    setLockRules(value: unknown) {
      lockRules = value;
    },
    collision() {
      exists = true;
    },
    forbid() {
      apiStatus = 403;
    },
    badProbe() {
      probeStatus = 401;
    },
    onPlanAddOrphan() {
      addRowOnDryRun = true;
    },
    seedOrphan() {
      extraRows.push('Other/DestroyableResource');
    },
    invalidState(overrides: Record<string, unknown>) {
      ownershipOverrides = overrides;
    },
    cliOutput(stdout: string, code = 0) {
      stdoutOverride = stdout;
      exitCode = code;
    },
  };
}

describe('retained narration storage', () => {
  test('declares separate retained stacks with a production state account and excludes per-PR stages', () => {
    expect(narrationTarget('cache', accounts).accountId).toBe(production);
    expect(narrationTarget('delivery', accounts)).toMatchObject({
      accountId: preview,
      stateAccountId: production,
    });
    for (const target of Object.values(narrationStorage)) {
      expect(
        OSS_PREVIEW_STACKS.some(
          ({ stack }) => stack === (target.stack as string),
        ),
      ).toBe(false);
      expect(OSS_PREVIEW_STAGE_PATTERN.test(target.stage)).toBe(false);
    }
    expect(narrationBucketProps('cache')).toMatchObject({
      publicAccess: false,
      domains: [],
      cors: [],
      lifecycleRules: [],
      forceDestroy: false,
    });
    expect(narrationBucketProps('delivery')).toMatchObject({
      publicAccess: true,
      domains: [],
      forceDestroy: false,
      cors: [{ allowedMethods: ['GET', 'HEAD'], allowedHeaders: ['range'] }],
      lifecycleRules: [
        { deleteObjectsTransition: { condition: { maxAge: 2_592_000 } } },
      ],
    });
    const stack = readFileSync(
      new URL('../src/NarrationStorage.ts', import.meta.url),
      'utf8',
    );
    expect(stack).toContain(
      'Cloudflare.state({ accountId: narrationAccounts().production })',
    );
    expect(stack).toContain('retain(true)');
    expect(() =>
      requireNarrationTarget('delivery', 'pr-3', {
        ...accounts,
        CLOUDFLARE_ACCOUNT_ID: preview,
        ALCHEMY_PROFILE: narrationProfile,
      }),
    ).toThrow('declared target');
    expect(() =>
      requireNarrationTarget('delivery', 'shared-preview', {
        ...accounts,
        CLOUDFLARE_ACCOUNT_ID: production,
        ALCHEMY_PROFILE: narrationProfile,
      }),
    ).toThrow('declared target');
    expect(() =>
      requireNarrationTarget('delivery', 'shared-preview', {
        ...accounts,
        CLOUDFLARE_ACCOUNT_ID: preview,
        ALCHEMY_PROFILE: 'preview-ci',
      }),
    ).toThrow('declared target');
    expect(() =>
      narrationTarget('cache', { ...accounts, PREVIEW_ACCOUNT_ID: production }),
    ).toThrow('distinct');
  });

  test('creates and independently rediscovers each resource, then verifies an unchanged second reconciliation', async () => {
    for (const kind of ['cache', 'delivery'] as const) {
      const { target, deps, commands } = fixture(kind);
      expect(await inspectNarrationStorage(target, deps)).toBeUndefined();
      const expected = {
        account: target.accountId,
        bucket: target.bucket,
        origin: kind === 'delivery' ? `https://${domain}` : undefined,
      };
      for (let run = 0; run < 2; run++) {
        expect(
          await reconcileNarrationStorage(target, deps, async () => true),
        ).toEqual(expected);
        expect(await inspectNarrationStorage(target, deps)).toEqual(expected);
      }
      expect(
        commands
          .filter(({ args }) => args[0] === 'state')
          .every(
            ({ args, accountId }) =>
              accountId === production &&
              args.includes(target.stack) &&
              args.includes(target.stage) &&
              (args[1] === 'inventory' || args.includes(target.fqn)) &&
              args.includes('narration-state.run.ts'),
          ),
      ).toBe(true);
      expect(commands.filter(({ args }) => args[0] === 'deploy')).toEqual([
        {
          accountId: target.accountId,
          args: [
            'deploy',
            target.entrypoint,
            '--stage',
            target.stage,
            '--profile',
            narrationProfile,
            '--include',
            target.fqn,
            '--yes',
            '--dry-run',
          ],
        },
        {
          accountId: target.accountId,
          args: [
            'deploy',
            target.entrypoint,
            '--stage',
            target.stage,
            '--profile',
            narrationProfile,
            '--include',
            target.fqn,
            '--yes',
          ],
        },
        {
          accountId: target.accountId,
          args: [
            'deploy',
            target.entrypoint,
            '--stage',
            target.stage,
            '--profile',
            narrationProfile,
            '--include',
            target.fqn,
            '--yes',
            '--dry-run',
          ],
        },
        {
          accountId: target.accountId,
          args: [
            'deploy',
            target.entrypoint,
            '--stage',
            target.stage,
            '--profile',
            narrationProfile,
            '--include',
            target.fqn,
            '--yes',
          ],
        },
      ]);
    }
  });

  test('validates old managed settings before planning a deliberate CORS change and requires new settings after apply', async () => {
    const mock = fixture('delivery');
    const desired = narrationBucketProps('delivery');
    mock.seed({
      ...desired,
      cors: desired.cors.map((rule) => ({ ...rule, maxAgeSeconds: 60 })),
    });
    await expect(
      inspectNarrationStorage(mock.target, mock.deps),
    ).rejects.toThrow('configuration drift');
    expect(
      await reconcileNarrationStorage(mock.target, mock.deps, async () => true),
    ).toMatchObject({ origin: `https://${domain}` });
    expect(await inspectNarrationStorage(mock.target, mock.deps)).toMatchObject(
      { origin: `https://${domain}` },
    );
  });

  test('skips an unconfigured or stale runner and rechecks the current head before applying', async () => {
    const mock = fixture('cache');
    expect(
      await inspectNarrationStorage(mock.target, { ...mock.deps, token: '' }),
    ).toBeUndefined();
    expect(
      await reconcileNarrationStorage(
        mock.target,
        mock.deps,
        async () => false,
      ),
    ).toBeUndefined();
    expect(mock.commands).toHaveLength(0);
    let checks = 0;
    await reconcileNarrationStorage(
      mock.target,
      mock.deps,
      async () => ++checks === 1,
    );
    expect(
      mock.commands.filter(({ args }) => args[0] === 'deploy'),
    ).toHaveLength(1);
    expect(
      mock.commands.find(({ args }) => args[0] === 'deploy')?.args,
    ).toContain('--dry-run');
  });

  test('never treats a collision, permission failure, malformed state, or bad public endpoint as a verified output', async () => {
    const collision = fixture('cache');
    collision.collision();
    await expect(
      reconcileNarrationStorage(
        collision.target,
        collision.deps,
        async () => true,
      ),
    ).rejects.toThrow('collision');
    expect(collision.commands.map(({ args }) => args[1])).toEqual([
      'inventory',
      'get',
    ]);

    const denied = fixture('cache');
    denied.forbid();
    await expect(
      inspectNarrationStorage(denied.target, denied.deps),
    ).rejects.toThrow('HTTP 403');

    const malformed = fixture('cache');
    malformed.cliOutput('(not found: Wrong/prod/NarrationCache)\n');
    await expect(
      inspectNarrationStorage(malformed.target, malformed.deps),
    ).rejects.toThrow();
    malformed.cliOutput(
      '(not found: MaelstromNarrationCache/prod/NarrationCache)\n',
      2,
    );
    await expect(
      inspectNarrationStorage(malformed.target, malformed.deps),
    ).rejects.toThrow('exit 2');
    expect(malformed.requests).toHaveLength(0);

    const wrong = fixture('cache');
    wrong.seed();
    wrong.invalidState({
      attr: { accountId: preview, bucketName: wrong.target.bucket },
    });
    await expect(
      inspectNarrationStorage(wrong.target, wrong.deps),
    ).rejects.toThrow('ownership');

    const endpoint = fixture('delivery');
    endpoint.badProbe();
    await expect(
      reconcileNarrationStorage(
        endpoint.target,
        endpoint.deps,
        async () => true,
      ),
    ).rejects.toThrow('probe failed');
  });
});

test('checks the whole stage inventory before planning and rechecks it before apply', async () => {
  for (const insertedDuringPlan of [false, true]) {
    const mock = fixture('cache');
    mock.seed();
    if (insertedDuringPlan) mock.onPlanAddOrphan();
    else mock.seedOrphan();
    await expect(
      reconcileNarrationStorage(mock.target, mock.deps, async () => true),
    ).rejects.toThrow('Unexpected resource in narration state inventory');
    const deploys = mock.commands.filter(({ args }) => args[0] === 'deploy');
    expect(deploys).toHaveLength(insertedDuringPlan ? 1 : 0);
    expect(deploys.every(({ args }) => args.includes('--dry-run'))).toBe(true);
  }
});

function productionDeliveryFixture() {
  const cache = fixture('cache');
  cache.seed();
  const routeIds = ['e'.repeat(32), 'f'.repeat(32)];
  const liveRoutes: { id: string; pattern: string; script?: string }[] = [];
  const state = {
    fqn: narrationDelivery.fqn,
    logicalId: narrationDelivery.fqn,
    resourceType: 'Cloudflare.Worker',
    providerMode: 'live',
    removalPolicy: 'retain',
    status: 'created',
    instanceId: '4'.repeat(32),
    workerAccountId: production,
    props: {
      name: narrationDelivery.name,
      workersDev: false,
      routes: narrationDeliveryRoutes,
    },
    attr: {
      accountId: production,
      workerName: narrationDelivery.name,
      routes: narrationDeliveryRoutes.map((route, index) => ({
        ...route,
        id: routeIds[index],
      })),
    },
  };
  const settings: { tags: string[]; bindings: Array<Record<string, string>> } =
    {
      tags: [
        `alchemy:stack:${narrationDelivery.stack}`,
        'alchemy:stage:prod',
        `alchemy:id:${narrationDelivery.fqn}`,
      ],
      bindings: [
        {
          type: 'r2_bucket',
          name: 'NARRATION_BUCKET',
          bucket_name: cache.target.bucket,
        },
        { type: 'plain_text', name: 'ALCHEMY_PHASE', text: 'runtime' },
        {
          type: 'plain_text',
          name: 'ALCHEMY_WORKER_NAME',
          text: narrationDelivery.name,
        },
        {
          type: 'plain_text',
          name: 'ALCHEMY_STACK_NAME',
          text: narrationDelivery.stack,
        },
        { type: 'plain_text', name: 'ALCHEMY_STAGE', text: 'prod' },
        {
          type: 'plain_text',
          name: 'ALCHEMY_CLOUDFLARE_ACCOUNT_ID',
          text: production,
        },
      ],
    };
  const deploys: string[][] = [];
  let persisted = false;
  let pending: Record<string, unknown> | undefined;
  let live = false;
  let settingsOverride: (() => Response) | undefined;
  let duringPlan: (() => void) | undefined;
  let afterApply: (() => void) | undefined;
  const deps = {
    token: cache.deps.token,
    async runAlchemy(args: readonly string[], accountId: string) {
      if (args.includes(cache.target.stack))
        return cache.deps.runAlchemy(args, accountId);
      expect(accountId).toBe(production);
      if (args[0] === 'state' && args[1] === 'inventory')
        return {
          code: 0,
          stdout: JSON.stringify(persisted ? [narrationDelivery.fqn] : []),
        };
      if (args[0] === 'state' && args[1] === 'get') {
        return {
          code: 0,
          stdout: persisted
            ? JSON.stringify(pending ?? state)
            : `(not found: ${narrationDelivery.stack}/prod/${narrationDelivery.fqn})
`,
        };
      }
      if (args[0] !== 'deploy')
        throw new Error(
          `Unexpected Alchemy fixture command: ${args.join(' ')}`,
        );
      deploys.push([...args]);
      if (args.includes('--dry-run')) {
        duringPlan?.();
      } else {
        live = persisted = true;
        pending = undefined;
        liveRoutes.push(
          ...narrationDeliveryRoutes.map(({ pattern }, index) => ({
            id: routeIds[index],
            pattern,
            script: narrationDelivery.name,
          })),
        );
        afterApply?.();
      }
      return { code: 0, stdout: '' };
    },
    async request(url: string, init: RequestInit) {
      if (url.includes('/r2/buckets/')) return cache.deps.request(url, init);
      expect(init.redirect).toBe('error');
      expect(new Headers(init.headers).get('authorization')).toBe(
        `Bearer ${cache.deps.token}`,
      );
      if (url.endsWith('/workers/routes')) {
        expect(url).toContain(`/zones/${narrationDelivery.zoneId}/`);
        return Response.json({ success: true, errors: [], result: liveRoutes });
      }
      expect(url).toContain(
        `/accounts/${production}/workers/scripts/${narrationDelivery.name}/`,
      );
      if (url.endsWith('/settings') && settingsOverride)
        return settingsOverride();
      if (!live)
        return Response.json(
          { success: false, errors: [{ code: 10007 }] },
          { status: 404 },
        );
      return Response.json({
        success: true,
        errors: [],
        result: url.endsWith('/subdomain')
          ? { enabled: false, previews_enabled: false }
          : settings,
      });
    },
  };
  return {
    deploys,
    liveRoutes,
    state,
    settings,
    reconcile: (current = async () => true) =>
      reconcileProductionDelivery(cache.target, deps, current),
    seedPending(overrides: Record<string, unknown> = {}) {
      persisted = true;
      pending = { ...state, status: 'creating', attr: undefined, ...overrides };
    },
    onApply(action: () => void) {
      afterApply = action;
    },
    respondToSettings(response: () => Response) {
      settingsOverride = response;
    },
    createUnmanagedScript() {
      live = true;
    },
    onPlan(action: () => void) {
      duringPlan = action;
    },
  };
}

test('production delivery plans and applies only the separate retained Worker', async () => {
  const mock = productionDeliveryFixture();
  mock.liveRoutes.push({
    id: 'www',
    pattern: 'www.maelstrom-ai.co/*',
    script: 'www',
  });
  expect(await mock.reconcile()).toBe(true);
  const command = [
    'deploy',
    narrationDelivery.entrypoint,
    '--stage',
    'prod',
    '--profile',
    narrationProfile,
    '--include',
    narrationDelivery.fqn,
    '--yes',
  ];
  expect(mock.deploys).toEqual([[...command, '--dry-run'], command]);
  expect(mock.liveRoutes).toEqual([
    { id: 'www', pattern: 'www.maelstrom-ai.co/*', script: 'www' },
    ...narrationDeliveryRoutes.map(({ pattern }, index) => ({
      id: (index === 0 ? 'e' : 'f').repeat(32),
      pattern,
      script: narrationDelivery.name,
    })),
  ]);
});

test('production delivery refuses to overwrite unmanaged Workers or narration routes', async () => {
  const worker = productionDeliveryFixture();
  worker.createUnmanagedScript();
  await expect(worker.reconcile()).rejects.toThrow('ownership');
  expect(worker.deploys).toEqual([]);

  for (const route of [
    { pattern: 'www.maelstrom-ai.co/_blog-narration/*' },
    {
      pattern: 'https://maelstrom-ai.co/_blog-narration/manifests/*',
      script: 'other',
    },
  ]) {
    const mock = productionDeliveryFixture();
    mock.onPlan(() => mock.liveRoutes.push({ id: 'foreign-route', ...route }));
    await expect(mock.reconcile()).rejects.toThrow('collision');
    expect(mock.deploys).toHaveLength(1);
    expect(mock.deploys[0]).toContain('--dry-run');
  }
});

test('production delivery refuses slashless narration routes on either host', async () => {
  for (const host of ['maelstrom-ai.co', 'www.maelstrom-ai.co']) {
    const mock = productionDeliveryFixture();
    mock.liveRoutes.push({
      id: 'shadowing-route',
      pattern: `https://${host}/_blog-narration*`,
      script: 'other',
    });
    await expect(mock.reconcile()).rejects.toThrow('route collision');
    expect(mock.deploys).toEqual([]);
  }
});

test('only an explicit missing-Worker response permits first creation', async () => {
  for (const envelope of [
    { success: true, errors: [] },
    { success: true, errors: [], result: null },
    { success: true, errors: [], result: [] },
  ]) {
    const mock = productionDeliveryFixture();
    mock.respondToSettings(() => Response.json(envelope));
    await expect(mock.reconcile()).rejects.toThrow('inspection failed');
    expect(mock.deploys).toEqual([]);
  }
  for (const [status, code] of [
    [403, 10007],
    [404, 10000],
  ]) {
    const mock = productionDeliveryFixture();
    mock.respondToSettings(() =>
      Response.json({ success: false, errors: [{ code }] }, { status }),
    );
    await expect(mock.reconcile()).rejects.toThrow('inspection failed');
    expect(mock.deploys).toEqual([]);
  }
  const missing = productionDeliveryFixture();
  expect(await missing.reconcile()).toBe(true);
  expect(missing.deploys.map((args) => args.includes('--dry-run'))).toEqual([
    true,
    false,
  ]);
});

test('production delivery resumes only an exact pending Worker checkpoint with clear routes', async () => {
  const resumed = productionDeliveryFixture();
  resumed.seedPending();
  expect(await resumed.reconcile()).toBe(true);
  expect(resumed.deploys.map((args) => args.includes('--dry-run'))).toEqual([
    true,
    false,
  ]);
  expect(resumed.deploys.flat()).not.toContain('--adopt');

  for (const mode of [
    'foreign Worker',
    'foreign route',
    'foreign Worker during plan',
    'wrong props',
    'wrong account',
    'adoption blocked',
    'still creating after apply',
  ]) {
    const mock = productionDeliveryFixture();
    mock.seedPending();
    if (mode === 'foreign Worker') mock.createUnmanagedScript();
    if (mode === 'foreign route') {
      mock.liveRoutes.push({
        id: 'foreign',
        pattern: 'www.maelstrom-ai.co/_blog-narration/*',
        script: 'other',
      });
    }
    if (mode === 'foreign Worker during plan')
      mock.onPlan(mock.createUnmanagedScript);
    if (mode === 'wrong props')
      mock.seedPending({
        props: { ...mock.state.props, namespace: 'unrelated' },
      });
    if (mode === 'wrong account')
      mock.seedPending({ workerAccountId: preview });
    if (mode === 'adoption blocked')
      mock.seedPending({ adoptionBlocked: 'migrated-fqn' });
    if (mode === 'still creating after apply') mock.onApply(mock.seedPending);
    await expect(mock.reconcile()).rejects.toThrow();
    expect(mock.deploys).toHaveLength(
      mode === 'still creating after apply'
        ? 2
        : mode === 'foreign Worker during plan'
          ? 1
          : 0,
    );
  }
});

test('production delivery rejects unexpected or modified bindings after a valid deployment', async () => {
  const mock = productionDeliveryFixture();
  expect(await mock.reconcile()).toBe(true);
  const expected = mock.settings.bindings;
  for (const bindings of [
    [...expected, { type: 'secret_text', name: 'OTHER' }],
    [...expected, { type: 'r2_bucket', name: 'OTHER', bucket_name: 'private' }],
    expected.map((binding) =>
      binding.name === 'ALCHEMY_STAGE'
        ? { ...binding, type: 'secret_text' }
        : binding,
    ),
    expected.map((binding) =>
      binding.name === 'ALCHEMY_CLOUDFLARE_ACCOUNT_ID'
        ? { ...binding, text: preview }
        : binding,
    ),
    expected.map((binding) =>
      binding.name === 'NARRATION_BUCKET'
        ? { ...binding, bucket_name: 'another-bucket' }
        : binding,
    ),
  ]) {
    mock.settings.bindings = bindings;
    await expect(mock.reconcile()).rejects.toThrow('binding mismatch');
    expect(mock.deploys).toHaveLength(2);
  }
});

test('production delivery verifies an owned route still points to its original script', async () => {
  const mock = productionDeliveryFixture();
  expect(await mock.reconcile()).toBe(true);
  mock.liveRoutes[0].script = 'unrelated';
  await expect(mock.reconcile()).rejects.toThrow('collision');
  expect(mock.deploys).toHaveLength(2);
});

test('production delivery leaves existing recordings available when reconciliation is superseded', async () => {
  const mock = productionDeliveryFixture();
  expect(await mock.reconcile()).toBe(true);
  expect(mock.liveRoutes).toHaveLength(2);
  const attachments = mock.liveRoutes.map((route) => ({ ...route }));
  let revisionChecks = 0;
  expect(
    await mock.reconcile(async () => ++revisionChecks === 1),
  ).toBeUndefined();
  expect(mock.deploys.map((args) => args.includes('--dry-run'))).toEqual([
    true,
    false,
    true,
  ]);
  expect(mock.liveRoutes).toEqual(attachments);
});

test('production provisions narration routes outside the website dependency chain', () => {
  const workflow = readFileSync(
    new URL(
      '../../../.github/workflows/deploy-production.yml',
      import.meta.url,
    ),
    'utf8',
  );
  const reconciliation = workflow
    .split('\n  narration-storage:\n')[1]
    ?.split('\n  deploy:\n')[0];
  expect(reconciliation).toContain(`ref: \${{ github.workflow_sha }}`);
  expect(reconciliation).toContain(
    'github.event.workflow_run.head_repository.full_name == github.repository',
  );
  expect(reconciliation).toContain(
    'if [ "$NARRATION_STORAGE_KIND" = cache ]; then',
  );
  expect(reconciliation).toContain('reconcile production-delivery');
  const siteJob = workflow.split('\n  deploy:\n')[1];
  expect(siteJob).toContain('needs: platform');
  expect(siteJob).not.toContain('needs.narration-storage');
});

test('resumes only an exact pending bucket checkpoint with authenticated absence at both gates', async () => {
  const resumed = fixture('cache');
  resumed.seedCreating();
  await expect(
    inspectNarrationStorage(resumed.target, resumed.deps),
  ).rejects.toThrow('ownership state');
  const observed = await reconcileNarrationStorage(
    resumed.target,
    resumed.deps,
    async () => true,
  );
  expect(observed?.bucket).toBe(resumed.target.bucket);
  expect(
    resumed.commands
      .filter(({ args }) => args[0] === 'deploy')
      .map(({ args }) => args.includes('--dry-run')),
  ).toEqual([true, false]);

  for (const mode of [
    'present',
    'forbidden',
    'mismatch',
    'changed-during-plan',
  ]) {
    const blocked = fixture('cache');
    blocked.seedCreating();
    if (mode === 'present') blocked.collision();
    if (mode === 'forbidden') blocked.forbid();
    if (mode === 'mismatch')
      blocked.invalidState({
        status: 'creating',
        attr: undefined,
        props: { name: 'other' },
      });
    if (mode === 'changed-during-plan') blocked.onPlanCreateBucket();
    await expect(
      reconcileNarrationStorage(blocked.target, blocked.deps, async () => true),
    ).rejects.toThrow();
    expect(
      blocked.commands
        .filter(({ args }) => args[0] === 'deploy')
        .map(({ args }) => args.includes('--dry-run')),
    ).toEqual(mode === 'changed-during-plan' ? [true] : []);
  }
});

test('delivery lock rules cannot prevent the managed lifecycle from expiring objects on time', async () => {
  const mock = fixture('delivery');
  mock.seed();
  for (const condition of [
    { type: 'Indefinite' },
    { type: 'Age', maxAgeSeconds: 31 * 86400 },
    { type: 'Date', date: new Date(Date.now() + 86400 * 1000).toISOString() },
  ]) {
    mock.setLockRules([
      { id: 'hold-preview', prefix: 'pr-2/', enabled: true, condition },
    ]);
    await expect(
      inspectNarrationStorage(mock.target, mock.deps),
    ).rejects.toThrow(/hold-preview.*pr-2\//);
  }
  mock.setLockRules([
    { id: 'disabled', enabled: false, condition: { type: 'Indefinite' } },
    {
      id: 'short',
      enabled: true,
      condition: { type: 'Age', maxAgeSeconds: 30 * 86400 },
    },
    {
      id: 'past',
      enabled: true,
      condition: { type: 'Date', date: '2000-01-01T00:00:00Z' },
    },
  ]);
  await expect(
    inspectNarrationStorage(mock.target, mock.deps),
  ).resolves.toMatchObject({ origin: `https://${domain}` });
  for (const noRules of [undefined, null, []]) {
    mock.setLockRules(noRules);
    await expect(
      inspectNarrationStorage(mock.target, mock.deps),
    ).resolves.toMatchObject({ origin: `https://${domain}` });
  }
});

test('discovery rejects a failing public endpoint and keeps cache discovery private', async () => {
  const delivery = fixture('delivery');
  delivery.seed();
  delivery.badProbe();
  await expect(
    inspectNarrationStorage(delivery.target, delivery.deps),
  ).rejects.toThrow('public delivery probe failed');
  expect(
    delivery.requests.filter((url) => url.startsWith(`https://${domain}/`)),
  ).toHaveLength(1);

  const cache = fixture('cache');
  cache.seed();
  await expect(
    inspectNarrationStorage(cache.target, cache.deps),
  ).resolves.toMatchObject({ bucket: cache.target.bucket });
  expect(
    cache.requests.some(
      (url) => url.endsWith('/lock') || url.startsWith(`https://${domain}/`),
    ),
  ).toBe(false);
});
