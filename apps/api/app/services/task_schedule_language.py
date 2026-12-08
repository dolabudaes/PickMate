"""Parse explicit shopping reminder times in the shopper's local time zone."""

from calendar import monthrange
from datetime import date, datetime, time, timedelta, timezone
import re
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

DAYS = {
    **{name: index for index, name in enumerate(('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'))},
    **{name: index for index, name in enumerate('一二三四五六日')},
    '天': 6,
}
RELATIVE_DATE = re.compile(
    r"\b(?P<english>today|tomorrow|next\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|week))\b"
    r"|(?P<chinese>今天|明天|下(?:个)?(?:周|星期)[一二三四五六日天]?)", re.I,
)
IANA_ZONE = re.compile(r"(?<![\w/])(?:[A-Za-z_]+(?:/[A-Za-z0-9_+\-]+)+|UTC)(?![\w/])")
CLOCK_12 = re.compile(r"\b(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)\b", re.I)
CLOCK_24 = re.compile(r"(?<!\d)(\d{1,2}):(\d{2})(?!\d)")
CLOCK_ZH = re.compile(r"(?:(凌晨|上午|中午|下午|晚上)\s*)?(\d{1,2}|[二三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])(?:点|时)(半|\d{1,2}分?)?")
ZH_NUMBERS = {value: index for index, value in enumerate('零一二三四五六七八九')}
ZH_NUMBERS['两'] = 2
ENGLISH_DAY_COUNTS = {value: index for index, value in enumerate(('one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'), 1)}
POSTPONE_DAYS = re.compile(
    r'\b(?:by\s+)?(?P<english>[1-9]\d{0,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+days?\b'
    r'|(?P<chinese>[1-9]\d{0,2}|[一二两三四五六七八九十])\s*(?:个)?天', re.I,
)
IN_DAYS = re.compile(r"\bin\s+(?P<days>[1-9]\d{0,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+days?\b", re.I)
MONTHLY = re.compile(r"\b(?:monthly|every\s+(?:(?P<months>[1-9]\d?)\s+)?months?)\b", re.I)


def calendar_month(day: date, months: int, anchor_day: int | None = None) -> date:
    year, month_index = divmod(day.year * 12 + day.month - 1 + months, 12)
    return date(year, month_index + 1, min(anchor_day or day.day, monthrange(year, month_index + 1)[1]))


def relative_clock(message: str) -> tuple[time | None, tuple[int, int] | None]:
    if explicit := CLOCK_12.search(message):
        hours, minutes, period = explicit.groups()
        if not 1 <= int(hours) <= 12:
            raise ValueError('Choose a valid reminder time.')
        return time(int(hours) % 12 + (12 if period.lower().startswith('p') else 0), int(minutes or 0)), explicit.span()
    if explicit := CLOCK_24.search(message):
        hours, minutes = explicit.groups()
        return time(int(hours), int(minutes)), explicit.span()
    if explicit := CLOCK_ZH.search(message):
        period, label, minutes = explicit.groups()
        if label.isdecimal():
            hours = int(label)
        elif '十' in label:
            tens, units = label.split('十', maxsplit=1)
            hours = 10 * (ZH_NUMBERS[tens] if tens else 1) + (ZH_NUMBERS[units] if units else 0)
        else:
            hours = ZH_NUMBERS[label]
        if period in {'下午', '晚上'} and 1 <= hours <= 11:
            hours += 12
        elif period == '凌晨' and hours == 12:
            hours = 0
        return time(hours, 30 if minutes == '半' else int((minutes or '0').rstrip('分'))), explicit.span()
    return None, None


def local_wall_time(day: date, clock: time, zone: ZoneInfo) -> datetime:
    naive = datetime.combine(day, clock)
    early = naive.replace(tzinfo=zone, fold=0)
    late = naive.replace(tzinfo=zone, fold=1)
    if early.utcoffset() != late.utcoffset():
        raise ValueError('That local time falls in a daylight-saving transition. Choose another time or include a UTC offset.')
    return early


