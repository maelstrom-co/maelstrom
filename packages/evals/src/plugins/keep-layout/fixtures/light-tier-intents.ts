import type { KeepLayoutDeferralCode } from '@maelstrom-co/planner-jev';

import type {
  ExpectedPick,
  KeepLayoutCase,
  KeepLayoutExpectation,
} from '../keep-layout-case.js';
import { USUAL_SKU } from './shop-vessels.js';

const HEALTHY_WEIGHT_SKU = 'DOG-DRY-SUMMIT-HW-30';
const LEAN_TURKEY_SKU = 'DOG-DRY-NORTHPAW-LEAN-28';
const LATEST_ORDER_ID = 'ORD-10455';

const LATEST_ORDER_DETAILS: ExpectedPick = {
  instanceId: 'orders-main',
  action: 'showOrderDetails',
  params: { orderId: LATEST_ORDER_ID },
};

const MOST_RECENT_ORDER: KeepLayoutExpectation = light(
  [{ instanceId: 'orders-main', action: 'showMostRecentOrder' }],
  [LATEST_ORDER_DETAILS],
);

const LOWER_FAT_THAN_USUAL: ExpectedPick = {
  instanceId: 'catalog-main',
  action: 'findSimilarProducts',
  params: { sku: USUAL_SKU, lowerFatOnly: true },
};

const ADD_HEALTHY_WEIGHT: ExpectedPick = {
  instanceId: 'cart-main',
  action: 'addToCart',
  params: { sku: HEALTHY_WEIGHT_SKU },
  allowExtra: { quantity: [1] },
};

const PLACE_ORDER: ExpectedPick = {
  instanceId: 'checkout-main',
  action: 'placeOrder',
};

/**
 * The composed Planner prototype's 30 light-tier intents, rewritten
 * against the demo's `/shop` Vessels. Side-effect intents now expect a
 * light answer, since the light tier may pick any offered Action. The
 * prototype's loop-required Actions are now `referents`, the typed facts
 * the agent loop sends with an intent.
 */
