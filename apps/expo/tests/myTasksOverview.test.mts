import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentTask } from '../lib/agentWorkspace';
import { groupMyTasks, showsInTaskAttention, sparklinePoints, watchConditionReached, watchProductTitle } from '../lib/myTasksOverview';

function task(id: string, kind: AgentTask['kind'], status: AgentTask['status'], timing = {}): AgentTask {
  return { id, title: id, kind, status, currency: 'USD', created_at: '2026-12-01', updated_at: '2026-12-02', ...timing };
}

test('my tasks keeps live watches, scheduled reminders, pending work and completed or paused records distinct', () => {
  const grouped = groupMyTasks([
    task('price-watch', 'price_tracking', 'active'),
    task('blocked', 'need_watch', 'blocked'),
    task('later', 'reminder', 'active', { due_at: '2026-12-05', next_run_at: '2026-12-10' }),
    task('earlier', 'warranty_reminder', 'active', { due_at: '2026-12-07' }),
    task('waiting', 'product_research', 'active'),
    task('result', 'product_research', 'completed'),
    task('stopped-for-now', 'price_tracking', 'paused'),
  ]);
  assert.deepEqual(Object.fromEntries(Object.entries(grouped).map(([id, tasks]) => [id, tasks.map((record) => record.id)])), {
    attention: ['blocked'], watching: ['price-watch'], reminders: ['earlier', 'later'],
    progress: ['waiting'], completed: ['result'], paused: ['stopped-for-now'],
  });
});

test('sparklines require more than one verified point and preserve the observation intervals', () => {
  assert.deepEqual(sparklinePoints([{ time: 10, amount: 30 }], 100, 10), []);
  assert.deepEqual(sparklinePoints([{ time: 10, amount: 20 }, { time: 11, amount: 30 }, { time: 20, amount: 25 }], 100, 10), [
    { x: 0, y: 10 }, { x: 10, y: 0 }, { x: 100, y: 5 },
  ]);
});

test('watch and reminder alerts receive attention while ordinary completed results go to history', () => {
  assert.equal(showsInTaskAttention(task('target', 'price_tracking', 'active')), true);
  assert.equal(showsInTaskAttention(task('due', 'reminder', 'completed')), true);
  assert.equal(showsInTaskAttention(task('quote-error', 'price_comparison', 'blocked')), true);
  assert.equal(showsInTaskAttention(task('done', 'price_comparison', 'completed')), false);
  assert.equal(showsInTaskAttention(task('digest', 'shopping_digest', 'active')), false);
});

test('price watch status respects percentage and price conditions together', () => {
  const price = task('watch', 'price_tracking', 'active', { starting_price_minor: 23000, target_price_minor: 20000, threshold_percent: 20 });
  assert.equal(watchConditionReached({ ...price, current_price_minor: 19999 }), false);
  assert.equal(watchConditionReached(price, 18400), true);
  assert.equal(watchConditionReached({ ...price, starting_price_minor: null }, 18400), false);
  assert.equal(watchConditionReached({ ...price, threshold_percent: null }, 20000), true);
});

test('watch product titles shorten long speaker listings without losing the brand and model', () => {
  assert.equal(watchProductTitle({ id: '1', brand: 'Marshall', name: 'Marshall Stockwell II Portable Bluetooth Speaker - Black' }), 'Marshall Stockwell II');
  assert.equal(watchProductTitle({ id: '2', brand: 'Bose', name: 'Bose Portable Bluetooth Speaker' }), 'Bose Portable Bluetooth Speaker');
  assert.equal(watchProductTitle({ id: '3', brand: 'Bose', name: 'Bose SoundLink Revolve (Series II) Portable Bluetooth Speaker, Silver' }), 'Bose SoundLink Revolve II');
});
