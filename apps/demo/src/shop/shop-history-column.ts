/**
 * Width in CSS pixels of the conversation column beside the Chart. The shop
 * page sets `--shop-history-width` from it, so the stylesheet and the
 * starting-screen choice read one value.
 */
export const SHOP_HISTORY_WIDTH = 288;

/**
 * Narrowest layout host, in CSS pixels, that puts the conversation column
 * beside the Chart. Narrower hosts stack it below the Chart. Mirrors the
 * `max-width: 819px` media query in `shop.css`.
 */
export const SHOP_HISTORY_COLUMN_MIN_WIDTH = 820;

/**
 * Returns the width left for the Chart host once the conversation column
 * takes its share of the measured layout host. An unmeasured host stays
 * unmeasured.
 */
export function chartHostWidth(layoutHostWidth: number | null): number | null {
  if (layoutHostWidth === null) return null;
  return layoutHostWidth >= SHOP_HISTORY_COLUMN_MIN_WIDTH
    ? layoutHostWidth - SHOP_HISTORY_WIDTH
    : layoutHostWidth;
}
