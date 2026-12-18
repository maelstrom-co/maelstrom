import type { PlannerOutput, PlanningInput, Stage } from '@maelstrom-co/engine';
import { scriptedFetch, type Script } from '@maelstrom-co/planner-jev/_testing';
import {
  ChartRequestMessage,
  ChartRequestSchema,
  InstanceId,
  ok,
  SessionId,
  tilingLeafToken,
  VariantName,
  VesselId,
} from '@maelstrom-co/protocol';
import type { AnyTextAdapter } from '@tanstack/ai';
import { afterEach, describe, expect, it, vi } from 'vitest';

const llm = vi.hoisted(() => ({
  run: vi.fn<Stage<PlanningInput, PlannerOutput>>(),
}));
vi.mock('@maelstrom-co/planner-llm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@maelstrom-co/planner-llm')>()),
  clarifyingLlmPlanner: () => llm.run,
  llmPlanner: () => llm.run,
}));

import { ordersVessel } from '../shop/vessels/orders.vessel.def';
import { createKeepLayoutPlaygroundEngine } from './engine-config';

const ORDERS = InstanceId('orders-main');
const LLM_REPLY = 'Planned by the LLM.';
const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };

afterEach(() => llm.run.mockReset());

describe('the keep-layout playground engine', () => {
  it('answers a /shop request on the current layout with the shop reply', async () => {
    const { engine, calls } = build(pickAction('showMostRecentOrder'));

    const result = await engine.handle(message('show my latest order'));

    expect(calls).toHaveLength(1);
    expect(llm.run).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: true,
      value: {
        response: {
          userMessage: 'Here’s your latest order.',
          layout: { tree: ordersLayout().tree },
          executionPlan: [
            { instanceId: ORDERS, action: 'showMostRecentOrder' },
          ],
        },
      },
    });
  });

  it('hands a request it cannot keep on screen to the LLM planner', async () => {
    llm.run.mockImplementation(async (input) => replanned(input));
    const { engine } = build(() => ({
      choices: {},
      nouls: { screen: 1 },
    }));

    const result = await engine.handle(message('show me the cart'));

    expect(llm.run).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      ok: true,
      value: { response: { userMessage: LLM_REPLY } },
    });
  });

  it.each([
    ['the keep-layout planner', pickAction('showMostRecentOrder'), 0],
    [
      'the LLM planner',
      (() => ({ choices: {}, nouls: { screen: 1 } })) as Script,
      1,
    ],
  ])(
    'sends no reply under skipReply from %s',
    async (_name, script, llmCalls) => {
      llm.run.mockImplementation(async (input) =>
        replanned(input, input.request.skipReply !== true),
      );
      const { engine } = build(script);

      const result = await engine.handle(
        message('show my latest order', { skipReply: true }),
      );

      expect(llm.run).toHaveBeenCalledTimes(llmCalls);
      for (const [input] of llm.run.mock.calls) {
        expect(input.request.skipReply).toBe(true);
      }
      expect(result).toMatchObject({
        ok: true,
        value: { type: 'chart_response', response: {} },
      });
      const response =
        result.ok && result.value.type === 'chart_response'
          ? result.value.response
          : undefined;
      expect(response).toBeDefined();
      expect(response).not.toHaveProperty('userMessage');
    },
  );
});

function build(script: Script) {
  const transport = scriptedFetch(script);
  const engine = createKeepLayoutPlaygroundEngine({
    adapter: {} as AnyTextAdapter,
    logger: silentLogger,
    typesafe: { apiKey: 'test', model: 'jev-test', fetch: transport.fetch },
  });
  return { engine, calls: transport.calls };
}

function pickAction(action: string): Script {
  return (payload) => {
    const option = Object.entries(
      payload.questions.action?.criteria ?? {},
    ).find(([, text]) => text.includes(`: ${action}.`));
    if (!option) throw new Error(`no action option for ${action}`);
    return { choices: { action: option[0] } };
  };
}

function ordersLayout() {
  return {
    type: 'tiling' as const,
    tree: [tilingLeafToken(ORDERS)],
    instances: [
      {
        instanceId: ORDERS,
        vesselId: VesselId('orders'),
        variant: VariantName('list'),
      },
    ],
  };
}

function message(intent: string, options: { skipReply?: boolean } = {}) {
  const layout = ordersLayout();
  return ChartRequestMessage({
    sessionId: SessionId('keep-layout-engine'),
    request: ChartRequestSchema.parse({
      type: 'chart_request',
      vessels: [ordersVessel],
      instances: layout.instances,
      layout,
      ...options,
      context: {
        updateReasons: [{ type: 'user_intent', intent }],
        chartDimensions: { columns: 12, rows: 8 },
        layoutMode: 'tiling',
      },
    }),
  });
}

function replanned(input: PlanningInput, withReply = true) {
  if (input.request.layout.type !== 'tiling')
    throw new Error('Expected tiling');
  return ok({
    type: 'plan' as const,
    ...(withReply ? { userMessage: LLM_REPLY } : {}),
    rationale: 'replanned',
    layout: input.request.layout,
    executionPlan: [],
  });
}
