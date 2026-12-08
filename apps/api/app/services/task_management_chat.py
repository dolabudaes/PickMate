"""Resolve task updates to owner-scoped records before changing scheduler state."""

from datetime import datetime
from hashlib import sha256
import re

from fastapi import HTTPException
from pydantic import ValidationError

from ..db import decode_json, encode_json, one
from ..task_models import REMINDERS, TaskPatch
from ..task_store import list_tasks, owned, recent_task_runs, transaction, update_task, update_task_statuses
from .linked_shopping_tasks import REMINDER_REQUEST, catalog_ids_in_domain, requested_catalog_domain
from .products import get_product
from .task_schedule_language import relative_schedule

TARGET_EDIT = re.compile(r"\b(?:change|update|set|lower|raise)\b.{0,35}\b(?:target price|price target|price alert)\b|(?:改|调|设).{0,8}(?:目标价|提醒价)|(?:目标价|提醒价).{0,8}(?:改|调整|设)", re.I)
CONTEXT_REFERENCE = r"(?:it|them|these|those|(?:this|that|the current)(?:\s+(?:items?|products?|tasks?|watches?))?)"
CONTEXTUAL_TARGET_EDIT = re.compile(
    rf"(?:(?:please|could you|can you|would you)\s+)*(?:(?:for|on)\s+{CONTEXT_REFERENCE}\s*,?\s+)?"
    rf"(?:change|update|set|lower|raise)\s+(?:(?:the|its|their|this|that|my|our)\s+)?(?:target price|price target|price alert)"
    rf"(?:\s+(?:for|on)\s+{CONTEXT_REFERENCE})?(?:\s+(?:to|at))?(?:\s+(?:under|below|less than|at most|up to|at or below))?(?:\s+please)?"
    r"|(?:(?:请|帮我|麻烦你|能不能|可以)\s*)*(?:把|将)\s*(?:(?:它(?:们)?|[这那][款件个组])(?:商品|产品|任务|监控)?的)?"
    r"(?:目标价格?|提醒价格?)\s*(?:改|调整?|设定|设置)(?:成|为|到|至)?"
    r"|(?:(?:请|帮我|麻烦你)\s*)*(?:改|调整?|设定|设置)\s*(?:(?:它(?:们)?|[这那][款件个组])(?:商品|产品|任务|监控)?的)?"
    r"(?:目标价格?|提醒价格?)(?:成|为|到|至)?", re.I,
)
TASK_STATUS = (
    (re.compile(r"\b(?:pause|suspend)\b.{0,48}\b(?:tracking|tasks?|watches?|reminders?)\b|暂停.{0,18}(?:任务|追踪|跟踪|监控|提醒)", re.I), "paused"),
    (re.compile(r"\b(?:resume|restart)\b.{0,48}\b(?:tracking|tasks?|watches?|reminders?)\b|(?:恢复|继续).{0,18}(?:任务|追踪|跟踪|监控|提醒)", re.I), "active"),
    (re.compile(r"\b(?:stop|end|cancel|complete)\b.{0,48}\b(?:tracking|tasks?|watches?|reminders?)\b|(?:结束|停止|取消|完成).{0,18}(?:任务|追踪|跟踪|监控|提醒)", re.I), "completed"),
)
TASK_LIST = re.compile(r"^\s*(?:list|show|what are) (?:all )?(?:me )?my (?:(?:active|shopping) )?tasks\b|^\s*(?:查看|列出|显示)(?:我(?:的)?)?(?:进行中(?:的)?|购物)?任务", re.I)
RECENT_WORK = re.compile(r"\b(?:what (?:have|did) you (?:do|done)|(?:show|review) (?:me )?(?:your|my|the) recent (?:shopping )?(?:activity|results|work))\b|最近.{0,8}(?:做了什么|做过什么|任务结果|执行结果|做了哪些)", re.I)
TASK_ID = re.compile(r"\b[a-f0-9]{32}\b", re.I)
SNOOZE = re.compile(r"^\s*(?:(?:please|could you|can you)\s+)*(?:snooze|postpone|delay)\b.{0,60}\b(?:task|reminder)\b|(?:推迟|延后).{0,20}提醒|提醒.{0,24}(?:推迟|延后)", re.I)
REMINDER_TERM = re.compile(r"\breminders?\b|提醒", re.I)
PRICE_TERM = re.compile(r"\b(?:price|tracking|watches?)\b|价格|追踪|跟踪|监控", re.I)
EXPLICIT_PRICE = re.compile(r"\bprice\b|价格|价位", re.I)
EXPLICIT_STOCK = re.compile(r"\b(?:stock|availability)\b|库存|到货", re.I)
EXPLICIT_NEED = re.compile(r"\bsmart watch\b|智能监控|需求监控", re.I)
SMART_CONDITIONS_EDIT = re.compile(r"^\s*(?:please\s+)?(?:change|adjust|update|set(?!\s+(?:up|a|another)\b)|lower|raise)\b.{0,120}\b(?:budget|maximum price|price limit|target price|rating)\b", re.I)
BULK = re.compile(r"\b(?:all|every)\b|所有|全部", re.I)
EXCLUSIONS = re.compile(r"\b(?:except|excluding|apart from|other than|but not|leave out)\b|除了|除去|除外|不包括|保留", re.I)
UNQUALIFIED_WATCH = re.compile(r"\b(?:all|every)\s+(?:(?:my|the|active)\s+)*(?:price\s+)?(?:tracking|watches?)\b|(?:所有|全部)(?:的)?(?:价格)?(?:监控|追踪|跟踪)", re.I)
MEMBER_CHANGE = re.compile(r"\b(?:remove|stop (?:tracking|watching)|drop|skip)\b|不用关注|不再关注|不用追踪|不再追踪|移除|删掉", re.I)
ORDINAL = re.compile(r"\b(first|second|third|fourth|fifth)\b|第([一二三四五1-5])", re.I)
ORDINALS = {value: index for index, value in enumerate(('first', 'second', 'third', 'fourth', 'fifth'))}
ORDINALS.update({key: index for index, key in enumerate('一二三四五')})


