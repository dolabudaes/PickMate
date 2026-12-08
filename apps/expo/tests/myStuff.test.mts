import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentTask } from '../lib/agentWorkspace';
import { tasksForAsset, watchingProducts, wishlistProducts } from '../lib/myStuff';
import type { SavedPick } from '../lib/shoppingTurn';

const catalogId = 'B0BGNG1294';
const saved: SavedPick = {
  id: 'save-one', productId: catalogId, conversationId: 'chat-one', reason: 'Fits the budget',
  title: 'Earbuds', price: null, createdAt: '2025-01-02T00:00:00Z',
};

function task(overrides: Partial<AgentTask> & { id: string }): AgentTask {
  return {
    kind: 'price_tracking', title: 'Watch earbuds', status: 'active', currency: 'USD', product_id: catalogId,
    created_at: '2025-01-01T00:00:00Z', updated_at: '2025-01-02T00:00:00Z', ...overrides,
  };
}

test('wishlist shows saved products newest first', () => {
  const olderSave = { ...saved, id: 'save-two', productId: 'different-product', createdAt: '2025-01-01T00:00:00Z' };
  const result = wishlistProducts([olderSave, saved]);
  assert.deepEqual(result.map(({ productId }) => productId), [catalogId, 'different-product']);
});

test('watching links catalog and Amazon URL tasks and keeps actionable statuses', () => {
  const grouped = watchingProducts([
    task({ id: 'price' }),
    task({ id: 'adjustment', kind: 'price_adjustment', asset_id: 'owned-earbuds' }),
    task({ id: 'stock', product_id: null, product_url: `https://www.amazon.com/dp/${catalogId}`, kind: 'stock_tracking', status: 'paused' }),
    task({ id: 'other-store', product_id: null, product_url: 'https://shop.example/earbuds', kind: 'stock_tracking', status: 'blocked' }),
    task({ id: 'done', status: 'completed' }),
    task({ id: 'return', kind: 'return_reminder' }),
  ]);
  assert.deepEqual(grouped.map(({ tasks }) => tasks.map(({ id }) => id)), [['price', 'adjustment', 'stock'], ['other-store']]);
});

test('a task explicitly linked to another purchase is not shown on this asset', () => {
  const linked = tasksForAsset([
    task({ id: 'explicit', asset_id: 'purchase-a', product_id: null }),
    task({ id: 'different-purchase', asset_id: 'purchase-b' }),
    task({ id: 'same-catalog' }),
    task({ id: 'unrelated', product_id: 'different-catalog' }),
  ], { id: 'purchase-a', catalog_product_id: catalogId });
  assert.deepEqual(linked.map(({ id }) => id), ['explicit', 'same-catalog']);
});
