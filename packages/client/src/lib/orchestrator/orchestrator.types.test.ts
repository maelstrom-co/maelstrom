import { describe, expect, it } from 'bun:test';

import type {
  ChartManagerEvents,
  ResolvedOrchestratorOptions,
} from '@maelstrom-co/client';
import { SessionId } from '@maelstrom-co/protocol';

import { createMockConnector } from '../../../test-utils/connector-mocks.js';
import { Orchestrator } from './orchestrator.js';
import { resolveOrchestratorOptions } from './orchestrator.types.js';

it('keeps the legacy public dimensions_changed payload constructible', () => {
  const previous = { columns: 12, rows: 8 };
  const current = { columns: 10, rows: 6 };
  const recorded: ChartManagerEvents['dimensions_changed'] = {
    previous,
    current,
    timestamp: 100,
    resize: { type: 'chart_resize', previous, current },
  };
  expect(recorded.resize.current).toEqual(current);
});

describe('application acknowledgment timeout', () => {
  it('keeps the preexisting resolved options shape constructible and resolves a required deadline', async () => {
    const options: ResolvedOrchestratorOptions = {
      sessionId: SessionId('existing-consumer'),
      layoutMode: 'tiling',
      debug: false,
      debounceDelayMs: 300,
      maxWaitMs: 1000,
      readyTimeoutMs: 500,
      agentRunStaleTimeoutMs: 150_000,
      connection: {
        maxRetries: 5,
        initialDelayMs: 1000,
        maxDelayMs: 30_000,
        backoffMultiplier: 2,
        circuitBreakerTimeoutMs: 60_000,
        stabilityThresholdMs: 5000,
      },
    };
    class ExistingClient extends Orchestrator {
      override getConfig(): ResolvedOrchestratorOptions {
        return options;
      }
    }
    const existing = new ExistingClient(createMockConnector(), options);
    const client = new Orchestrator(createMockConnector(), options);
    const configured = new Orchestrator(createMockConnector(), {
      applicationAcknowledgmentTimeoutMs: 25.5,
    });
    try {
      const resolved: number = resolveOrchestratorOptions({
        applicationAcknowledgmentTimeoutMs: 25.5,
      }).applicationAcknowledgmentTimeoutMs;
      expect(existing.getConfig()).toBe(options);
      expect(client.getConfig().applicationAcknowledgmentTimeoutMs).toBe(
        60_000,
      );
      expect(configured.getConfig().applicationAcknowledgmentTimeoutMs).toBe(
        25.5,
      );
      expect(resolved).toBe(25.5);
    } finally {
      await client.dispose();
      await existing.dispose();
      await configured.dispose();
    }
  });

  it('accepts the largest timer delay and rejects the next integer', () => {
    expect(
      resolveOrchestratorOptions({
        applicationAcknowledgmentTimeoutMs: 2_147_483_647,
      }).applicationAcknowledgmentTimeoutMs,
    ).toBe(2_147_483_647);
    expect(() =>
      resolveOrchestratorOptions({
        applicationAcknowledgmentTimeoutMs: 2_147_483_648,
      }),
    ).toThrow(/applicationAcknowledgmentTimeoutMs/);
  });
});

describe('resolveOrchestratorOptions agentRunStaleTimeoutMs', () => {
  it('defaults to 150000', () => {
    expect(resolveOrchestratorOptions().agentRunStaleTimeoutMs).toBe(150_000);
  });

  it('keeps an explicit value', () => {
    expect(
      resolveOrchestratorOptions({ agentRunStaleTimeoutMs: 5000 })
        .agentRunStaleTimeoutMs,
    ).toBe(5000);
  });

  it('keeps Infinity to disable the safety net', () => {
    expect(
      resolveOrchestratorOptions({ agentRunStaleTimeoutMs: Infinity })
        .agentRunStaleTimeoutMs,
    ).toBe(Infinity);
  });

  it('accepts the largest timer delay', () => {
    expect(
      resolveOrchestratorOptions({ agentRunStaleTimeoutMs: 2_147_483_647 })
        .agentRunStaleTimeoutMs,
    ).toBe(2_147_483_647);
  });

  it.each([2_147_483_648, 3e9])(
    'rejects %p beyond the timer limit and says Infinity disables',
    (value) => {
      expect(() =>
        resolveOrchestratorOptions({ agentRunStaleTimeoutMs: value }),
      ).toThrow(/agentRunStaleTimeoutMs.*2147483647.*Infinity/);
    },
  );

  it.each([0, -1, Number.NaN])('throws naming the option for %p', (value) => {
    expect(() =>
      resolveOrchestratorOptions({ agentRunStaleTimeoutMs: value }),
    ).toThrow(/agentRunStaleTimeoutMs/);
  });

  it('throws at Orchestrator construction', () => {
    expect(
      () =>
        new Orchestrator(createMockConnector(), { agentRunStaleTimeoutMs: 0 }),
    ).toThrow(/agentRunStaleTimeoutMs/);
  });
});
