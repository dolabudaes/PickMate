import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aiView } from '../lib/navigation.ts';
import { observedPriceSeries } from '../lib/observedTrend.ts';
import { parseIntent, blankIntent } from '../lib/intent.ts';
import { defaultShoppingDecisionProfile, handleProfileUpdate } from '../lib/profile.ts';
import { composerShortcuts, movePinnedSkill, pickiSuggestions, pickiTools, readToolPreferences, toolShortcuts, visiblePickiTools } from '../lib/pickiTools.ts';
import { readPickiDraft } from '../lib/pickiDraft.ts';
import { isTaskReceipt, taskReceiptCaption } from '../lib/pickiTalk.ts';
import { taskNotificationTarget } from '../lib/notificationIntent.ts';
import { workspaceModule } from '../lib/workspaceModules.ts';

test('AI navigation accepts current labels and previously saved routes', () => {
  assert.equal(aiView('workspace'), 'tasks');
  assert.equal(aiView('activity'), 'activity');
  assert.equal(aiView('tasks'), 'tasks');
  assert.equal(aiView('updates'), 'activity');
  assert.equal(aiView(undefined), 'chat');
});

test('Picki offers each shopping skill once', () => {
  assert.equal(new Set(pickiTools.map((tool) => tool.id)).size, 9);
  assert.ok(pickiTools.every((tool) => tool.placeholder && tool.description && workspaceModule(tool.id)));
  assert.deepEqual(composerShortcuts.map(({ label, short }) => short ?? label), ['Track Price', 'Find Deals', 'Compare', 'Plan', 'Remind']);
  assert.ok(visiblePickiTools.every(({ id }) => id !== 'memory'));
  assert.deepEqual(toolShortcuts({ pinned: [], count: {} }).map((tool) => tool.id), ['price', 'deals', 'compare', 'planner', 'reminders']);
});

test('visible pins take precedence over actual shortcut usage', () => {
  const order = toolShortcuts({ pinned: ['memory', 'care'], count: { compare: 5, research: 1 } }).map((tool) => tool.id);
  assert.deepEqual(order.slice(0, 3), ['care', 'compare', 'research']);
  assert.ok(order.includes('reminders'));
});

test('saved skill preferences discard obsolete ids and honor an explicit pin order', () => {
  const preferences = readToolPreferences(JSON.stringify({
    pinned: ['research', 'research', 'retired', 'compare'], count: { care: 7, deals: 2, unknown: 8, price: -1 },
  }));
  assert.deepEqual(preferences, { pinned: ['research', 'compare'], count: { care: 7, deals: 2 } });
  assert.deepEqual(movePinnedSkill(preferences.pinned, 'compare', -1), ['compare', 'research']);
  assert.strictEqual(movePinnedSkill(preferences.pinned, 'research', -1), preferences.pinned);
  assert.strictEqual(movePinnedSkill(preferences.pinned, 'care', 1), preferences.pinned);
  assert.deepEqual(movePinnedSkill(['price', 'memory', 'compare', 'research'], 'research', -2), ['research', 'memory', 'price', 'compare']);
  assert.deepEqual(toolShortcuts(preferences).map(({ id }) => id).slice(0, 4), ['research', 'compare', 'care', 'deals']);
});

test('starter prompts reflect cart, references, favorites and saved preferences', () => {
  const empty = { references: 0, cart: 0, hasMemory: false };
  const texts = (context: Parameters<typeof pickiSuggestions>[0]) => pickiSuggestions(context).map(({ prompt }) => prompt);
  assert.ok(texts({ ...empty, cart: 3 }).includes('Compare the products in my cart.'));
  assert.ok(!texts({ ...empty, cart: 8 }).includes('Compare the products in my cart.'));
  assert.ok(texts({ ...empty, cart: 3, references: 2 }).includes('Compare the products I attached.'));
  assert.ok(texts({ ...empty, hasMemory: true }).includes('Recommend something based on my preferences.'));
  assert.ok(texts({ ...empty, favorite: { title: 'Compact speakers', id: 'B012345678' } })
    .includes('Watch the price of Compact speakers (B012345678).'));
});

test('older draft snapshots restore input, selected skill, and references without a mode', () => {
  const composer = { text: 'Compare these\nunder $200', tool: 'research', owned: { id: 'owned', title: 'Speakers' } };
  const value = { mode: 'work', composer, productIds: ['one', 'two', 'one', ''] };
  assert.deepEqual(readPickiDraft(JSON.stringify(value)), { composer, productIds: ['one', 'two'], sheets: {} });
  assert.deepEqual(readPickiDraft('{bad JSON'), { composer: { text: '' }, productIds: [], sheets: {} });
  assert.deepEqual(readPickiDraft(JSON.stringify({ mode: 'unknown', composer: { text: 'Saved', tool: 'old' }, productIds: [null, 'one'] })),
    { composer: { text: 'Saved' }, productIds: ['one'], sheets: {} });
});

