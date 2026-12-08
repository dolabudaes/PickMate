import type { CartItem } from './shoppingTurn';
import type { Product } from '../types';
import { displayListingTitle, productCatalogPrice } from './format';

export const MAX_CART_QUANTITY = 99;

function currencyFormat(currency: string, currencyDisplay: 'code' | 'narrowSymbol' = 'code') {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay });
}

export function formatCartPrice(amount: number, currency: string, currencyDisplay?: 'code' | 'narrowSymbol') {
  return currencyFormat(currency, currencyDisplay).format(amount);
}

export function selectedCartItems(items: readonly CartItem[], selectedIds: readonly string[]) {
  const selected = new Set(selectedIds);
  return items.filter((item) => selected.has(item.productId));
}

export type ShopPreviewLine = Pick<CartItem, 'productId' | 'title' | 'product' | 'quantity' | 'price' | 'currency'>;

export function productPreviewLine(product: Product): ShopPreviewLine {
  return { productId: product.id, title: displayListingTitle(product), product, quantity: 1,
    price: productCatalogPrice(product), currency: product.currency };
}

export function summarizeCart(items: readonly Pick<CartItem, 'quantity' | 'price' | 'currency'>[]) {
  let unitCount = 0;
  let withoutPrice = 0;
  const groups = new Map<string, { minor: number; scale: number }>();
  for (const { quantity, price, currency } of items) {
    unitCount += quantity;
    if (price === null || !Number.isFinite(price) || price <= 0 || !currency || !/^[A-Z]{3}$/.test(currency)) {
      withoutPrice += 1;
      continue;
    }
    const scale = groups.get(currency)?.scale ?? 10 ** (currencyFormat(currency).resolvedOptions().maximumFractionDigits ?? 2);
    const minor = (groups.get(currency)?.minor ?? 0) + Math.round(price * scale) * quantity;
    groups.set(currency, { minor, scale });
  }
  return {
    unitCount,
    withoutPrice,
    totals: Array.from(groups, ([currency, { minor, scale }]) => ({ currency, amount: minor / scale })),
  };
}
