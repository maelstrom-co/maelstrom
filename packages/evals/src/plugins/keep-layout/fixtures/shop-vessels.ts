import { type VesselDefinition, VesselSchema } from '@maelstrom-co/protocol';

/** The SKU of the dog food the shop's customer usually buys, on every seed order. */
export const USUAL_SKU = 'DOG-DRY-SUMMIT-ADULT-30';

/** The cart's lines in every light-tier Chart: one bag of the usual food. */
export const CART_SKUS: readonly string[] = [USUAL_SKU];

/**
 * The demo's `/shop` Vessel definitions, read from `apps/demo` at run time
 * so the eval always plans against the shipped definitions. The orders and
 * cart options are filled the way the shop page publishes them: the seed
 * order ids, and {@link CART_SKUS} for the cart lines.
 */
export async function loadShopVessels(): Promise<readonly VesselDefinition[]> {
  const fixtures = await demoModule('shop/stores/fixtures.ts');
  const options = await demoModule('lib/vessel-options.ts');
  const withActionOptions = options.withActionOptions as (
    vessel: unknown,
    options: Readonly<
      Record<string, Readonly<Record<string, readonly string[]>>>
    >,
  ) => unknown;
  const orderIds = (
    fixtures.SEED_ORDERS as readonly { readonly id: string }[]
  ).map((order) => order.id);
  const [orders, catalog, cart, checkout] = await Promise.all(
    (
      [
        ['orders', 'ordersVessel'],
        ['catalog', 'catalogVessel'],
        ['cart', 'cartVessel'],
        ['checkout', 'checkoutVessel'],
      ] as const
    ).map(async ([file, name]) => {
      const module = await demoModule(`shop/vessels/${file}.vessel.def.ts`);
      return module[name];
    }),
  );
  return [
    withActionOptions(orders, { showOrderDetails: { orderId: orderIds } }),
    catalog,
    withActionOptions(cart, {
      removeFromCart: { sku: CART_SKUS },
      updateCartQuantity: { sku: CART_SKUS },
    }),
    checkout,
  ].map((vessel) => VesselSchema.parse(vessel));
}

async function demoModule(path: string): Promise<Record<string, unknown>> {
  return import(
    new URL(`../../../../../../apps/demo/src/${path}`, import.meta.url).href
  );
}
