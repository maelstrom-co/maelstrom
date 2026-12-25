/**
 * Integration tests: useVessel + useActions working together.
 *
 * These tests verify the full round-trip:
 * - Engine response populates vessel instance
 * - useVessel returns typed props
 * - useActions registers runner
 * - Engine-initiated action fires runner handler
 * - User-initiated executeAction triggers the client store transition AND fires runner
 */
import { afterEach, describe, expect, it, mock } from 'bun:test';

import type { ActionRunner, VesselInstance } from '@maelstrom-co/client';
import type { MaelstromResponse } from '@maelstrom-co/protocol';
import {
  ActionName,
  defineVessel,
  InstanceId,
  type MessageId,
  ok,
  VariantName,
  VesselId,
} from '@maelstrom-co/protocol';
import { act, cleanup, render } from '@testing-library/react';

import { assertDefined } from './__tests__/assert-defined.js';
import { createMockConnector } from './__tests__/mock-connector.js';
import { createMaelstrom } from './create-maelstrom.js';
import { vessel } from './vessel.js';

const orderVessel = defineVessel({
  id: 'orders',
  name: 'Orders',
  description: 'Order management',
  defaultVariant: 'list',
  variants: {
    list: {
      props: { view: 'list' as const },
      minSize: { width: 2, height: 2 },
      actions: [
        {
          name: 'viewDetail',
          description: 'View detail',
          transitionsTo: 'detail',
          parameters: [
            {
              name: 'orderId',
              type: 'string' as const,
              description: 'Order ID',
              required: true as const,
            },
          ],
        },
      ],
    },
    detail: {
      props: { view: 'detail' as const, orderId: '' },
      minSize: { width: 3, height: 3 },
      actions: [
        {
          name: 'close',
          description: 'Close',
          transitionsTo: 'list',
          effect: 'none',
        },
      ],
    },
  },
});

const entry = vessel(orderVessel, () => null);

afterEach(() => cleanup());

function makeResponse(
  requestId: MessageId,
  instances: VesselInstance[],
  executionPlan: Array<{
    instanceId: string;
    action: string;
    params?: Record<string, unknown>;
  }> = [],
): MaelstromResponse {
  return {
    type: 'maelstrom_response',
    requestId,
    userMessage: '',
    rationale: '',
    executionPlan: executionPlan.map((e) => ({
      instanceId: InstanceId(e.instanceId),
      action: ActionName(e.action),
      ...(e.params && { params: e.params }),
    })),
    layout: {
      type: 'tiling',
      tree: [],
      instances: instances.map((i) => ({
        instanceId: InstanceId(i.instanceId),
        vesselId: i.vesselId,
        variant: i.variant,
      })),
    },
  };
}

const baseInstance: VesselInstance = {
  instanceId: InstanceId('inst-1'),
  vesselId: VesselId('orders'),
  variant: VariantName('list'),
  position: { column: 0, row: 0 },
  size: { width: 2, height: 2 },
};

describe('useVessel + useActions integration', () => {
  it('engine-initiated action fires registered runner with correct params', async () => {
    const viewDetailHandler = mock((_params: { orderId: string }) =>
      ok(undefined),
    );
    const runner: ActionRunner<typeof orderVessel> = {
      viewDetail: viewDetailHandler,
    };
    const m = createMaelstrom({ vessels: [entry] });

    let callCount = 0;
    const connector = createMockConnector({
      process: async ({ id }) => {
        callCount++;
        if (callCount === 1) return makeResponse(id, [baseInstance]);
        return makeResponse(
          id,
          [baseInstance],
          [
            {
              instanceId: 'inst-1',
              action: 'viewDetail',
              params: { orderId: 'order-99' },
            },
          ],
        );
      },
    });

    let state: { processIntent: (i: string) => Promise<void> } | undefined;
    let props: ReturnType<typeof m.useVessel<'orders'>> | undefined;

    function App() {
      state = m.useMaelstrom();
      props = m.useVessel('orders', 'inst-1');
      m.useActions('orders', 'inst-1', runner);
      return null;
    }

    await act(async () => {
      render(
        <m.Provider connector={connector}>
          <App />
        </m.Provider>,
      );
    });

    assertDefined(state);
    const stateAfterMount = state;
    await act(async () => {
      await stateAfterMount.processIntent('show orders');
    });

    expect(props).not.toBeNull();
    assertDefined(props);
    expect(props.variantProps.variant).toBe('list');

    assertDefined(state);
    const stateAfterList = state;
    await act(async () => {
      await stateAfterList.processIntent('view order 99');
    });

    expect(viewDetailHandler).toHaveBeenCalledTimes(1);
    expect(viewDetailHandler).toHaveBeenCalledWith({ orderId: 'order-99' });
  });

  it('user-initiated executeAction triggers the client transition and fires registered runner', async () => {
    const viewDetailHandler = mock((_params: { orderId: string }) =>
      ok(undefined),
    );
    const runner: ActionRunner<typeof orderVessel> = {
      viewDetail: viewDetailHandler,
    };
    const m = createMaelstrom({ vessels: [entry] });

    const connector = createMockConnector({
      process: async ({ id }) => makeResponse(id, [baseInstance]),
    });

    let state: { processIntent: (i: string) => Promise<void> } | undefined;
    let props: ReturnType<typeof m.useVessel<'orders'>> | undefined;

    function App() {
      state = m.useMaelstrom();
      props = m.useVessel('orders', 'inst-1');
      m.useActions('orders', 'inst-1', runner);
      return null;
    }

    await act(async () => {
      render(
        <m.Provider connector={connector}>
          <App />
        </m.Provider>,
      );
    });

    assertDefined(state);
    const stateAfterMount = state;
    await act(async () => {
      await stateAfterMount.processIntent('show orders');
    });

    assertDefined(props);
    expect(props.variantProps.variant).toBe('list');

    // User calls executeAction — client applies the store transition synchronously
    // ActionManager also notified (runner fires)
    assertDefined(props);
    const propsAfterList = props;
    await act(async () => {
      propsAfterList.executeAction('viewDetail', { orderId: 'order-1' });
    });

    assertDefined(props);
    expect(props.variantProps.variant).toBe('detail');
    expect(viewDetailHandler).toHaveBeenCalledTimes(1);
    expect(viewDetailHandler).toHaveBeenCalledWith({ orderId: 'order-1' });
  });
});

