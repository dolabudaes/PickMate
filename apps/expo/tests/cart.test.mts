import assert from 'node:assert/strict';
import test from 'node:test';
import { selectedCartItems, productPreviewLine, summarizeCart } from '../lib/cart';
import type { CartItem } from '../lib/shoppingTurn';
import type { Product } from '../types';

test('reference subtotals use quantities, keep currencies separate, and omit missing prices', () => {
  const result = summarizeCart([
    { quantity: 3, price: 19.99, currency: 'USD' },
    { quantity: 1, price: 0.01, currency: 'USD' },
    { quantity: 2, price: 499, currency: 'JPY' },
    { quantity: 2, price: null, currency: 'USD' },
    { quantity: 1, price: 19.99, currency: null },
  ]);
  assert.deepEqual(result, {
    unitCount: 9,
    withoutPrice: 2,
    totals: [{ currency: 'USD', amount: 59.98 }, { currency: 'JPY', amount: 998 }],
  });
});

test('local preview includes exactly the current selection in cart order with the stored quantities', () => {
  const makeItem = (id: string, quantity: number): CartItem => ({
    id, productId: id, conversationId: null, sourceType: 'product', title: id, quantity,
    price: 19.99, currency: 'USD', merchant: null, purchaseUrl: null, createdAt: '',
  });
  const first = makeItem('first', 2);
  const second = makeItem('second', 1);
  const last = makeItem('last', 4);
  assert.deepEqual(selectedCartItems([first, second, last], ['last', 'unknown', 'first', 'last']), [first, last]);
  assert.deepEqual(selectedCartItems([first], []), []);
});

test('single-product preview omits unavailable prices and never inherits a cart quantity', () => {
  const product = { id: 'speaker', name: 'A1', brand: 'Studio', currentPrice: 79.99, currency: 'USD' } as Product;
  const unavailable = { ...product, sourceFields: { price: null } as Product['sourceFields'] };
  assert.deepEqual(productPreviewLine(product), { productId: 'speaker', title: 'Studio A1', product, quantity: 1, price: 79.99, currency: 'USD' });
  assert.equal(productPreviewLine(unavailable).price, null);
  assert.equal(productPreviewLine({ ...product, currentPrice: 0 }).price, null);
});