def relative_schedule(message: str, timezone_name: str | None, *, postpone_from: datetime | None = None) -> dict:
    match = RELATIVE_DATE.search(message)
    offset = POSTPONE_DAYS.search(message) if postpone_from is not None and not match else None
    elapsed = IN_DAYS.search(message) if not match and not offset else None
    monthly = MONTHLY.search(message) if postpone_from is None else None
    if not (match or offset or elapsed or monthly):
        return {}
    explicit = IANA_ZONE.search(message)
    timezone_name = explicit.group() if explicit else timezone_name
    if not timezone_name:
        raise ValueError('Which time zone should I use for the reminder? For example, Asia/Shanghai.')
    try:
        zone = ZoneInfo(timezone_name)
    except ZoneInfoNotFoundError as error:
        raise ValueError('Choose a valid time zone, such as America/New_York or Asia/Shanghai.') from error
    current = datetime.now(zone)
    anchor = current.date()
    clock, _ = relative_clock(message)
    when = anchor
    if offset:
        count = (offset['english'] or offset['chinese']).casefold()
        days = int(count) if count.isdecimal() else (ENGLISH_DAY_COUNTS | ZH_NUMBERS | {'十': 10})[count]
        if days > 365:
            raise ValueError('Choose a delay from 1 to 365 days.')
        local_due = max(postpone_from.astimezone(zone), current)
        when = local_due.date() + timedelta(days=days)
        clock = clock or local_due.time().replace(tzinfo=None)
    elif elapsed:
        count = elapsed['days'].casefold()
        days = int(count) if count.isdecimal() else ENGLISH_DAY_COUNTS[count]
        if days > 365:
            raise ValueError('Choose a delay from 1 to 365 days.')
        when += timedelta(days=days)
    elif match:
        word = (match['english'] or match['chinese']).casefold()
        weekday = DAYS.get(word.split()[-1]) if match['english'] else DAYS.get(word[-1])
        if word in {'tomorrow', '明天'}:
            when += timedelta(days=1)
        elif word.startswith(('next', '下')):
            if weekday is not None:
                when += timedelta(days=7 - anchor.weekday() + weekday)
            elif postpone_from is not None:
                local_due = max(postpone_from.astimezone(zone), current)
                when = local_due.date() + timedelta(days=7)
                clock = clock or local_due.time().replace(tzinfo=None)
            else:
                when += timedelta(days=7 - anchor.weekday())
    cadence = {}
    if monthly:
        months = int(monthly['months'] or 1)
        if not 1 <= months <= 12:
            raise ValueError('Choose a repeat interval from 1 to 12 months.')
        cadence = {'cadence_months': months, 'cadence_anchor_day': when.day}
        if not (elapsed or match):
            when = calendar_month(when, months)
    due = local_wall_time(when, clock or time(9), zone)
    if due.astimezone(timezone.utc) <= current.astimezone(timezone.utc):
        raise ValueError('Choose a reminder time in the future.')
    return {'due_at': due.isoformat(), 'timezone': timezone_name, **cadence}


def strip_reminder_timing(subject: str) -> str:
    subject = RELATIVE_DATE.sub(' ', subject)
    subject = MONTHLY.sub(' ', IN_DAYS.sub(' ', subject))
    subject = IANA_ZONE.sub(' ', subject)
    _, span = relative_clock(subject)
    if span:
        subject = subject[:span[0]] + ' ' + subject[span[1]:]
    subject = re.sub(r'^\s*[\s:：,，]*(?:(?:to|for|at|on)\b\s*)+|\s+(?:on|at|starting)\s*$', '', subject, flags=re.I)
    return ' '.join(subject.split()).strip(' .，。;；:：')


def reminder_title(subject: str) -> str:
    """Give generated schedules short English titles. The chat keeps its original text."""
    text = subject.strip(' .?!，。！？')
    if re.fullmatch(r'check whether (?:I|we) need to restock|restock check|检查是否需要[补補][货貨]', text, re.I):
        return 'Restock check'
    if re.fullmatch(r'(?:decide|choose) (?:which|what) (?:speaker|one)(?: to buy)?|(?:决定|決定|选|選)(?:要)?[买買]哪一(?:个|個|款)?', text, re.I):
        return 'Choose a speaker'
    if re.fullmatch(r'check (?:the |my )?return deadline|检查退[货貨]期限', text, re.I):
        return 'Check the return deadline'
    if re.fullmatch(r'check (?:the |my )?warranty|检查保修|檢查保固', text, re.I):
        return 'Check the warranty'
    if re.search(r'[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]', text):
        return 'Shopping reminder'
    return text[:1].upper() + text[1:180] if text else 'Shopping reminder'