def mutate_conversation_task(session_id, conversation_id, text, timezone_name=None, *, attached_product_ids=()):
    from .task_delegation import LINK, PRICE, SKU, need_watch_fields, price_in_cents, reminder_fields, target_is_exclusive

    if RECENT_WORK.search(text):
        runs = recent_task_runs(session_id)
        message = '\n'.join(f"• {run['title']} · {run['status']}: {run['message'] or 'Execution recorded.'}" for run in runs)
        return {'status': 'updated', 'message': f'Recent task runs:\n{message}' if runs else 'I have no execution results to show yet.', 'activity': runs}
    if TASK_LIST.search(text):
        tasks = list_tasks(session_id)
        active_only = bool(re.search(r"\bactive tasks\b|进行中", text, re.I))
        tasks = [task for task in tasks if not active_only or task["status"] == "active"][:8]
        listings = '\n'.join(f"• {task['title']} ({task['status']})" for task in tasks)
        title = 'active' if active_only else 'latest'
        return {'status': 'updated', 'message': f'Here are your {title} shopping tasks:\n{listings}' if tasks else f'You have no {"active " if active_only else ""}shopping tasks.', 'tasks': tasks}

    smart_edit = SMART_CONDITIONS_EDIT.search(text) if EXPLICIT_NEED.search(text) else None
    target_edit = None if smart_edit else TARGET_EDIT.search(text)
    status_match, status = next(((match, value) for pattern, value in TASK_STATUS if (match := pattern.search(text))), (None, None))
    snooze = SNOOZE.search(text)
    ordinal = ORDINAL.search(text)
    member_edit = bool(ordinal and MEMBER_CHANGE.search(text))
    if not (target_edit or smart_edit or status or snooze or member_edit):
        return None
    # A reminder's subject describes what to do in the future. It is not a command to mutate a watch now.
    reminder_request = REMINDER_REQUEST.search(text)
    actions = (target_edit, smart_edit, status_match, snooze, ordinal if member_edit else None)
    if reminder_request and all(reminder_request.start() <= action.start() for action in actions if action):
        return None
    if member_edit:
        status = None
    reminder_only = bool(snooze or (status and REMINDER_TERM.search(text) and not PRICE_TERM.search(text)))
    price_only = bool(target_edit or member_edit or (status and (
        EXPLICIT_PRICE.search(text) or (BULK.search(text) and UNQUALIFIED_WATCH.search(text))
    ) and not REMINDER_TERM.search(text)))
    specific_kinds = None
    if price_only:
        specific_kinds = {'price_tracking'}
    elif reminder_only:
        specific_kinds = REMINDERS
    elif status and EXPLICIT_STOCK.search(text):
        specific_kinds = {'stock_tracking'}
    elif smart_edit or (status and EXPLICIT_NEED.search(text)):
        specific_kinds = {'need_watch'}
    tasks = list_tasks(session_id)
    if status in {'paused', 'completed'} or target_edit or smart_edit or snooze or member_edit:
        tasks = [task for task in tasks if task['status'] != 'completed']
    cards = {task['id']: task for task in tasks if (specific_kinds is None or task['kind'] in specific_kinds)
             and (not member_edit or task.get('product_ids'))}
    attached = set(attached_product_ids) if target_edit else set()
    if attached:
        cards = {key: task for key, task in cards.items() if attached == set(
            task.get('product_ids') or ([task['product_id']] if task.get('product_id') else [])
        )}
    if not cards:
        return {'status': 'clarification', 'message': 'I couldn\'t find an applicable task in My Tasks.'}

    if status and price_only and BULK.search(text):
        if EXCLUSIONS.search(text) or status == 'completed':
            return {'status': 'clarification', 'message': 'Which watches should I change? Select the exact watches you want to update.'}
        return update_matching_watches(session_id, text, status, cards.values())

    history = conversation_messages(session_id, conversation_id)
    current_ids = {task['id'] for task in cards.values() if conversation_id and task.get('conversation_id') == conversation_id}
    for message in history:
        entries = message.get('agentTasks') or ([message['agentTask']] if message.get('agentTask') else [])
        current_ids.update(task['id'] for task in entries if isinstance(task, dict) and task.get('id') in cards)
    if attached:
        current_ids = set(cards)
    lower = text.casefold()
    explicit_task_ids = {value.casefold() for value in TASK_ID.findall(text)}
    if explicit_task_ids:
        matches = [key for key in cards if key in explicit_task_ids]
    else:
        matches = [identifier for identifier, item in cards.items() if any(
            isinstance(value, str) and len(value) >= 4 and value.casefold() in lower
            for value in (item.get('product_id'), item.get('product_name'), item.get('title'), item.get('product_url'), *(item.get('product_ids') or ()))
        )]
    contextual_target = not target_edit or bool(CONTEXTUAL_TARGET_EDIT.fullmatch(PRICE.sub(' ', text).strip(' .!?,，。！？')))
    if len(matches) == 1:
        task_id = matches[0]
    elif not matches and contextual_target and len(current_ids) == 1 and not (explicit_task_ids or SKU.search(text) or LINK.search(text)):
        task_id = next(iter(current_ids))
    else:
        return {'status': 'clarification', 'message': 'Which task should I change? Include its exact task ID or open it in My Tasks.'}
    task = cards[task_id]
    changes = {}
    if smart_edit:
        fields = need_watch_fields(text, selected=True)
        if "min_rating" in fields:
            changes.update(min_rating=fields["min_rating"], rating_exclusive=fields["rating_exclusive"])
        if (price := price_in_cents(text)) is not None and len(PRICE.findall(text)) == 1:
            changes['target_price_minor'] = price
        if not changes:
            return {'status': 'clarification', 'message': 'Give me the new budget or rating, such as $100 or a rating above 4.7.'}
    if target_edit:
        price = price_in_cents(text)
        if price is None or len(PRICE.findall(text)) != 1:
            return {'status': 'clarification', 'message': 'Include one new target price, such as “change the target price to $180”.'}
        changes['target_price_minor'] = price
    if 'target_price_minor' in changes and (exclusive := target_is_exclusive(text)) is not None:
        changes['target_exclusive'] = exclusive
    if status:
        changes['status'] = status
    if snooze:
        try:
            original = datetime.fromisoformat(task['next_run_at'] or task['due_at'])
            zone = task.get('timezone') or timezone_name or 'UTC'
            schedule = relative_schedule(text, zone, postpone_from=original) or reminder_fields(text, zone)
        except ValueError as error:
            return {'status': 'clarification', 'message': str(error)}
        if not schedule.get('due_at'):
            return {'status': 'clarification', 'message': 'What date and time should I snooze the reminder until?'}
        changes['snoozed_until'] = datetime.fromisoformat(schedule['due_at'])
        if schedule.get('timezone'):
            changes['timezone'] = schedule['timezone']
    try:
        patch = TaskPatch(session_id=session_id, **changes)
    except ValidationError:
        return {'status': 'clarification', 'message': 'Check the amount or rating and try again.'}
    remove = None
    try:
        if member_edit:
            label = (ordinal[1] or ordinal[2]).casefold()
            index = int(label) - 1 if label.isdecimal() else ORDINALS[label]
            changed, remove = update_ordinal_member(task, patch, conversation_id, history, text, index, bool(explicit_task_ids))
        else:
            changed = update_task(task_id, patch)
    except HTTPException as error:
        if error.status_code not in {404, 409, 422}:
            raise
        return {'status': 'unsupported', 'message': error.detail}
    if remove:
        product = get_product(remove)
        return {'status': 'updated', 'message': f"Stopped watching {product['name'] if product else remove}. The remaining products are still in this watch.",
                'task': changed, 'removed_product_id': remove}
    return {'status': 'updated', 'message': 'Task updated. Its current status and history are available in My Tasks.', 'task': changed}


