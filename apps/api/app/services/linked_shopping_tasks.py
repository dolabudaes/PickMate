"""Resolve a price watch and a timed purchase decision from one user request."""

from hashlib import sha256
from datetime import datetime, timezone
import re

from fastapi import HTTPException
from pydantic import ValidationError

from ..db import AUTHORIZED_CATEGORY, encode_json, product_one
from ..task_store import create_linked_tasks
from .conversation_context import save_context
from .task_schedule_language import IANA_ZONE, RELATIVE_DATE, reminder_title, strip_reminder_timing

REMINDER_REQUEST = re.compile(r'\bremind me\b|\b(?:set|create|schedule) a reminder\b|提醒我', re.I)
SEPARATOR = re.compile(r'[,，;；。]|\b(?:and(?:\s+then)?|then|also)\b|然后|另外|并(?:且|在|于)?|以及', re.I)
CONDITIONAL_ALERT = re.compile(r'^\s*(?:when|if)\b|^(?:等到|如果|降到|低于)', re.I)
NEGATION = re.compile(r"\b(?:do not|don['’]t|never)\b|(?:不要|不用|别)\s*$", re.I)
WATCH_GROUP = re.compile(
    r"\b(?:these|those)(?:\s+(?P<english>[2-9]|two|three|four|five|six|seven|eight|nine)\b)?"
    r"|[这那]些|[这那](?:(?P<chinese>[2-9二两三四五六七八九])|几)[款个件]", re.I,
)
CATALOG_DOMAINS = (
    (re.compile(r'\bspeakers?\b|音响|音箱', re.I), ('speaker',)),
    (re.compile(r'\bsound\s*bars?\b|回音壁|条形音箱', re.I), ('soundbar', 'sound bar')),
    (re.compile(r'\b(?:headphones?|earbuds?|headsets?)\b|耳机', re.I), ('headphones', 'earbuds', 'headset')),
    (re.compile(r'\bcables?\b|线材|连接线', re.I), ('cables', 'optical')),
)


def requested_catalog_domain(text):
    for pattern, labels in reversed(CATALOG_DOMAINS):
        if pattern.search(text):
            return labels
    return ()


def catalog_ids_in_domain(product_ids, labels):
    if not labels:
        return list(product_ids)
    return [product_id for product_id in product_ids if (
        (row := product_one("SELECT json_extract(data,'$.categories') AS path FROM products WHERE main_category=? AND product_id=?",
                            (AUTHORIZED_CATEGORY, product_id)))
        and any(label in (row['path'] or '').casefold() for label in labels)
    )]


def compared_watch_group(text, attachments, context):
    """Resolve a plural reference to the exact recorded comparison or ask for selection."""
    from .task_delegation import ITEM_COUNTS

    match = WATCH_GROUP.search(text)
    if not match:
        return None
    ids = attachments or (context.get('compared_product_ids') if context.get('shopping_goal') == 'compare' else []) or []
    count = (match['english'] or match['chinese'] or '').casefold()
    expected = int(count) if count.isdecimal() else ITEM_COUNTS.get(count)
    if not 2 <= len(ids) <= 5 or (expected is not None and len(ids) != expected):
        return []
    return ids


def clauses(text):
    from .task_delegation import explicit_kind

    candidates = []
    for remind in REMINDER_REQUEST.finditer(text):
        boundaries = list(SEPARATOR.finditer(text, 0, remind.start()))
        if not boundaries:
            continue
        cue = boundaries[-1]
        watch = text[:cue.start()].strip(' ,，;；。')
        reminder = text[cue.end():].strip(' ,，;；。')
        tail = text[remind.end():].strip(' ,，;；。')
        lead = text[cue.end():remind.start()]
        if explicit_kind(watch) == 'price_tracking' and not (CONDITIONAL_ALERT.search(tail) or NEGATION.search(lead)):
            candidates.append((watch, reminder))
    if not candidates:
        for cue in SEPARATOR.finditer(text):
            reminder = text[:cue.start()].strip(' ,，;；。')
            watch = text[cue.end():].strip(' ,，;；。')
            if explicit_kind(reminder) == 'reminder' and explicit_kind(watch) == 'price_tracking':
                candidates.append((watch, reminder))
                break
    return candidates


