import assert from 'node:assert/strict';
import { test } from 'node:test';
import { marketSourceIsSimulated, purchaseSourceLink } from '../lib/agentWorkspace.ts';
import { observedPriceSeries } from '../lib/observedTrend.ts';

const at = '2026-12-05T10:00:00.000Z';
const task = { id: 'watch', kind: 'price_tracking' as const, status: 'active' as const, title: 'Portable speaker',
  currency: 'USD', created_at: at, updated_at: at };
const baseResult = { currency: 'USD', best_merchant: 'Merchant', observed_at: at, source_url: 'https://merchant.example/item' };

test('a live trend excludes simulated results and a simulated trend excludes live results', () => {
  const runs = [
    { id: 'live', status: 'succeeded', started_at: at, source: 'keepa_us', result: { ...baseResult, total_minor: 22000 } },
    { id: 'demo', status: 'succeeded', started_at: at, source: 'simulated_market', result: { ...baseResult, total_minor: 17000 } },
  ];
  const actual = observedPriceSeries({ ...task, quote_mode: 'live' }, runs, []);
  const simulated = observedPriceSeries({ ...task, quote_mode: 'simulated' }, runs, []);
  assert.deepEqual(actual.map(({ points }) => points[0].amount), [22000]);
  assert.deepEqual(simulated.map(({ points }) => points[0].amount), [17000]);
  assert.deepEqual(simulated.map(({ source, simulated }) => [source, simulated]), [['', true]]);
});

test('simulated offers never produce an external purchase link', () => {
  assert.equal(marketSourceIsSimulated('simulated_market'), true);
  assert.equal(purchaseSourceLink('https://merchant.example/item', 'simulated_market'), undefined);
  assert.equal(purchaseSourceLink('https://market.pickmate.invalid/item'), undefined);
  assert.equal(purchaseSourceLink('https://merchant.example/item', 'keepa_us'), 'https://merchant.example/item');
});

test('chart ranges use observation dates and keep the target reference even if it is far off the current price', async () => {
  const { chartPriceWindow, watchProductSeries } = await import('../lib/observedTrend');
  const day = 86_400_000;
  const now = Date.UTC(2026, 11, 7);
  const history = [{ time: now - day * 92, amount: 25000 }, { time: now - day * 30, amount: 20000 },
    { time: now - day * 12, amount: 22000 }, { time: now - day, amount: 19000 }];
  assert.deepEqual(chartPriceWindow(history, 7, 10000, now).visible, [history[3]]);
  assert.deepEqual(chartPriceWindow(history, 30, 10000, now).visible, history.slice(1));
  assert.equal(chartPriceWindow(history, 90, 10000, now).min, 10000);
  assert.deepEqual(chartPriceWindow(history, 0, 10000, now).visible, history);
  assert.deepEqual(chartPriceWindow([], 7, 10000, now).visible, []);
  const listing = (id: string, productId: string, last: number) => ({
    id, productId, label: id, source: '', points: [{ time: now, amount: last }],
  });
  assert.deepEqual(watchProductSeries([listing('store 1', 'speaker', 20000), listing('store 2', 'speaker', 19000),
    listing('store 1', 'headphones', 17000)]).map(({ id, productId }) => [id, productId]), [['store 2', 'speaker'], ['store 1', 'headphones']]);
});