// `showDetails` only switches the view. `selectItem` lives on `detail`, so an
// Engine plan reaches it only after `showDetails` has moved the Instance.
const inboxVessel = defineVessel({
  id: 'inbox',
  name: 'Inbox',
  description: 'Items with a list and a detail view',
  defaultVariant: 'list',
  variants: {
    list: {
      props: { view: 'list' as const },
      minSize: { width: 2, height: 2 },
      actions: [
        {
          name: 'showDetails',
          description: 'Detail view',
          transitionsTo: 'detail',
          effect: 'none',
        },
      ],
    },
    detail: {
      props: { view: 'detail' as const },
      minSize: { width: 2, height: 2 },
      actions: [
        {
          name: 'selectItem',
          description: 'Open one item',
          parameters: [
            {
              name: 'id',
              type: 'string' as const,
              description: 'Item id',
              required: true as const,
            },
          ],
        },
      ],
    },
  },
});

describe('Instance-lived action runner', () => {
  it('handles an Action that an Engine plan runs right after a transition', async () => {
    const selectItem = mock((_params: { id: string }) => ok(undefined));
    const runner: ActionRunner<typeof inboxVessel> = { selectItem };
    const m = createMaelstrom({ vessels: [vessel(inboxVessel, () => null)] });
    const inboxInstance: VesselInstance = {
      instanceId: InstanceId('inbox-1'),
      vesselId: VesselId('inbox'),
      variant: VariantName('list'),
      position: { column: 0, row: 0 },
      size: { width: 2, height: 2 },
    };
    const connector = createMockConnector({
      process: async ({ id }) =>
        makeResponse(
          id,
          [inboxInstance],
          [
            { instanceId: 'inbox-1', action: 'showDetails' },
            {
              instanceId: 'inbox-1',
              action: 'selectItem',
              params: { id: 'item-7' },
            },
          ],
        ),
    });

    function ListView() {
      return <p>list</p>;
    }
    function DetailView() {
      return <p>detail</p>;
    }
    let state: { processIntent: (i: string) => Promise<void> } | undefined;
    let variant: string | undefined;
    function InboxVessel() {
      state = m.useMaelstrom();
      const props = m.useVessel('inbox', 'inbox-1');
      m.useActions('inbox', 'inbox-1', runner);
      variant = props?.variantProps.variant;
      if (!props) return null;
      return props.variantProps.variant === 'detail' ? (
        <DetailView />
      ) : (
        <ListView />
      );
    }

    const view = await act(async () =>
      render(
        <m.Provider connector={connector}>
          <InboxVessel />
        </m.Provider>,
      ),
    );

    assertDefined(state);
    const stateAfterMount = state;
    await act(async () => {
      await stateAfterMount.processIntent('open item 7');
    });

    expect(selectItem).toHaveBeenCalledTimes(1);
    expect(selectItem).toHaveBeenCalledWith({ id: 'item-7' });
    expect(variant).toBe('detail');
    expect(view.getByText('detail')).toBeTruthy();
  });
});
