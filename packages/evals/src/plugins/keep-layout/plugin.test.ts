import { describe, expect, test } from 'bun:test';

import {
  createEngine,
  type PlannerCandidate,
  type PlanningInput,
  type Retryable,
  type Stage,
} from '@maelstrom-co/engine';
import type { JevCall } from '@maelstrom-co/planner-jev/_internal';
import { scriptedFetch, TEST_MODEL } from '@maelstrom-co/planner-jev/_testing';
import {
  ChartRequestMessage,
  isOk,
  ok,
  SessionId,
  type TilingLayout,
} from '@maelstrom-co/protocol';

import { pluginProblems, resolveArms } from '../../core/arms.js';
import { createRecorder } from '../../core/instrument.js';
import { unmappedPhases } from '../../core/run.js';
import { scenarios } from '../../core/scenarios.js';
import { evalPlugins } from '../index.js';
import { shopChartRequest } from './fixtures/shop-charts.js';
import { loadShopVessels } from './fixtures/shop-vessels.js';
import {
  KEEP_LAYOUT_ARM,
  KEEP_LAYOUT_STAGE,
  keepLayoutPlugin,
  keepLayoutPluginWith,
} from './plugin.js';

const silent = { debug() {}, info() {}, warn() {}, error() {} };

describe('the keep-layout plugin', () => {
  test('is registered with one consistent, non-default arm', () => {
    expect(evalPlugins).toContain(keepLayoutPlugin);
    expect(pluginProblems(keepLayoutPlugin)).toEqual([]);
    expect(keepLayoutPlugin.defaultArms).toBeUndefined();
    const [registered] = resolveArms(evalPlugins, [KEEP_LAYOUT_ARM]);
    expect(registered?.plugin).toBe(keepLayoutPlugin);
    expect(registered?.arm.requiredEnv).toEqual([
      'OPENAI_API_KEY',
      'TYPESAFE_API_KEY',
      'JEV_MODEL',
    ]);
  });

  test('maps every scenario deferral phase to the recorded tier stage', () => {
    expect(keepLayoutPlugin.stageOrder).toEqual([KEEP_LAYOUT_STAGE]);
    expect(
      unmappedPhases(resolveArms(evalPlugins, [KEEP_LAYOUT_ARM]), scenarios),
    ).toEqual([]);
  });

  test('hands a deferred intent to the fallback planner through the composed arm', async () => {
    const vessels = await loadShopVessels();
    const { fetch, calls } = scriptedFetch(() => ({
      choices: {},
      nouls: { screen: 1 },
    }));
    const reported: JevCall[] = [];
    const fallbackCalls: string[] = [];
    const fallback: Stage<Retryable<PlanningInput>, PlannerCandidate> = async (
      input,
    ) => {
      fallbackCalls.push(input.messageId);
      const layout = input.request.layout as TilingLayout;
      return ok({
        type: 'plan',
        userMessage: 'Fallback planner.',
        rationale: 'test fallback',
        executionPlan: [],
        layout: { tree: layout.tree, instances: layout.instances },
      } as unknown as PlannerCandidate);
    };
    const [registered] = resolveArms(
      [
        keepLayoutPluginWith({
          typesafe: { apiKey: 'typesafe-test-key', model: TEST_MODEL, fetch },
        }),
      ],
      [KEEP_LAYOUT_ARM],
    );
    const planner = registered!.arm.build({
      adapter: () => {
        throw new Error('the keep-layout arm needs no text adapter');
      },
      fallback,
      onCall: (call) => reported.push(call as JevCall),
    });
    const recorder = createRecorder();
    const engine = createEngine({
      planner,
      retry: false,
      logger: silent,
      instrument: recorder.instrument,
    });

    const result = await engine.handle(
      ChartRequestMessage({
        sessionId: SessionId('keep-layout-plugin'),
        request: shopChartRequest(
          { chart: 'full', intent: 'Hide the checkout' },
          vessels,
        ),
      }),
    );

    expect(isOk(result)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(reported).toHaveLength(1);
    expect(fallbackCalls).toHaveLength(1);
    expect(
      recorder.stages.map(({ stage, outcome, reason }) => ({
        stage,
        outcome,
        reason,
      })),
    ).toEqual([
      {
        stage: KEEP_LAYOUT_STAGE,
        outcome: 'deferred',
        reason: `${KEEP_LAYOUT_STAGE}/screen_must_change`,
      },
    ]);
  });
});
