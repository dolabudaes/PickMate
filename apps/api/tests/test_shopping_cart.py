from sqlite3 import IntegrityError

import pytest

from app import db

from test_production import PASSWORD, browser, register


def cart_product(client):
    return client.get('/products', params={'limit': 1}).json()['items'][0]['id']


def test_cart_quantity_persists_across_idempotent_add_and_account_changes(browser):
    alice = register(browser, 'cart_alice').json()['account']['session_id']
    product = cart_product(browser)
    cart_url = '/shopping/cart'
    item_url = f'{cart_url}/{product}'
    owner = {'session_id': alice}
    assert browser.post(cart_url, json={**owner, 'product_id': product}).json()['already'] is False
    item = browser.get(cart_url, params=owner).json()[0]
    assert item['quantity'] == 1
    assert item['currency'] == 'USD'
    assert item['merchant'] == 'Amazon'
    assert item['purchase_url'] == f'https://www.amazon.com/dp/{product}'

    assert browser.patch(item_url, json={**owner, 'quantity': 3}).json()['quantity'] == 3
    for invalid in (0, 100, 1.5, True, '4'):
        assert browser.patch(item_url, json={**owner, 'quantity': invalid}).status_code == 422
    assert browser.post(cart_url, json={**owner, 'product_id': product}).json()['already'] is True

    assert browser.post('/auth/logout').status_code == 204
    bob = register(browser, 'cart_bob').json()['account']['session_id']
    assert browser.patch(item_url, json={**owner, 'quantity': 2}).status_code == 403
    assert browser.patch(item_url, json={'session_id': bob, 'quantity': 2}).status_code == 404
    assert browser.delete(item_url, params=owner).status_code == 403
    assert browser.post(f'{item_url}/wishlist', json=owner).status_code == 403
    assert browser.post(f'{item_url}/wishlist', json={'session_id': bob}).status_code == 404
    assert browser.get('/shopping/saves', params={'session_id': bob}).json() == []
    assert browser.post('/auth/logout').status_code == 204
    assert browser.post('/auth/login', json={'username': 'cart_alice', 'password': PASSWORD}).status_code == 200
    assert browser.get(cart_url, params=owner).json()[0]['quantity'] == 3
    assert browser.delete(item_url, params=owner).status_code == 200
    assert browser.get(cart_url, params=owner).json() == []


def test_move_to_wishlist_preserves_existing_favorite_and_supports_retry(browser):
    session_id = register(browser, 'cart_move').json()['account']['session_id']
    product = cart_product(browser)
    owner = {'session_id': session_id}
    item = {**owner, 'product_id': product}
    browser.post('/shopping/cart', json=item).raise_for_status()
    browser.post('/shopping/saves', json={**item, 'reason': 'Matches my receiver'}).raise_for_status()
    endpoint = f'/shopping/cart/{product}/wishlist'

    response = browser.post(endpoint, json=owner)
    response.raise_for_status()
    favorite = response.json()['wishlist_item']
    assert favorite['reason'] == 'Matches my receiver'
    assert browser.get('/shopping/cart', params=owner).json() == []
    assert browser.get('/shopping/saves', params=owner).json() == [favorite]
    assert db.one('SELECT COUNT(*) AS count FROM cart_item_provenance')['count'] == 0
    assert browser.post(endpoint, json=owner).json()['wishlist_item']['id'] == favorite['id']


def test_move_to_wishlist_rolls_back_when_the_wishlist_write_fails(browser):
    session_id = register(browser, 'cart_rollback').json()['account']['session_id']
    product = cart_product(browser)
    owner = {'session_id': session_id}
    cart_url = '/shopping/cart'
    conversation = browser.post(f'/sessions/{session_id}/conversations', json={'title': 'Shopping for speakers'}).json()['id']
    browser.post(cart_url, json={**owner, 'product_id': product, 'source_type': 'chat', 'conversation_id': conversation}).raise_for_status()
    with db.db() as conn:
        conn.execute('''CREATE TRIGGER reject_save BEFORE INSERT ON saved_picks
                        BEGIN SELECT RAISE(ABORT, 'wishlist unavailable'); END''')

    with pytest.raises(IntegrityError, match='wishlist unavailable'):
        browser.post(f'{cart_url}/{product}/wishlist', json=owner)
    assert browser.get(cart_url, params=owner).json()[0]['product_id'] == product
    assert browser.get('/shopping/saves', params=owner).json() == []

    db.execute('DROP TRIGGER reject_save')
    favorite = browser.post(f'{cart_url}/{product}/wishlist', json=owner).json()['wishlist_item']
    assert favorite['product_id'] == product
    assert favorite['conversation_id'] == conversation
    assert browser.get('/shopping/saves', params=owner).json() == [favorite]
    assert browser.get(cart_url, params=owner).json() == []
