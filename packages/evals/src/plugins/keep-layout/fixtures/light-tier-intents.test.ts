import { beforeAll, describe, expect, test } from 'bun:test';

import { KEEP_LAYOUT_DEFERRAL_CODES } from '@maelstrom-co/planner-jev';
import type { VesselDefinition } from '@maelstrom-co/protocol';

import type { IdealStep, KeepLayoutCase } from '../keep-layout-case.js';
import { LIGHT_TIER_INTENTS } from './light-tier-intents.js';
import { SHOP_CHARTS, shopChartRequest } from './shop-charts.js';
import { loadShopVessels } from './shop-vessels.js';

let vessels: readonly VesselDefinition[];

beforeAll(async () => {
  vessels = await loadShopVessels();
});

describe('the /shop Vessels', () => {
  test('load from the demo with the published order and cart options', () => {
    expect(vessels.map((vessel) => vessel.id)).toEqual([
      'orders',
      'catalog',
      'cart',
      'checkout',
    ]);
    const orderId = vessels[0]?.variants.list?.actions
      .find((action) => action.name === 'showOrderDetails')
      ?.parameters?.find((parameter) => parameter.name === 'orderId');
    expect(orderId?.enum).toContain('ORD-10388');
  });
});

describe('LIGHT_TIER_INTENTS', () => {
  test('holds the 30 prototype intents with unique ids', () => {
    expect(LIGHT_TIER_INTENTS).toHaveLength(30);
    expect(new Set(LIGHT_TIER_INTENTS.map((entry) => entry.id)).size).toBe(30);
  });

  test('every starting screen names an existing Variant of each Vessel', () => {
    for (const [name, chart] of Object.entries(SHOP_CHARTS))
      for (const [vesselId, variant] of Object.entries(chart.variants))
        expect(
          vesselOf(vesselId).variants[variant],
          `${name}: ${vesselId} has no ${variant}`,
        ).toBeDefined();
  });

  test.each(LIGHT_TIER_INTENTS.map((entry) => [entry.id, entry]))(
    '%s builds a valid Chart request',
    (_id, entry) => {
      expect(() => shopChartRequest(entry, vessels)).not.toThrow();
    },
  );

  test.each(LIGHT_TIER_INTENTS.map((entry) => [entry.id, entry]))(
    '%s expects only Actions offered where they run',
    (_id, entry) => {
      const sequences =
        entry.expect.outcome === 'light' ? entry.expect.sequences : [];
      for (const sequence of sequences)
        expect(sequenceProblems(entry, sequence)).toEqual([]);
      if (entry.ideal?.kind === 'steps')
        expect(sequenceProblems(entry, entry.ideal.steps)).toEqual([]);
    },
  );

  test('every hand-off names known codes and says how the scripted mode answers', () => {
    for (const entry of LIGHT_TIER_INTENTS) {
      if (entry.expect.outcome !== 'handoff') continue;
      expect(entry.ideal, entry.id).toBeDefined();
      if (entry.expect.codes !== 'any')
        for (const code of entry.expect.codes)
          expect(KEEP_LAYOUT_DEFERRAL_CODES).toContain(code);
    }
  });

  test('covers view and side-effect intents', () => {
    const sideEffects = LIGHT_TIER_INTENTS.filter(
      (entry) => entry.effect === 'side_effect',
    );
    expect(sideEffects.length).toBeGreaterThan(0);
    expect(sideEffects.length).toBeLessThan(LIGHT_TIER_INTENTS.length);
  });
});

function vesselOf(vesselId: string): VesselDefinition {
  const vessel = vessels.find((candidate) => candidate.id === vesselId);
  if (!vessel) throw new Error(`no /shop Vessel ${vesselId}`);
  return vessel;
}

function sequenceProblems(
  entry: KeepLayoutCase,
  steps: readonly IdealStep[],
): string[] {
  const chart = SHOP_CHARTS[entry.chart];
  const variants = new Map<string, string>(Object.entries(chart.variants));
  const problems: string[] = [];
  for (const step of steps) {
    const vesselId = step.instanceId.replace(/-main$/, '');
    if (!chart.tree.includes(`ID:${step.instanceId}`))
      problems.push(`${step.instanceId} is not visible`);
    const variant = variants.get(vesselId) ?? '';
    const action = vesselOf(vesselId).variants[variant]?.actions.find(
      (candidate) => candidate.name === step.action,
    );
    if (!action) {
      problems.push(`${step.action} is not offered at ${vesselId}.${variant}`);
      continue;
    }
    const declared = action.parameters ?? [];
    for (const [name, value] of Object.entries(step.params ?? {})) {
      const parameter = declared.find((candidate) => candidate.name === name);
      if (!parameter) problems.push(`${step.action} has no parameter ${name}`);
      else if (
        parameter.enum &&
        typeof value !== 'object' &&
        !parameter.enum.includes(value as string)
      )
        problems.push(`${name}=${String(value)} is not a listed value`);
    }
    for (const parameter of declared)
      if (
        parameter.required !== false &&
        !Object.hasOwn(step.params ?? {}, parameter.name)
      )
        problems.push(`${step.action} misses required ${parameter.name}`);
    if (action.transitionsTo) variants.set(vesselId, action.transitionsTo);
  }
  return problems;
}
