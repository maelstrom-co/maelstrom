import { expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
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
    const temp = await mkdtemp(
      join(root, 'apps/agui-demo/dist/', 'agui-consumer-'),
    );
    const entry = join(temp, 'consumer.mts');
    try {
      await Bun.write(
        entry,
        `
import { strict as assert } from 'node:assert';
import { AguiWorkspaceClient, AguiWebSocketConnector, WorkspaceError, createFrontendToolHandler } from '@maelstrom-co/agui';
import { AguiWebSocketConnector as BrowserConnector, createFrontendToolHandler as browserHandler } from '@maelstrom-co/agui/browser';
import { applyWorkspaceDescriptor, parseFrontendCall, FrontendResultSchema, sameCorrelation, workspaceRun, readWorkspaceRun, WORKSPACE_RUN } from '@maelstrom-co/agui-protocol';
import { AguiWorkspaceSession, rejectWorkspaceRun } from '@maelstrom-co/agui-server';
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
const message = await apply(call);
assert.equal(message.role, 'tool');
assert.equal(FrontendResultSchema.parse(JSON.parse(String(message.content))).toolCallId, 'c');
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
