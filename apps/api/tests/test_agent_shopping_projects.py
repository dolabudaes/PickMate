from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from app import db, task_store, task_worker
from app.main import create_app
from app.services import task_schedule_language


SPEAKER = 'B073W1R4XQ'


@pytest.fixture
def shopper(monkeypatch, tmp_path):
    monkeypatch.setattr(db, 'APP_DB_PATH', tmp_path / 'projects.sqlite3')
    monkeypatch.setenv('APP_ENV', 'production')
    monkeypatch.setenv('PICKMATE_PUBLIC_ORIGIN', 'https://pickmate.test')
    monkeypatch.setenv('PICKMATE_REGISTRATION_OPEN', 'true')
    monkeypatch.setenv('PICKI_AGENT_MODE', 'deterministic')
    with TestClient(create_app(), base_url='https://pickmate.test', headers={'Origin': 'https://pickmate.test'}) as client:
        first = client.post('/auth/register', json={'username': 'project-shopper', 'password': 'a reliable test password'}).raise_for_status().json()
        owner = first['account']['session_id']
        conversation = client.post(f'/sessions/{owner}/conversations', json={}).raise_for_status().json()['id']
        yield client, owner, conversation


def post(client, owner, conversation, message, **fields):
    return client.post('/picki/turn', json={
        'session_id': owner, 'conversation_id': conversation, 'time_zone': 'America/New_York', 'message': message, **fields,
    }).raise_for_status().json()['agent_delegation']


def test_home_audio_goal_persists_an_editable_catalog_plan(shopper):
    client, owner, conversation = shopper
    client.post('/shopping/cart', json={'session_id': owner, 'product_id': SPEAKER}).raise_for_status()
    wording = 'Help me plan a home audio setup with a total budget of $500.'
    answer = post(client, owner, conversation, wording)
    assert answer['status'] == 'plan_created'
    plan_id = answer['plan_id']
    detail = client.get(f'/shopping-plans/{plan_id}', params={'session_id': owner}).raise_for_status().json()
    assert detail['name'] == 'Home audio setup' and detail['budget_minor'] == 50000
    assert len(detail['items']) >= 2 and detail['allocated_minor'] <= detail['budget_minor']
    assert detail['items'][0]['candidate_ids'][0] == SPEAKER
    assert all(item['candidates'] and all(p['reference_price_minor'] <= item['budget_minor'] for p in item['candidates']) for item in detail['items'])
    assert post(client, owner, conversation, wording)['plan_id'] == plan_id
    restored = client.get(f'/sessions/{owner}/conversations/{conversation}').raise_for_status().json()['state']
    assert restored['messages'][-1]['planId'] == plan_id
    item_id = detail['items'][0]['id']
    watch = client.post(f'/shopping-plans/{plan_id}/items/{item_id}/delegate', json={
        'session_id': owner, 'kind': 'price_tracking', 'product_id': SPEAKER, 'target_price_minor': 20000,
    }).raise_for_status().json()
    assert watch['plan']['items'][0]['tasks'][0]['id'] == watch['task']['id']
    changed = client.patch(f'/shopping-plans/{plan_id}', json={'session_id': owner, 'budget_minor': 60000}).raise_for_status().json()
    assert changed['budget_minor'] == 60000


def test_next_friday_reminder_resolves_in_shopper_timezone(shopper):
    client, owner, conversation = shopper
    task = post(client, owner, conversation, 'Remind me next Friday to decide which speaker to buy.')['task']
    zone = ZoneInfo('America/New_York')
    today = datetime.now(zone).date()
    due = datetime.fromisoformat(task['due_at']).astimezone(zone)
    assert due.date() == today + timedelta(days=11 - today.weekday())
    assert due.hour == 9 and task['title'] == 'Choose a speaker'


def test_home_audio_plan_uses_remembered_item_budget_as_a_preference(shopper):
    client, owner, conversation = shopper
    client.post('/picki/turn', json={
        'session_id': owner, 'conversation_id': conversation,
        'message': 'Remember that I usually spend less than $150.',
    }).raise_for_status()
    answer = post(client, owner, conversation, 'Help me put together a home audio setup under $500.', tool='planner')
    detail = client.get(f"/shopping-plans/{answer['plan_id']}", params={'session_id': owner}).raise_for_status().json()
    speakers = detail['items'][0]['candidates']
    assert speakers[0]['reference_price_minor'] <= 15000
    assert detail['budget_minor'] == 50000 and any(candidate['reference_price_minor'] > 15000 for candidate in speakers)


