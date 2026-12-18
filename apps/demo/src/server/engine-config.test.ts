import type { AgentConfig, EngineConfig } from '@maelstrom-co/engine';
import type { AnyTextAdapter } from '@tanstack/ai';
import { afterEach, describe, expect, it, vi } from 'vitest';

const createEngineMock = vi.hoisted(() =>
  vi.fn((_config: EngineConfig) => ({})),
);
const plannerMocks = vi.hoisted(() => ({
  llmPlanner: vi.fn(() => () => undefined),
  clarifyingLlmPlanner: vi.fn(() => () => undefined),
}));

vi.mock('@maelstrom-co/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@maelstrom-co/engine')>()),
  createEngine: createEngineMock,
}));

vi.mock('@maelstrom-co/planner-llm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@maelstrom-co/planner-llm')>()),
  ...plannerMocks,
}));

import { validateLivePlan } from '../talking-points/live-plan';
import {
  createDemoAgentConfig,
  createJevPlaygroundEngine,
  createKeepLayoutPlaygroundEngine,
  createPlaygroundEngine,
} from './engine-config';
import { createDemoOpenaiChat } from './engine-model';

describe('createDemoAgentConfig', () => {
  it('registers the read-only latest-order and product-search Server Tools', () => {
    const adapter = { name: 'stub-adapter' } as unknown as AnyTextAdapter;

    const config = createDemoAgentConfig(adapter);

    expect(config.model).toBe(adapter);
    expect(config.instructions).toMatch(/pet shop/);
    expect(config.instructions).toContain('change_screen');
    expect(config.instructions).toMatch(
      /goal that itself contains the exact values/,
    );
    expect(config.instructions).toMatch(/same values in referents/);
    expect(config.instructions).toMatch(/wait for its result/);
    expect(config.instructions).toMatch(/only when the result is applied/);
    expect(config.instructions).toMatch(
      /needs clarification, ask the user .* in plain text/,
    );
    expect(config.instructions).not.toContain('Screen change queued');
    expect(config.instructions).not.toMatch(
      /offered to the screen automatically/,
    );
    expect(config.budgets).toBeUndefined();
    expect(config.tools).toHaveLength(2);
    expect(config.tools?.[0]).toMatchObject({
      name: 'latest_order',
      locus: 'server',
      sideEffect: 'read_only',
    });
    expect(config.tools?.[1]).toMatchObject({
      name: 'search_products',
      locus: 'server',
      sideEffect: 'read_only',
    });
  });
});

describe('playground engines and the agent slot', () => {
  const adapter = createDemoOpenaiChat('sk-test-key');
  const typesafe = { apiKey: 'ts-test-key', model: 'jev-test' };
  const agent: AgentConfig = createDemoAgentConfig(adapter);

  afterEach(() => {
    createEngineMock.mockClear();
    plannerMocks.llmPlanner.mockClear();
    plannerMocks.clarifyingLlmPlanner.mockClear();
  });

  const builders = {
    createPlaygroundEngine: (agentOption?: AgentConfig) =>
      createPlaygroundEngine({
        adapter,
        ...(agentOption ? { agent: agentOption } : {}),
      }),
    createJevPlaygroundEngine: (agentOption?: AgentConfig) =>
      createJevPlaygroundEngine({
        adapter,
        typesafe,
        ...(agentOption ? { agent: agentOption } : {}),
      }),
    createKeepLayoutPlaygroundEngine: (agentOption?: AgentConfig) =>
      createKeepLayoutPlaygroundEngine({
        adapter,
        typesafe,
        ...(agentOption ? { agent: agentOption } : {}),
      }),
  };

  for (const [name, build] of Object.entries(builders)) {
    it(`${name} installs the same live policy for every chart request`, () => {
      build();
      expect(createEngineMock.mock.calls[0]?.[0].validatePlan).toBe(
        validateLivePlan,
      );
    });
    it(`${name} passes the exact agent reference to createEngine`, () => {
      build(agent);

      expect(createEngineMock.mock.calls[0]?.[0].agent).toBe(agent);
    });

    it(`${name} leaves the agent key out when the option is omitted`, () => {
      build();

      expect(createEngineMock.mock.calls[0]?.[0]).not.toHaveProperty('agent');
    });
  }

  it('createPlaygroundEngine plans with the skipReply-aware planner', () => {
    builders.createPlaygroundEngine();

    expect(plannerMocks.clarifyingLlmPlanner).toHaveBeenCalledTimes(1);
    expect(plannerMocks.llmPlanner).not.toHaveBeenCalled();
  });

  it('createJevPlaygroundEngine keeps the reply-always planner as its fallback', () => {
    builders.createJevPlaygroundEngine();

    expect(plannerMocks.llmPlanner).toHaveBeenCalledTimes(1);
    expect(plannerMocks.clarifyingLlmPlanner).not.toHaveBeenCalled();
  });

  it('createKeepLayoutPlaygroundEngine hands off to the skipReply-aware planner with engine retry off', () => {
    builders.createKeepLayoutPlaygroundEngine();

    expect(plannerMocks.clarifyingLlmPlanner).toHaveBeenCalledTimes(1);
    expect(plannerMocks.llmPlanner).not.toHaveBeenCalled();
    const config = createEngineMock.mock.calls[0]?.[0];
    expect(config?.retry).toBe(false);
    expect(typeof config?.planner).toBe('function');
  });
});
