import type { KeepLayoutPick } from '@maelstrom-co/planner-jev';
import {
  type ChartRequest,
  InstanceId,
  type VesselAction,
  VesselId,
} from '@maelstrom-co/protocol';
import { describe, expect, it } from 'vitest';

import { shopKeepLayoutReply } from './shop-keep-layout-reply';

describe('shopKeepLayoutReply', () => {
  it.each([
    [
      'orders',
      'showOrderDetails',
      { orderId: 'ORD-10455' },
      'Here are that order’s details.',
    ],
    ['orders', 'showMostRecentOrder', {}, 'Here’s your latest order.'],
    ['orders', 'backToOrderList', {}, 'Back to your orders.'],
    ['catalog', 'searchProducts', { query: 'salmon' }, 'Here’s what I found.'],
    [
      'catalog',
      'findSimilarProducts',
      { sku: 'NP-1' },
      'Here are some similar products.',
    ],
    [
      'catalog',
      'showProductDetails',
      { sku: 'NP-1' },
      'Here are the product details.',
    ],
    ['catalog', 'clearSearch', {}, 'Search cleared.'],
    ['catalog', 'backToResults', {}, 'Back to the results.'],
    ['catalog', 'addToCart', { sku: 'NP-1' }, 'Added to your cart.'],
    ['cart', 'addToCart', { sku: 'NP-1' }, 'Added to your cart.'],
    [
      'cart',
      'addToCart',
      { sku: 'NP-1', quantity: 3 },
      'Added 3 to your cart.',
    ],
    ['cart', 'removeFromCart', { sku: 'NP-1' }, 'Removed from your cart.'],
    [
      'cart',
      'updateCartQuantity',
      { sku: 'NP-1', quantity: 2 },
      'Quantity set to 2.',
    ],
    [
      'cart',
      'updateCartQuantity',
      { sku: 'NP-1', quantity: 0 },
      'Removed from your cart.',
    ],
    ['cart', 'clearCart', {}, 'Your cart is empty now.'],
    ['checkout', 'placeOrder', {}, 'Placing your order.'],
    ['checkout', 'returnToCheckoutReview', {}, 'Back to your order review.'],
  ])('%s.%s with %o says "%s"', (vesselId, action, parameters, expected) => {
    expect(reply([pick(vesselId, action, parameters)])).toBe(expected);
  });

  it('describes the last pick of a sequence', () => {
    expect(
      reply([
        pick('catalog', 'backToResults'),
        pick('catalog', 'showProductDetails', { sku: 'NP-1' }),
      ]),
    ).toBe('Here are the product details.');
  });

  it('falls back to a neutral line for an Action outside the shop', () => {
    expect(reply([pick('tasks', 'addTask', { title: 'buy milk' })])).toBe(
      'Done.',
    );
  });

  it('falls back to a neutral line when nothing was picked', () => {
    expect(reply([])).toBe('Done.');
  });
});

function reply(picks: readonly KeepLayoutPick[]): string {
  return shopKeepLayoutReply({ picks, request: {} as ChartRequest });
}

function pick(
  vesselId: string,
  action: string,
  parameters: Record<string, unknown> = {},
): KeepLayoutPick {
  return {
    instanceId: InstanceId(`${vesselId}-main`),
    vesselId: VesselId(vesselId),
    action: action as VesselAction['name'],
    parameters,
  };
}
