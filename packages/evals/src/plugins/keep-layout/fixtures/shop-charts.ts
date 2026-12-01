import {
  type ChartRequest,
  ChartRequestSchema,
  type VesselDefinition,
} from '@maelstrom-co/protocol';

import type { KeepLayoutCase, ShopChartName } from '../keep-layout-case.js';

/** One starting screen: the Chart size, the tiling tree, and each `/shop` Instance's Variant. */
export interface ShopChart {
  /** Chart height in grid rows. */
  readonly rows: number;
  /** Chart width in grid columns. */
  readonly columns: number;
  /** The tiling tree. Instances it leaves out are declared but hidden. */
  readonly tree: readonly string[];
  /** The Variant of each Instance, keyed by Vessel id. Every Vessel has one Instance, `<vesselId>-main`. */
  readonly variants: Readonly<
    Record<'orders' | 'catalog' | 'cart' | 'checkout', string>
  >;
}

const ALL_FOUR = [
  'V',
  'H',
  'ID:orders-main',
  'ID:catalog-main',
  'H',
  'ID:cart-main',
  'ID:checkout-main',
];

/**
 * The light-tier starting screens:
 * - `full`: every Vessel visible at its default Variant
 * - `browse`: orders and catalog visible, cart and checkout declared but hidden
 * - `deep`: every Vessel visible, orders, catalog and checkout past their
 *   default Variant (the cart has only `items`)
 * - `narrow`: the catalog in a 4-column tile, where its `product` Variant
 *   fits and its 5-column `results` Variant does not
 */
export const SHOP_CHARTS: Readonly<Record<ShopChartName, ShopChart>> = {
  full: {
    rows: 12,
    columns: 16,
    tree: ALL_FOUR,
    variants: {
      orders: 'list',
      catalog: 'results',
      cart: 'items',
      checkout: 'review',
    },
  },
  browse: {
    rows: 12,
    columns: 16,
    tree: ['V', 'ID:orders-main', 'ID:catalog-main'],
    variants: {
      orders: 'list',
      catalog: 'results',
      cart: 'items',
      checkout: 'review',
    },
  },
  deep: {
    rows: 12,
    columns: 16,
    tree: ALL_FOUR,
    variants: {
      orders: 'detail',
      catalog: 'product',
      cart: 'items',
      checkout: 'confirmation',
    },
  },
  narrow: {
    rows: 8,
    columns: 8,
    tree: ['V', 'ID:orders-main', 'ID:catalog-main'],
    variants: {
      orders: 'detail',
      catalog: 'product',
      cart: 'items',
      checkout: 'review',
    },
  },
};

/**
 * The Chart request for one light-tier intent: its starting screen from
 * {@link SHOP_CHARTS}, every `/shop` Instance declared, and a single
 * `user_intent` reason carrying the intent's `referents`.
 */
export function shopChartRequest(
  testCase: Pick<KeepLayoutCase, 'chart' | 'intent' | 'referents'>,
  vessels: readonly VesselDefinition[],
): ChartRequest {
  const chart = SHOP_CHARTS[testCase.chart];
  const instances = Object.entries(chart.variants).map(
    ([vesselId, variant]) => ({
      instanceId: `${vesselId}-main`,
      vesselId,
      variant,
    }),
  );
  return ChartRequestSchema.parse({
    type: 'chart_request',
    context: {
      layoutMode: 'tiling',
      chartDimensions: { rows: chart.rows, columns: chart.columns },
      updateReasons: [
        {
          type: 'user_intent',
          intent: testCase.intent,
          ...(testCase.referents && { referents: testCase.referents }),
        },
      ],
    },
    instances,
    vessels,
    layout: { type: 'tiling', tree: chart.tree, instances },
  });
}
