import assert from 'node:assert/strict';
import test from 'node:test';
import { displayListingTitle } from '../lib/format';
import { diversifyDiscovery } from '../lib/homeDiscovery';
import type { Product } from '../types';

function product(id: string, brand: string, name: string, category: string, hasPhoto = true) {
  return { id, brand, name, category, imageUrls: hasPhoto ? ['photo.jpg'] : [] } as Product;
}

test('gives opening products distinct categories and models without losing results', () => {
  const items = [
    product('a', 'Bose', 'SoundLink, black', 'Speakers'),
    product('b', 'Bose', 'SoundLink, white', 'Speakers'),
    product('c', 'JBL', 'Charge 5', 'Speakers'),
    product('d', 'Sony', 'WH-1000XM4', 'Headphones'),
    product('e', 'Denon', 'AVR-X2800H', 'Receivers', false),
  ];
  const result = diversifyDiscovery(items, new Set(['bose']));
  assert.deepEqual(result.map(({ id }) => id), ['a', 'd', 'c', 'e', 'b']);
});

test('reordering is bounded to the first catalog page', () => {
  const items = Array.from({ length: 30 }, (_, index) => product(String(index), 'Brand', `Item ${index}`, 'Speakers'));
  assert.deepEqual(diversifyDiscovery(items, new Set()).slice(24), items.slice(24));
});

test('shortens listing copy and keeps model versions and generic product names', () => {
  assert.equal(displayListingTitle(product('1', 'Anker', 'Anker Soundcore 2 12W Portable Wireless Bluetooth Speaker: Better Bass, IPX7', 'Speakers')),
    'Anker Soundcore 2');
  assert.equal(displayListingTitle(product('2', 'Bose', 'Bose SoundLink Revolve+ (Series II) Portable Bluetooth Speaker, Silver', 'Speakers')),
    'Bose SoundLink Revolve+ II');
  assert.equal(displayListingTitle(product('6', 'Edifier', 'Edifier R1850DB Active Bookshelf Speakers with Bluetooth', 'Speakers')),
    'Edifier R1850DB');
  assert.equal(displayListingTitle(product('3', 'Bose', 'Bose Portable Bluetooth Speaker', 'Speakers')), 'Bose Portable Bluetooth Speaker');
  assert.equal(displayListingTitle(product('4', 'Sony', 'Sony SRS-XB13 - Travel Speaker, Black', 'Speakers')), 'Sony SRS-XB13');
  assert.equal(displayListingTitle(product('5', '', '80W Portable Bluetooth Speaker, Black', 'Speakers')), '80W Portable Bluetooth Speaker');
});
