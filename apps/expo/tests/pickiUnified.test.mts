import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askPickiContext, askPickiMessage } from '../lib/askPicki.ts';
import { readPickiDraft, updateAskPickiDraft } from '../lib/pickiDraft.ts';
import { pickiSuggestions, togglePickiSkill } from '../lib/pickiTools.ts';

test('opening the same product or purchase uses a distinct recoverable draft and chat', () => {
  const product = askPickiContext('speaker');
  const purchase = askPickiContext('speaker', { id: 'owned1', title: 'Speaker', productId: 'speaker' });
  assert.equal(product?.key, 'product:speaker');
  assert.equal(purchase?.key, 'purchase:owned1');
  assert.equal(askPickiContext(null), null);
  assert.equal(askPickiContext(null, { id: 'custom', title: 'Custom speaker' })?.key, 'purchase:custom');
  const original = readPickiDraft(JSON.stringify({ mode: 'work', composer: { text: 'Main draft' }, productIds: ['favorite'] }));
  const next = updateAskPickiDraft(original, 'product:speaker', (draft) => ({
    ...draft, conversationId: 'chat1', composer: { text: 'Worth buying?' }, productIds: ['other'],
  }));
  assert.deepEqual(readPickiDraft(JSON.stringify(next)), {
    composer: { text: 'Main draft' }, productIds: ['favorite'],
    sheets: { 'product:speaker': { conversationId: 'chat1', composer: { text: 'Worth buying?' }, productIds: ['other'] } },
  });
  assert.equal(next.sheets['purchase:owned1'], undefined);
});

test('contextual sends keep the original prompt and original product while comparing more', () => {
  const owned = { id: 'owned1', title: 'Speaker', productId: 'speaker' };
  const scope = askPickiContext(null, owned);
  assert.deepEqual(askPickiMessage(' 能比较一下吗？ ', scope, ['other', 'speaker']), {
    message: '能比较一下吗？', productIds: ['speaker', 'other'], ownedProductId: 'owned1',
  });
  const standalone = askPickiContext(null, { id: 'custom', title: 'Custom speaker' });
  assert.deepEqual(askPickiMessage('Find compatible accessories', standalone, []), {
    message: 'Find compatible accessories', productIds: [], ownedProductId: 'custom',
  });
});

test('one set of suggestions includes shopping and delegation and a selected skill toggles off', () => {
  const suggestions = pickiSuggestions({ references: 2, cart: 3, hasMemory: true });
  assert.ok(suggestions.some(({ prompt }) => prompt === 'Compare the products I attached.'));
  assert.ok(suggestions.some(({ prompt }) => prompt === 'Watch the price of the products I attached.'));
  assert.equal(togglePickiSkill('price', 'price'), undefined);
  assert.equal(togglePickiSkill('compare', 'price'), 'price');
});
