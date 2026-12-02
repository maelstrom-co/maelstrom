import { expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import {
  actionDigest,
  MAX_WORKSPACE_FRAME_BYTES,
  readWorkspaceRun,
  WORKSPACE_RUN,
  workspaceRun,
} from '@maelstrom-co/agui-protocol';

it('rejects a multibyte ingress frame above the encoded byte budget', () => {
  const input = workspaceRun('session', {
    kind: 'applied',
    sequence: 1,
    application: {
      correlation: {
        threadId: 'session',
        runId: 'plan',
        requestId: 'request',
        callId: 'call',
        revision: 0,
      },
      status: 'applied',
      actions: [
        { instanceId: '界'.repeat(400_000), action: 'write', succeeded: true },
      ],
      chart: {
        instances: [],
        layout: null,
        layoutMode: 'tiling',
        chartDimensions: { columns: 12, rows: 8 },
      },
    },
  });
  const wire = JSON.stringify({ type: WORKSPACE_RUN, input });
  expect(wire.length).toBeLessThan(MAX_WORKSPACE_FRAME_BYTES);
  expect(new TextEncoder().encode(wire).byteLength).toBeGreaterThan(
    MAX_WORKSPACE_FRAME_BYTES,
  );
  expect(readWorkspaceRun(wire) === undefined).toBe(true);
});

it('preserves exact Unicode identity and multiplicity when action execution changes order', async () => {
  const a = { instanceId: 'é', action: 'increment' };
  const b = { instanceId: 'e\u0301', action: 'increment' };
  expect(await actionDigest([a, b, a])).toBe(await actionDigest([a, a, b]));
  expect(await actionDigest([a, b, a])).not.toBe(await actionDigest([a, b]));
  expect(await actionDigest([a])).not.toBe(await actionDigest([b]));
});

it.skipIf(process.env.MAELSTROM_BUILT_CONSUMER !== '1')(
  'build artifacts support a normal external TypeScript and Node import',
  async () => {
    const root = resolve(import.meta.dirname, '../../..');
    const temp = await mkdtemp(join(root, 'packages/.agui-consumer-'));
    const entry = join(temp, 'consumer.mts');
    try {
      const scope = join(temp, 'node_modules/@maelstrom-co');
      const aguiScope = join(temp, 'node_modules/@ag-ui');
      await mkdir(scope, { recursive: true });
      await mkdir(aguiScope, { recursive: true });
      for (const name of ['agui', 'agui-protocol', 'agui-server'])
        await symlink(join(root, 'packages', name), join(scope, name), 'dir');
      await symlink(
        join(root, 'packages/agui/node_modules/@ag-ui/core'),
        join(aguiScope, 'core'),
        'dir',
      );

      const readme = await Bun.file(
        join(root, 'packages/agui/README.md'),
      ).text();
      const example = readme.match(
        /```ts title="workspace-view-host\.ts"\n([\s\S]*?)\n```/,
      )?.[1];
      if (!example)
        throw new Error(
          'Missing workspace-view-host.ts in the package README.',
        );
      await Bun.write(join(temp, 'workspace-view-host.mts'), example);
      await Bun.write(
        entry,
        `
import { strict as assert } from 'node:assert';
import { AguiWorkspaceClient, AguiWebSocketConnector, WorkspaceError, createFrontendToolHandler, FrontendToolCapacityError } from '@maelstrom-co/agui';
import { AguiWebSocketConnector as BrowserConnector, createFrontendToolHandler as browserHandler } from '@maelstrom-co/agui/browser';
import { applyWorkspaceDescriptor, parseFrontendCall, FrontendResultSchema, sameCorrelation, workspaceRun, readWorkspaceRun, WORKSPACE_RUN } from '@maelstrom-co/agui-protocol';
import { AguiWorkspaceSession, rejectWorkspaceRun } from '@maelstrom-co/agui-server';
import { createWorkspaceViewHost } from './workspace-view-host.mjs';
assert.equal(AguiWebSocketConnector, BrowserConnector);
assert.equal(createFrontendToolHandler, browserHandler);
for (const fn of [AguiWorkspaceClient, WorkspaceError, sameCorrelation, workspaceRun, readWorkspaceRun, AguiWorkspaceSession, rejectWorkspaceRun]) assert.equal(typeof fn, 'function');
assert.equal(typeof WORKSPACE_RUN, 'string');
const tool = applyWorkspaceDescriptor();
const call = parseFrontendCall({ threadId: 't', runId: 'r', toolCallId: 'c' }, {
  id: 'c', type: 'function', function: { name: tool.name, arguments: '{"intent":"Show a view","expectedMutation":null}' },
});
const apply = createFrontendToolHandler('t', new AbortController().signal, async () => ({
  status: 'applied', requestId: 'p', effect: 'view', screen: [],
}));
assert.equal(apply.remainingCapacity, 200);
const message = await apply(call);
assert.equal(message.role, 'tool');
assert.equal(FrontendResultSchema.parse(JSON.parse(String(message.content))).toolCallId, 'c');
assert.equal(apply.remainingCapacity, 199);
for (let index = 0; index < 199; index++) {
  const id = String(index);
  await apply(parseFrontendCall({ ...call.scope, toolCallId: id }, { ...call.call, id }));
}
await assert.rejects(apply(parseFrontendCall({ ...call.scope, toolCallId: 'overflow' }, { ...call.call, id: 'overflow' })), FrontendToolCapacityError);

let releaseFirst!: () => void;
let firstEntered!: () => void;
const firstActive = new Promise<void>((resolve) => { firstEntered = resolve; });
const firstRelease = new Promise<void>((resolve) => { releaseFirst = resolve; });
const bindings: { threadId: string; signal: AbortSignal; calls: number; submissions: number; results: number }[] = [];
const host = createWorkspaceViewHost((threadId, signal) => {
  const binding = { threadId, signal, calls: 0, submissions: 0, results: 0 };
  bindings.push(binding);
  return {
    async submit(input) {
      binding.submissions++;
      assert.equal(input.threadId, threadId);
      const identity = { threadId, runId: input.runId };
      const events: unknown[] = [{ ...identity, type: 'RUN_STARTED', parentRunId: input.parentRunId }];
      const previous = input.messages.at(-1);
      if (previous?.role === 'tool') {
        binding.results++;
        const receipt = FrontendResultSchema.parse(JSON.parse(String(previous.content)));
        assert.equal(receipt.status, 'applied');
        assert.equal(receipt.threadId, threadId);
        assert.equal(receipt.runId, input.parentRunId);
        assert.equal(receipt.toolCallId, 'view-' + binding.calls);
      }
      if (previous?.role !== 'tool' || binding.calls === 200) {
        const toolCallId = 'view-' + (binding.calls + 1);
        events.push(
          { type: 'TOOL_CALL_START', toolCallId, toolCallName: tool.name },
          { type: 'TOOL_CALL_ARGS', toolCallId, delta: call.call.function.arguments },
          { type: 'TOOL_CALL_END', toolCallId },
        );
      }
      events.push({ ...identity, type: 'RUN_FINISHED' });
      return new Response(events.map((event) => 'data: ' + JSON.stringify(event) + '\\n\\n').join(''), {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
    async settle() {
      binding.calls++;
      if (bindings.length === 1 && binding.calls === 1) {
        firstEntered();
        await firstRelease;
      }
      return { status: 'applied', requestId: 'p', effect: 'view', screen: [] };
    },
  };
});
const first = host.run('Show a view');
await firstActive;
assert.throws(() => host.rotate(), /active run/);
assert.equal(bindings[0].signal.aborted, false);
releaseFirst();
assert.equal((await first).status, 'completed');
for (let index = 0; index < 198; index++) assert.equal((await host.run('Show a view')).status, 'completed');
assert.equal((await host.run('Show a view')).status, 'capacity_exhausted');
assert.equal((await host.run('Show another view')).status, 'capacity_exhausted');
assert.equal(bindings[0].calls, 200);
assert.equal(bindings[0].results, 200);
assert.equal(bindings[0].submissions, 400);
host.rotate();
assert.equal(bindings[0].signal.aborted, true);
assert.notEqual(bindings[0].threadId, bindings[1].threadId);
assert.equal((await host.run('Show a view')).status, 'completed');
assert.equal(bindings[1].calls, 1);
host.close();
assert.equal(bindings[1].signal.aborted, true);
`,
      );
      const compile = Bun.spawnSync({
        cmd: [
          process.execPath,
          resolve(root, 'node_modules/typescript/bin/tsc'),
          '--ignoreConfig',
          '--strict',
          '--skipLibCheck',
          '--target',
          'es2022',
          '--module',
          'nodenext',
          '--types',
          'node',
          '--outDir',
          temp,
          entry,
        ],
        cwd: root,
      });
      expect({
        code: compile.exitCode,
        output: compile.stdout.toString() + compile.stderr.toString(),
      }).toEqual({
        code: 0,
        output: '',
      });
      const run = Bun.spawnSync(['node', join(temp, 'consumer.mjs')], {
        cwd: root,
      });
      expect({
        code: run.exitCode,
        output: run.stdout.toString() + run.stderr.toString(),
      }).toEqual({
        code: 0,
        output: '',
      });
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  },
);