def update_ordinal_member(task, patch, conversation_id, history, text, index, explicit_task):
    task_id = task['id']
    latest = history[-1] if history else {}
    anchor = latest.get('id')
    request = sha256(encode_json([task_id, anchor, text]).encode()).hexdigest()
    with transaction(write=True) as conn:
        row = conn.execute('SELECT state_json FROM picki_conversations WHERE id=? AND session_id=?', (conversation_id, patch.session_id)).fetchone()
        if not row:
            raise HTTPException(422, 'Open the conversation showing this watch before removing a numbered product.')
        state = decode_json(row['state_json'], {})
        marks = state.get('ordinalWatchRemovals') or {}
        current_messages = state.get('messages') or []
        current_anchor = current_messages[-1].get('id') if current_messages else None
        if current_anchor != anchor:
            raise HTTPException(409, 'The conversation changed. Check the watch and try again.')
        remove = marks.get(request)
        if not remove and len(history) >= 2 and history[-2].get('text', '').strip() == text:
            previous = latest.get('agentTask') or {}
            if previous.get('id') == task_id:
                remove = latest.get('removedProductId')
        if not remove:
            latest_tasks = latest.get('agentTasks') or [latest.get('agentTask')]
            shown = next((item for item in latest_tasks if isinstance(item, dict) and item.get('id') == task_id), None)
            if not explicit_task and not shown:
                raise HTTPException(422, 'Which watch does that position refer to? Include the task ID or open it in My Tasks.')
            products = (shown or {}).get('product_ids') or decode_json(owned(conn, patch.session_id, task_id)['product_ids'], [])
            if len(products) <= index:
                raise HTTPException(422, 'That position is outside the saved watch. Include the product ID you want to remove.')
            remove = products[index]
        changed = update_task(task_id, patch, conn=conn, remove_product_id=remove)
        marks[request] = remove
        state['ordinalWatchRemovals'] = dict(list(marks.items())[-12:])
        conn.execute('UPDATE picki_conversations SET state_json=? WHERE id=? AND session_id=?',
                     (encode_json(state), conversation_id, patch.session_id))
        return changed, remove