def pending_linked_request(session_id, conversation_id, text, context, attachments, timezone_name, tool, *, request_id=None):
    from .task_delegation import (
        CANCEL, LINK, REMINDER_DATE, SKU, cart_watch_products, constraint_fields, find_listing,
        is_price_threshold_reply, product_name_hint, reminder_fields,
    )

    choices = clauses(text)
    if len(choices) > 1:
        return {'status': 'clarification', 'message': 'I found more than one reminder. Tell me which reminder goes with this watch.'}
    split = choices[0] if choices else None
    pending = context.get('pending_linked_task') if not split else None
    if pending and CANCEL.fullmatch(text):
        save_pending(session_id, conversation_id, context, None)
        return {'status': 'clarification', 'message': 'I cleared the unfinished watch and reminder.'}
    if not split and not pending:
        return None
    zone_answer = IANA_ZONE.fullmatch(text.strip())
    schedule_answer = bool(RELATIVE_DATE.search(text) or REMINDER_DATE.search(text)) and not REMINDER_REQUEST.search(text)
    if split:
        watch_text, reminder_text = split
        pending = {'watch': watch_text, 'reminder': reminder_text, 'attachments': attachments, 'timezone': timezone_name}
    elif tool in {None, 'price', 'reminders'} and (zone_answer or schedule_answer or attachments or is_price_threshold_reply(text)):
        pending = dict(pending)
        if attachments:
            pending['attachments'] = attachments
        if zone_answer:
            pending['timezone'] = zone_answer.group()
        elif timezone_name and not pending.get('timezone'):
            pending['timezone'] = timezone_name
        if schedule_answer:
            pending['schedule_reply'] = text
        if is_price_threshold_reply(text):
            pending['watch'] += f' {text}'
    else:
        return None
    if not conversation_id:
        return {'status': 'clarification', 'message': 'Open a Picki conversation to set up the related watch and reminder together.'}

    def clarify(message):
        save_pending(session_id, conversation_id, context, pending)
        return {'status': 'clarification', 'message': message}

    watch_text, reminder_text = pending['watch'], pending['reminder']
    constraints = constraint_fields(watch_text)
    if not (constraints.get('target_price_minor') or constraints.get('threshold_percent')):
        return clarify('What target price or percentage drop should I watch for?')
    ids = pending.get('attachments') or []
    from .task_delegation import CART_REFERENCE
    if CART_REFERENCE.search(watch_text) and not (LINK.search(watch_text) or SKU.search(watch_text)):
        labels = requested_catalog_domain(watch_text)
        ids = cart_watch_products(session_id, watch_text, ids, catalog_labels=labels)
        if not ids:
            return clarify('Select the exact products from your cart for the watch and reminder.')
    elif not (LINK.search(watch_text) or SKU.search(watch_text)):
        compared = compared_watch_group(watch_text, ids, context)
        if compared == []:
            return clarify('Select the exact products for the watch and reminder.')
        if compared:
            ids = compared
    watch = {'kind': 'price_tracking', **constraints}
    if 1 <= len(ids) <= 5:
        watch.update({'product_id': ids[0]} if len(ids) == 1 else {'product_ids': ids})
    elif len(ids) > 5:
        return clarify('Choose up to five products for this Price Watch.')
    else:
        try:
            product, url, _ = find_listing(watch_text, None, session_id, conversation_id, product_name_hint(watch_text))
        except ValueError as error:
            return clarify(str(error))
        if product:
            ids = [product['id']]
            watch['product_id'] = product['id']
        elif url:
            watch['product_url'] = url
        else:
            return clarify('Attach the products or paste a supported listing link for the Price Watch.')

    subject = REMINDER_REQUEST.split(reminder_text, maxsplit=1)[-1]
    subject = REMINDER_DATE.sub(' ', subject)
    try:
        subject = strip_reminder_timing(subject)
        timing = reminder_fields(pending.get('schedule_reply') or reminder_text, pending.get('timezone'))
    except ValueError as error:
        return clarify(str(error))
    if not timing.get('due_at'):
        return clarify('What date and local time should I set for the reminder?')
    due = datetime.fromisoformat(timing['due_at'])
    if due.tzinfo is None:
        from zoneinfo import ZoneInfo
        due = due.replace(tzinfo=ZoneInfo(timing.get('timezone') or 'UTC'))
    if due.astimezone(timezone.utc) <= datetime.now(timezone.utc):
        return clarify('Choose a reminder time in the future.')
    subject = reminder_title(subject) if subject else 'Review watched items'
    reminder = {'kind': 'reminder', 'title': subject[:160], **{
        key: value for key, value in timing.items() if key in {'due_at', 'timezone', 'cadence_days', 'cadence_months'}
    }}
    if len(ids) == 1:
        reminder['product_id'] = ids[0]
    request = [conversation_id, watch, reminder]
    if request_id:
        request.append(request_id)
    group = sha256(encode_json(request).encode()).hexdigest()
    documents = [{**task, 'idempotency_key': f'linked:{group}:{index}'} for index, task in enumerate((watch, reminder))]
    try:
        tasks = create_linked_tasks(session_id, documents, conversation_id, group)
    except (ValidationError, ValueError, HTTPException) as error:
        if isinstance(error, HTTPException) and error.status_code not in {404, 409, 422}:
            raise
        return clarify(error.detail if isinstance(error, HTTPException) else str(error))
    save_pending(session_id, conversation_id, context, None)
    show_at = datetime.fromisoformat(reminder['due_at']).strftime('%Y-%m-%d %H:%M')
    zone = reminder.get('timezone') or (datetime.fromisoformat(reminder['due_at']).strftime('%z') or 'UTC')
    message = f'I saved a Price Watch and a linked reminder for {show_at} ({zone}).'
    if tasks[0]['status'] == 'active' and tasks[0]['current_price_minor'] is None:
        quote_source = 'simulated' if tasks[0]['quote_mode'] == 'simulated' else 'verified'
        message += f' The watch is waiting for its first {quote_source} quote.'
    elif tasks[0]['status'] == 'active' and tasks[0]['quote_mode'] == 'simulated':
        message += ' I recorded the first simulated quote and will keep checking.'
    return {'status': 'created', 'message': message,
            'task': tasks[0], 'tasks': tasks, 'product_ids': ids}


def save_pending(session_id, conversation_id, context, value):
    if conversation_id:
        if value is None:
            context.pop('pending_linked_task', None)
        else:
            context['pending_linked_task'] = value
        save_context(conversation_id, session_id, context)