def test_monthly_calendar_reminder_keeps_end_of_month_clock_through_dst_snooze_and_cancel(shopper, monkeypatch):
    client, owner, conversation = shopper
    zone = ZoneInfo('America/New_York')
    current = [datetime(2027, 1, 31, 10, tzinfo=zone).astimezone(timezone.utc)]

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return current[0].astimezone(tz) if tz else current[0].replace(tzinfo=None)

    monkeypatch.setattr(task_schedule_language, 'datetime', Clock)
    monkeypatch.setattr(task_store, 'now_iso', lambda: current[0].isoformat())
    monkeypatch.setattr(task_worker, 'now_iso', lambda: current[0].isoformat())
    task = post(client, owner, conversation, 'Remind me every month to check whether I need to restock.')['task']
    assert task['title'] == 'Restock check' and task['cadence_months'] == 1
    assert task['cadence_days'] is None and task['due_at'] == '2027-02-28T14:00:00+00:00'
    current[0] = datetime.fromisoformat(task['due_at'])
    assert task_worker.run_once()
    detail = client.get(f"/agent/tasks/{task['id']}", params={'session_id': owner}).raise_for_status().json()
    assert detail['task']['next_run_at'] == '2027-03-31T13:00:00+00:00'
    snoozed = post(client, owner, conversation, 'Delay the reminder two days')['task']
    assert snoozed['id'] == task['id'] and snoozed['next_run_at'] == '2027-04-02T13:00:00+00:00'
    current[0] = datetime.fromisoformat(snoozed['next_run_at'])
    assert task_worker.run_once()
    detail = client.get(f"/agent/tasks/{task['id']}", params={'session_id': owner}).raise_for_status().json()
    assert detail['task']['next_run_at'] == '2027-04-30T13:00:00+00:00'
    cancelled = post(client, owner, conversation, f"Cancel reminder {task['id']}.")['task']
    assert cancelled['status'] == 'completed' and cancelled['next_run_at'] is None
    current[0] = datetime(2027, 5, 1, tzinfo=timezone.utc)
    assert not task_worker.run_once()
    notices = client.get('/agent/home', params={'session_id': owner}).raise_for_status().json()['notifications']
    assert len([notice for notice in notices if notice['task_id'] == task['id']]) == 2


def test_purchase_and_return_check_are_linked_without_creating_a_return_deadline(shopper):
    client, owner, conversation = shopper
    wording = 'I bought this speaker today for $199. Remind me to check the return deadline in 25 days.'
    result = post(client, owner, conversation, wording, product_ids=[SPEAKER])
    task = result['task']
    assert result['status'] == 'created' and task['kind'] == 'reminder'
    assert task['asset_id'] == result['asset_id'] and task['product_id'] == SPEAKER
    owned = client.get(f"/agent/assets/{result['asset_id']}", params={'session_id': owner}).raise_for_status().json()
    current = datetime.now(ZoneInfo('America/New_York')).date()
    assert owned['catalog_product_id'] == SPEAKER and owned['amount_minor'] == 19900 and owned['currency'] == 'USD'
    assert owned['purchased_on'] == current.isoformat() and owned['return_by'] is None
    assert datetime.fromisoformat(task['due_at']).astimezone(ZoneInfo('America/New_York')).date() == current + timedelta(days=25)
    repeated = post(client, owner, conversation, wording, tool='care', product_ids=[SPEAKER])
    assert repeated['task']['id'] == task['id'] and repeated['asset_id'] == owned['id']
    assert len(client.get('/agent/assets', params={'session_id': owner}).raise_for_status().json()) == 1


def test_purchased_catalog_product_can_be_price_watched_in_simulated_market(shopper, monkeypatch):
    client, owner, conversation = shopper
    monkeypatch.setenv('PICKMATE_OFFER_MODE', 'simulated')
    purchase = post(client, owner, conversation, 'I bought this speaker today for $199. Remind me to check the return deadline in 25 days.', product_ids=[SPEAKER])
    watch = post(client, owner, conversation, 'Watch this speaker and alert me below $199.', tool='price', owned_product_id=purchase['asset_id'])['task']
    assert watch['asset_id'] == purchase['asset_id'] and watch['product_id'] == SPEAKER
    assert watch['target_price_minor'] == 19900 and watch['quote_mode'] == 'simulated'
    assert watch['current_price_minor'] is not None


def test_purchase_followup_does_not_save_half_a_request_when_task_capacity_is_full(shopper, monkeypatch):
    client, owner, conversation = shopper
    monkeypatch.setattr(task_store, 'MAX_SCHEDULED_TASKS', 0)
    result = post(client, owner, conversation, 'I bought this speaker today for $199. Remind me to check the return deadline in 25 days.', product_ids=[SPEAKER])
    assert result['status'] == 'clarification' and 'more than' in result['message']
    assert client.get('/agent/assets', params={'session_id': owner}).raise_for_status().json() == []


def test_compatible_accessories_uses_catalog_input_evidence_and_explicit_product(shopper):
    client, owner, conversation = shopper
    request = 'Help me find compatible accessories for this speaker.'
    without_product = post(client, owner, conversation, request, tool='care')
    assert without_product['status'] == 'clarification'
    result = post(client, owner, conversation, request, tool='care', product_ids=[SPEAKER])
    output = result['structured_response']
    assert output['key_facts'][0]['text'].startswith('DIGITAL / ANALOG INPUTS')
    assert {item['product_id'] for item in output['product_refs']} == {'B01MDKJXCH', 'B01N75TWSA'}
    assert 'both devices' in result['message']


def test_plan_purchase_and_reminder_records_cannot_be_opened_by_another_account(shopper):
    client, owner, conversation = shopper
    plan = post(client, owner, conversation, 'Help me plan a home audio setup with a total budget of $500.')
    care = post(client, owner, conversation, 'I bought this speaker today for $199. Remind me to check the return deadline in 25 days.',
                product_ids=[SPEAKER])
    with TestClient(client.app, base_url='https://pickmate.test', headers={'Origin': 'https://pickmate.test'}) as other:
        account = other.post('/auth/register', json={'username': 'other-project-shopper', 'password': 'a different test password'}).raise_for_status().json()
        query = {'session_id': account['account']['session_id']}
        for path in (f"/shopping-plans/{plan['plan_id']}", f"/agent/assets/{care['asset_id']}", f"/agent/tasks/{care['task']['id']}"):
            assert other.get(path, params=query).status_code == 404
