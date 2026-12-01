import type {
  KeepLayoutPick,
  KeepLayoutPicks,
} from '@maelstrom-co/planner-jev';

const NEUTRAL_REPLY = 'Done.';

const SHOP_REPLIES: Readonly<Record<string, (pick: KeepLayoutPick) => string>> =
  {
    'orders.showOrderDetails': () => 'Here are that order’s details.',
    'orders.showMostRecentOrder': () => 'Here’s your latest order.',
    'orders.backToOrderList': () => 'Back to your orders.',
    'catalog.searchProducts': () => 'Here’s what I found.',
    'catalog.findSimilarProducts': () => 'Here are some similar products.',
    'catalog.showProductDetails': () => 'Here are the product details.',
    'catalog.clearSearch': () => 'Search cleared.',
    'catalog.backToResults': () => 'Back to the results.',
    'catalog.addToCart': () => 'Added to your cart.',
    'cart.addToCart': (pick) => addedLine(pick.parameters.quantity),
    'cart.removeFromCart': () => 'Removed from your cart.',
    'cart.updateCartQuantity': (pick) => quantityLine(pick.parameters.quantity),
    'cart.clearCart': () => 'Your cart is empty now.',
    'checkout.placeOrder': () => 'Placing your order.',
    'checkout.returnToCheckoutReview': () => 'Back to your order review.',
  };

/**
 * The shop's reply for the keep-layout planner: one short, spoken-friendly
 * sentence for the last picked Action, which describes what the screen
 * shows once the picks run. Any Action outside the shop gets a neutral line.
 */
export function shopKeepLayoutReply({ picks }: KeepLayoutPicks): string {
  const last = picks[picks.length - 1];
  if (!last) return NEUTRAL_REPLY;
  return (
    SHOP_REPLIES[`${last.vesselId}.${last.action}`]?.(last) ?? NEUTRAL_REPLY
  );
}

function addedLine(quantity: unknown): string {
  return typeof quantity === 'number' && quantity > 1
    ? `Added ${quantity} to your cart.`
    : 'Added to your cart.';
}

function quantityLine(quantity: unknown): string {
  if (quantity === 0) return 'Removed from your cart.';
  return typeof quantity === 'number'
    ? `Quantity set to ${quantity}.`
    : 'Quantity updated.';
}
