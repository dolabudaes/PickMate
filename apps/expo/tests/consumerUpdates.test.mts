import assert from 'node:assert/strict';
import test from 'node:test';

import type { AgentNotification, AgentTask } from '../lib/agentWorkspace';
import { groupUpdates, updatePresentation } from '../lib/consumerUpdates.ts';

const task = (kind: AgentTask['kind'], values = {}): AgentTask => ({ id: kind, kind, title: kind, currency: 'USD', ...values } as AgentTask);
const notice = (id: string, taskId: string, at: Date, values = {}): AgentNotification => ({
  id, task_id: taskId, title: 'Cart prices ready', message: 'Simulated market · A different way to buy the same cart could cost $41.58 less including shipping.',
  created_at: at.toISOString(), ...values,
});

test('uses the device day boundaries and retains all unread ids in duplicate cart results', () => {
  const now = new Date(2026, 11, 7, 14);
  const tasks = [
    task('cart_deals', { id: 'one', quote_mode: 'simulated' }),
    task('cart_deals', { id: 'two', quote_mode: 'simulated' }),
  ];
  const today = new Date(2026, 11, 7, 2);
  const laterToday = new Date(2026, 11, 7, 3);
  const groups = groupUpdates([
    notice('older', 'one', new Date(2026, 11, 3, 8)),
    notice('yesterday', 'one', new Date(2026, 11, 6, 8)),
    notice('t1', 'one', today),
    notice('t2', 'two', laterToday, { read_at: now.toISOString() }),
    notice('t1', 'one', today),
  ], tasks, now);
  assert.deepEqual(groups.map(({ title }) => title), ['Today', 'Yesterday', 'Earlier']);
  assert.equal(groups[0].items.length, 1);
  assert.deepEqual(groups[0].items[0].unread.map(({ id }) => id), ['t1']);
  assert.equal(groups[0].items[0].notice.id, 't2');
  assert.equal(groups[0].items[0].presentation.title, 'Better prices found');
  assert.equal(groups[0].items[0].presentation.body, 'Save up to $41.58 on your cart');
  assert.equal(groups[0].items[0].presentation.simulated, true);
});

test('makes due reminders readable and keeps the simulated label and short product title for a target event', () => {
  const now = new Date();
  const due = updatePresentation(notice('due', 'reminder', now, { title: 'Reminder', message: '检查是否需要补货' }),
    task('reminder', { title: '检查是否需要补货' }));
  assert.equal(due.title, 'Reminder due');
  assert.equal(due.body, 'Restock check');
  const reached = updatePresentation(notice('price', 'price_tracking', now, {
    title: 'Target reached',
    message: 'Simulated market · Target price reached at $175.29.',
  }), task('price_tracking', { product_name: 'Marshall Stockwell II Portable Bluetooth Speaker, Black', quote_mode: 'simulated' }));
  assert.equal(reached.title, 'Target reached');
  assert.equal(reached.body, 'Marshall Stockwell II · $175.29');
  assert.equal(reached.icon, 'trend');
});