test('only verified task creation receipts can hide duplicate chat copy', () => {
  const watch = { id: 'watch', kind: 'price_tracking' as const, title: 'Price Watch', status: 'active' as const, currency: 'USD',
    created_at: '2026-12-06T01:00:00Z', updated_at: '2026-12-06T01:00:00Z', product_ids: ['a', 'b', 'c'], target_price_minor: 20000 };
  const reply = { id: 'receipt', text: 'Price tracking started.', from: 'picki' as const };
  assert.equal(isTaskReceipt(reply), false);
  assert.equal(isTaskReceipt({ ...reply, agentTask: watch }), true);
  assert.equal(isTaskReceipt({ ...reply, text: 'The target is now $180.', agentTask: watch }), false);
  assert.equal(taskReceiptCaption(watch), '3 products · Target $200');
  assert.equal(taskReceiptCaption({ ...watch, target_price_minor: 18450 }), '3 products · Target $184.50');
});

test('a notification can route only to its opaque PickMate IDs', () => {
  const expected = { taskId: 'a'.repeat(32), noticeId: 'b'.repeat(32) };
  assert.deepEqual(taskNotificationTarget(expected), expected);
  assert.equal(taskNotificationTarget({ taskId: '/profile', noticeId: expected.noticeId }), null);
});

test('group Price Watch preserves independent dated series for each product', () => {
  const observed_at = '2026-11-30T12:00:00Z';
  const common = { currency: 'USD', best_merchant: 'Merchant', source_url: 'https://merchant.example/listing', observed_at };
  const task = { id: 'task', kind: 'price_tracking' as const, title: 'Speaker shortlist', status: 'active' as const,
    currency: 'USD', created_at: observed_at, updated_at: observed_at };
  const runs = [{ id: 'run', status: 'succeeded', started_at: observed_at, result: {
    products: [
      { ...common, product_id: 'one', total_minor: 7500 },
      { ...common, product_id: 'two', total_minor: 8000 },
      { product_id: 'three', status: 'blocked' },
    ],
  } }];
  const series = observedPriceSeries(task, runs, []);
  assert.deepEqual(series.map(({ productId, points }) => [productId, points.map((point) => point.amount)]), [['one', [7500]], ['two', [8000]]]);
});

test('simulated audit history fills the chart without replacing the observed current point', () => {
  const earlier = '2026-11-30T12:00:00Z';
  const current = '2026-12-05T12:00:00Z';
  const evidence = { currency: 'USD', best_merchant: 'Simulated Direct', source: 'simulated_market' };
  const task = { id: 'task', kind: 'price_tracking' as const, title: 'Speakers', status: 'active' as const,
    currency: 'USD', quote_mode: 'simulated' as const, created_at: current, updated_at: current };
  const runs = [
    { id: 'now', status: 'succeeded', started_at: current, source: 'simulated_market',
      result: { ...evidence, total_minor: 18400, observed_at: current } },
    { id: 'history', status: 'observed', started_at: current, source: 'simulated_market', result: { history: [
      { ...evidence, total_minor: 19900, observed_at: earlier }, { ...evidence, total_minor: 17600, observed_at: current },
    ] } },
  ];
  const series = observedPriceSeries(task, runs, []);
  assert.deepEqual(series.map(({ points }) => points.map(({ amount }) => amount)), [[19900, 18400]]);
  assert.deepEqual(observedPriceSeries({ ...task, quote_mode: 'live' }, runs, []), []);
});

test('native runtimes can copy intents and shopping preferences without structuredClone', () => {
  const previous = globalThis.structuredClone;
  try {
    Object.defineProperty(globalThis, 'structuredClone', { value: undefined, configurable: true, writable: true });
    assert.equal(parseIntent('Find a soundbar under $50').budget.max, 50);
    assert.equal(blankIntent.budget.max, null);
    const updated = handleProfileUpdate('Always prioritize comfort', defaultShoppingDecisionProfile);
    assert.equal(updated.profile.longTerm.stablePriorities.comfort, 0.92);
    assert.equal(defaultShoppingDecisionProfile.longTerm.stablePriorities.comfort, undefined);
  } finally {
    Object.defineProperty(globalThis, 'structuredClone', { value: previous, configurable: true, writable: true });
  }
});