def conversation_messages(session_id, conversation_id):
    row = one('SELECT state_json FROM picki_conversations WHERE id=? AND session_id=?', (conversation_id, session_id)) if conversation_id else None
    state = decode_json(row['state_json'], {}) if row else {}
    messages = state.get('messages') if isinstance(state, dict) else None
    return [entry for entry in messages if isinstance(entry, dict)] if isinstance(messages, list) else []


def update_matching_watches(session_id, text, status, tasks):
    domain = requested_catalog_domain(text)
    if not domain and not UNQUALIFIED_WATCH.search(text):
        return {'status': 'clarification', 'message': 'Which products should I use to find the watches you want to change?'}
    matches = []
    for task in tasks:
        if task['status'] not in ({'active', 'blocked', 'failed'} if status == 'paused' else {'paused'}):
            continue
        ids = task.get('product_ids') or ([task['product_id']] if task.get('product_id') else [])
        if not domain or (ids and len(catalog_ids_in_domain(ids, domain)) == len(ids)):
            matches.append(task['id'])
    if not matches:
        return {'status': 'clarification', 'message': 'I found no applicable Price Watches for that selection.'}
    try:
        changed = update_task_statuses(session_id, matches, status)
    except HTTPException as error:
        if error.status_code not in {404, 409, 422}:
            raise
        return {'status': 'unsupported', 'message': error.detail}
    verb = 'Paused' if status == 'paused' else 'Resumed'
    return {'status': 'updated', 'message': f"{verb} {len(changed)} matching Price {'Watch' if len(changed) == 1 else 'Watches'}.",
            'task': changed[0], 'tasks': changed}