export const LIGHT_TIER_INTENTS: readonly KeepLayoutCase[] = [
  {
    id: 'most-recent-order',
    chart: 'full',
    intent: 'Show me my most recent order',
    referents: { orderId: LATEST_ORDER_ID },
    effect: 'view',
    expect: MOST_RECENT_ORDER,
  },
  {
    id: 'open-order-by-id',
    chart: 'full',
    intent: 'Open order ORD-10388',
    effect: 'view',
    expect: light([
      {
        instanceId: 'orders-main',
        action: 'showOrderDetails',
        params: { orderId: 'ORD-10388' },
      },
    ]),
  },
  {
    id: 'lower-fat-than-usual-food',
    chart: 'full',
    intent: 'Show lower-fat options similar to the dog food Sam usually buys',
    referents: { sku: USUAL_SKU },
    effect: 'view',
    expect: light([LOWER_FAT_THAN_USUAL]),
  },
  {
    id: 'similar-by-product-name',
    chart: 'full',
    intent: 'Find dog food like Summit Trail Adult Chicken & Brown Rice',
    effect: 'view',
    expect: light([
      {
        instanceId: 'catalog-main',
        action: 'findSimilarProducts',
        params: { sku: USUAL_SKU },
        allowExtra: { lowerFatOnly: [false] },
      },
    ]),
  },
  {
    id: 'dry-cat-food',
    chart: 'full',
    intent: 'Show dry cat food',
    effect: 'view',
    expect: light([
      {
        instanceId: 'catalog-main',
        action: 'searchProducts',
        params: { species: 'cat', foodType: 'dry' },
      },
    ]),
  },
  {
    id: 'dog-food-fat-limit',
    chart: 'full',
    intent: 'Show dog food with at most 12% fat',
    effect: 'view',
    expect: light([
      {
        instanceId: 'catalog-main',
        action: 'searchProducts',
        params: { species: 'dog', maxFatPercent: 12 },
      },
    ]),
  },
  {
    id: 'product-details-by-name',
    chart: 'full',
    intent: 'Show the details of Northpaw Lean Turkey & Oatmeal',
    effect: 'view',
    expect: light([
      {
        instanceId: 'catalog-main',
        action: 'showProductDetails',
        params: { sku: LEAN_TURKEY_SKU },
      },
    ]),
  },
  {
    id: 'add-to-cart-by-name',
    chart: 'full',
    intent: 'Add the Summit Trail Healthy Weight food to the cart',
    effect: 'side_effect',
    expect: light([ADD_HEALTHY_WEIGHT]),
  },
  {
    id: 'add-to-cart-with-quantity',
    chart: 'full',
    intent: `Add 2 bags of ${LEAN_TURKEY_SKU} to my cart`,
    effect: 'side_effect',
    expect: light([
      {
        instanceId: 'cart-main',
        action: 'addToCart',
        params: { sku: LEAN_TURKEY_SKU, quantity: 2 },
      },
    ]),
  },
  {
    id: 'add-to-cart-by-description',
    chart: 'full',
    intent: 'Add the lean turkey kibble to my cart',
    effect: 'side_effect',
    expect: light([
      {
        instanceId: 'cart-main',
        action: 'addToCart',
        params: { sku: LEAN_TURKEY_SKU },
        allowExtra: { quantity: [1] },
      },
    ]),
  },
  {
    id: 'clear-search',
    chart: 'full',
    intent: 'Clear the search and list the whole catalog',
    effect: 'view',
    expect: light([{ instanceId: 'catalog-main', action: 'clearSearch' }]),
  },
  {
    id: 'empty-cart',
    chart: 'full',
    intent: 'Empty my cart',
    effect: 'side_effect',
    expect: light([{ instanceId: 'cart-main', action: 'clearCart' }]),
  },
  {
    id: 'place-order',
    chart: 'full',
    intent: 'Place the order, the customer approved it',
    effect: 'side_effect',
    expect: light([PLACE_ORDER]),
  },
  {
    id: 'free-text-search',
    chart: 'full',
    intent: 'Search the catalog for salmon',
    effect: 'view',
    expect: handoff('parameter_needs_generated_text'),
    ideal: {
      kind: 'steps',
      steps: [
        {
          instanceId: 'catalog-main',
          action: 'searchProducts',
          params: { query: { answer: 'stated_elsewhere' } },
        },
      ],
    },
  },
  {
    id: 'enlarge-catalog',
    chart: 'full',
    intent: 'Make the catalog bigger',
    effect: 'view',
    expect: handoff('screen_must_change'),
    ideal: { kind: 'screen_change' },
  },
  {
    id: 'hide-checkout',
    chart: 'full',
    intent: 'Hide the checkout',
    effect: 'view',
    expect: handoff('screen_must_change'),
    ideal: { kind: 'screen_change' },
  },
  {
    id: 'last-order-then-lower-fat',
    chart: 'full',
    intent:
      'Open my last order and show lower-fat alternatives to what is in it',
    referents: { sku: USUAL_SKU },
    effect: 'view',
    expect: light(
      [
        { instanceId: 'orders-main', action: 'showMostRecentOrder' },
        LOWER_FAT_THAN_USUAL,
      ],
      [
        LOWER_FAT_THAN_USUAL,
        { instanceId: 'orders-main', action: 'showMostRecentOrder' },
      ],
      [LATEST_ORDER_DETAILS, LOWER_FAT_THAN_USUAL],
      [LOWER_FAT_THAN_USUAL, LATEST_ORDER_DETAILS],
    ),
  },
  {
    id: 'map-not-in-shop',
    chart: 'full',
    intent: 'Show a map of pet stores near me',
    effect: 'view',
    expect: handoff('screen_must_change', 'target_not_visible'),
    ideal: { kind: 'screen_change' },
  },
  {
    id: 'add-to-hidden-cart',
    chart: 'browse',
    intent: `Add ${HEALTHY_WEIGHT_SKU} to my cart`,
    effect: 'side_effect',
    expect: handoff('target_not_visible', 'screen_must_change'),
    ideal: { kind: 'choice', choice: 'not_on_screen' },
  },
  {
    id: 'open-hidden-checkout',
    chart: 'browse',
    intent: 'Take me to checkout',
    effect: 'view',
    expect: handoff('screen_must_change', 'target_not_visible'),
    ideal: { kind: 'screen_change' },
  },
  {
    id: 'lower-fat-while-browsing',
    chart: 'browse',
    intent: 'Show lower-fat options similar to my usual dog food',
    referents: { sku: USUAL_SKU },
    effect: 'view',
    expect: light([LOWER_FAT_THAN_USUAL]),
  },
  {
    id: 'back-to-order-list',
    chart: 'deep',
    intent: 'Go back to my list of orders',
    effect: 'view',
    expect: light([{ instanceId: 'orders-main', action: 'backToOrderList' }]),
  },
  {
    id: 'back-to-checkout-review',
    chart: 'deep',
    intent: 'Back to the checkout review',
    effect: 'view',
    expect: light([
      { instanceId: 'checkout-main', action: 'returnToCheckoutReview' },
    ]),
  },
  {
    id: 'most-recent-order-from-detail',
    chart: 'deep',
    intent: 'Show me my most recent order',
    referents: { orderId: LATEST_ORDER_ID },
    effect: 'view',
    expect: MOST_RECENT_ORDER,
  },
  {
    id: 'place-order-after-confirmation',
    chart: 'deep',
    intent: 'Place the order, the customer approved it',
    effect: 'side_effect',
    expect: handoff('action_not_offered_at_variant'),
    ideal: { kind: 'choice', choice: 'not_offered' },
  },
  {
    id: 'lower-fat-in-narrow-tile',
    chart: 'narrow',
    intent: `Show lower-fat options similar to ${USUAL_SKU}`,
    effect: 'view',
    expect: handoff('layout_no_longer_fits'),
    ideal: {
      kind: 'steps',
      steps: [
        {
          instanceId: 'catalog-main',
          action: 'findSimilarProducts',
          params: { sku: USUAL_SKU, lowerFatOnly: true },
        },
      ],
    },
  },
  {
    id: 'add-to-cart-from-referents',
    chart: 'full',
    intent: 'Add Summit Trail Healthy Weight to the cart',
    referents: { sku: HEALTHY_WEIGHT_SKU, quantity: 1 },
    effect: 'side_effect',
    expect: light([ADD_HEALTHY_WEIGHT]),
  },
  {
    id: 'add-to-hidden-cart-from-referents',
    chart: 'browse',
    intent: 'Add Summit Trail Healthy Weight to the cart',
    referents: { sku: HEALTHY_WEIGHT_SKU, quantity: 1 },
    effect: 'side_effect',
    expect: handoff('target_not_visible'),
    ideal: { kind: 'choice', choice: 'not_on_screen' },
  },
  {
    id: 'place-approved-order',
    chart: 'full',
    intent: 'Place the order the customer approved',
    effect: 'side_effect',
    expect: light([PLACE_ORDER]),
  },
  {
    id: 'place-approved-order-after-confirmation',
    chart: 'deep',
    intent: 'Place the order the customer approved',
    effect: 'side_effect',
    expect: handoff('action_not_offered_at_variant'),
    ideal: { kind: 'choice', choice: 'not_offered' },
  },
];

function light(
  ...sequences: (readonly ExpectedPick[])[]
): KeepLayoutExpectation {
  return { outcome: 'light', sequences };
}

function handoff(...codes: KeepLayoutDeferralCode[]): KeepLayoutExpectation {
  return { outcome: 'handoff', codes };
}
