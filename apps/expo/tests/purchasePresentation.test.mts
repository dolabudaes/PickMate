import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentTask } from '../lib/agentWorkspace';
import { purchaseCare, purchaseIdentity } from '../lib/purchasePresentation';

test('the Silver Bose Revolve listing keeps its generation and separates its variant', () => {
  assert.deepEqual(purchaseIdentity({
    name: 'Bose SoundLink Revolve (Series II) Portable Bluetooth Speaker – Wireless Water-Resistant Speaker with 360° Sound, Silver',
    model: null,
    catalog_product_id: 'B0B16HQ7NW',
  }), { title: 'Bose SoundLink Revolve II', subtitle: 'Silver · Bluetooth Speaker' });
});

test('a separately stored model stays visible for a user-entered purchase', () => {
  assert.deepEqual(purchaseIdentity({ name: 'Kitchen scale', model: 'K-100', catalog_product_id: null }), {
    title: 'Kitchen scale', subtitle: 'K-100',
  });
});

test('purchase care favors the next deadline over an earlier closed return window', () => {
  const now = new Date(2026, 11, 7, 10);
  assert.deepEqual(purchaseCare({id: 'purchase', return_by: '2026-11-15', warranty_until: '2027-01-15'}, [], now), {
    icon: 'shield-checkmark-outline', label: 'Warranty until Jan 15, 2027', tone: 'neutral',
  });
});

test('a saved return-check reminder is distinct from a reported return deadline', () => {
  const now = new Date(2026, 11, 7, 10);
  const task: AgentTask = {
    id: 'reminder', asset_id: 'purchase', kind: 'reminder', title: 'Check the return deadline', status: 'active', currency: 'USD',
    created_at: now.toISOString(), updated_at: now.toISOString(), due_at: new Date(2026, 11, 12, 9).toISOString(),
  };
  assert.equal(purchaseCare({id: 'purchase', return_by: null, warranty_until: null}, [task], now)?.label,
    'Check the return deadline · Dec 12, 2026');
  assert.equal(purchaseCare({id: 'other', return_by: null, warranty_until: null}, [task], now), null);
});
