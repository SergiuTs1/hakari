#!/usr/bin/env python3
"""hakari — квартальний звіт з файлу бекапу (фаза 5b, D-006).

    python3 tools/analyze.py hakari-2026-12-07.json
    python3 tools/analyze.py hakari-2026-12-07.json --end 2026-11-30
    python3 tools/analyze.py hakari-2026-12-07.json --json

Друкує в термінал: тренд ваги й жиру за останній квартал (91 день),
темп ваги по календарних місяцях і кількість днів зі зважуванням.
Неповний місяць (край кварталу чи початок записів) підписаний днями
вікна: «вересень з 12», «грудень до 7».
Кінець кварталу — останній день з даними в бекапі (або --end).

Тренди рахуються тією самою EMA, що й у js/calc.js: вага α 0.1 по днях,
у день без зважування тренд не рухається; жир — US Navy по повних
обмірах, α 0.35. Ряд будується від першого запису в бекапі, а не від
початку кварталу, — тож тренд на початку кварталу вже «розігнаний»,
як на телефоні. Узгодженість з calc.js перевіряє tools/analyze.test.mjs.

Тільки стандартна бібліотека, без мережі. Бекап лишається там, де лежав:
скрипт його лише читає і нічого не пише. Файли hakari-*.json у .gitignore —
особисті числа в репозиторій не потрапляють.

Звіт — погляд назад, не оцінка: без цілей, без «не досяг», без відсотків
від норми; днів зі зважуванням — саме число, без знаменника.
"""

import argparse
import json
import math
import sys
from datetime import date, timedelta

ALPHA = 0.1          # js/calc.js ALPHA
FAT_ALPHA = 0.35     # js/calc.js FAT_ALPHA
QUARTER_DAYS = 91

NAVY = {
    'm': (1.0324, 0.19077, 0.15456),
    'f': (1.29579, 0.35004, 0.22100),
}

MONTHS = ['січень', 'лютий', 'березень', 'квітень', 'травень', 'червень',
          'липень', 'серпень', 'вересень', 'жовтень', 'листопад', 'грудень']
PHASES = {'cut': 'схуднення', 'hold': 'підтримка', 'gain': 'набір'}


def num(v):
    """Число з JSON (не bool), інакше None — як typeof v === 'number' у JS."""
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def iso(d):
    return d.isoformat()


def parse(s):
    return date.fromisoformat(s)


def build_series(daily, end, alpha=ALPHA):
    """Щільний ряд по днях від першого зважування до end — як buildSeries()."""
    weights = {}
    for r in daily:
        w = num(r.get('weight')) if isinstance(r, dict) else None
        if w is not None and w > 0 and isinstance(r.get('date'), str):
            weights[r['date']] = w
    if not weights:
        return []
    first = min(weights)
    last = max(max(weights), iso(end))
    trend = weights[first]
    out = []
    d, stop = parse(first), parse(last)
    while d <= stop:
        w = weights.get(iso(d))
        if w is not None:
            trend += alpha * (w - trend)
        out.append({'date': iso(d), 'weight': w, 'trend': trend})
        d += timedelta(days=1)
    return out


def body_fat_pct(sex, height, neck, waist, hips):
    """US Navy, як bodyFatPct() у calc.js; None, якщо даних бракує."""
    k = NAVY.get(sex)
    if not k or not height or not neck or not waist:
        return None
    if sex == 'f' and not hips:
        return None
    girth = waist + hips - neck if sex == 'f' else waist - neck
    if girth <= 0:
        return None
    denom = k[0] - k[1] * math.log10(girth) + k[2] * math.log10(height)
    if denom <= 0:
        return None
    pct = 495 / denom - 450
    return pct if 2 < pct < 70 else None


def build_fat_series(weekly, profile, alpha=FAT_ALPHA):
    out, trend = [], None
    sex, height = profile.get('sex'), num(profile.get('height'))
    rows = sorted((r for r in weekly if isinstance(r, dict) and isinstance(r.get('date'), str)),
                  key=lambda r: r['date'])
    for r in rows:
        pct = body_fat_pct(sex, height, num(r.get('neck')), num(r.get('waist')), num(r.get('hips')))
        if pct is None:
            continue
        trend = pct if trend is None else trend + alpha * (pct - trend)
        out.append({'date': r['date'], 'pct': pct, 'trend': trend})
    return out


def at_or_before(points, day):
    """Остання точка з датою ≤ day, або None."""
    best = None
    for p in points:
        if p['date'] <= day:
            best = p
    return best


def phase_at(log, day):
    last = None
    for r in sorted((r for r in (log or []) if isinstance(r, dict) and r.get('phase') in PHASES
                     and isinstance(r.get('date'), str)), key=lambda r: r['date']):
        if r['date'] <= day:
            last = r
    if not last:
        return 'cut'
    if last['phase'] == 'hold' and last.get('until') and last['until'] <= day:
        return 'cut'
    return last['phase']


def month_spans(start, end):
    """Календарні місяці, обрізані кварталом: [(рік, місяць, від, до)]."""
    spans, d = [], start
    while d <= end:
        spans.append((d.year, d.month, d, min(end, month_end(d))))
        d = month_end(d) + timedelta(days=1)
    return spans


def month_end(d):
    nxt = date(d.year + (d.month == 12), d.month % 12 + 1, 1)
    return nxt - timedelta(days=1)


def month_label(m):
    """«вересень», а для неповного місяця — з днями вікна: «вересень з 12»,
    «грудень до 7», «червень 3–20»."""
    name = MONTHS[m['month'] - 1]
    if not m.get('partial'):
        return name
    a, b = parse(m['window_from']), parse(m['to'])
    if b == month_end(b):
        return f'{name} з {a.day}'
    if a.day == 1:
        return f'{name} до {b.day}'
    return f'{name} {a.day}–{b.day}'


def last_data_day(payload):
    days = [r['date'] for key in ('daily', 'weekly') for r in payload.get(key) or []
            if isinstance(r, dict) and isinstance(r.get('date'), str)]
    return parse(max(days)) if days else None


def analyze(payload, end=None):
    daily = payload.get('daily') or []
    weekly = payload.get('weekly') or []
    profile = payload.get('profile') or {}
    data_end = last_data_day(payload)
    end = end or data_end
    if end is None:
        return None
    # Явний --end може стояти пізніше за останні дані. Вікно місяця тоді
    # закінчується останнім днем з даними, а не --end (B-026): інакше
    # місяць, де записи обірвались 27-го, підписаний як повний.
    data_end = min(end, data_end) if data_end else end
    start = end - timedelta(days=QUARTER_DAYS - 1)
    s_iso, e_iso = iso(start), iso(end)

    series = [p for p in build_series(daily, end) if p['date'] <= e_iso]
    quarter = [p for p in series if p['date'] >= s_iso]

    q_weighins = sum(1 for p in quarter if p['weight'] is not None)
    weight = None
    # Ряд тягнеться до end і в дні без зважування несе старий тренд. Квартал
    # без жодного зважування дав би «X → X кг (+0.0)», що читається як
    # справжній результат (B-029), — тому тренд лише за наявності зважувань.
    if q_weighins:
        # точка відліку — останній тренд до кварталу, якщо він є: тоді зміна
        # за квартал включає й перший його день, як «місяць тому → зараз»
        before = at_or_before(series, iso(start - timedelta(days=1)))
        first = before or quarter[0]
        last = quarter[-1]
        weight = {'from': first['trend'], 'from_date': first['date'],
                  'to': last['trend'], 'to_date': last['date'],
                  'change': last['trend'] - first['trend']}

    months = []
    for y, m, a, b in month_spans(start, end):
        b = min(b, data_end)
        if b < a:
            continue    # місяць цілком після останніх даних — його просто немає
        p0 = at_or_before(series, iso(a - timedelta(days=1)))
        p1 = at_or_before(series, iso(b))
        if p1 is None or p1['date'] < iso(a):
            continue
        if p0 is None:
            p0 = next(p for p in series if p['date'] >= iso(a))
        days = (parse(p1['date']) - parse(p0['date'])).days
        if days <= 0:
            continue
        weighins = sum(1 for p in series if iso(a) <= p['date'] <= iso(b) and p['weight'] is not None)
        if not weighins:
            continue    # місяць без зважувань — не рядок «0», його просто немає
        change = p1['trend'] - p0['trend']
        # Вікно місяця: квартал обрізає перший і останній місяць, а ряд
        # починається з першого зважування. Неповний місяць підписуємо
        # днями вікна (B-021), інакше темп за кілька днів читається як місячний.
        w_from = max(a, parse(p0['date']))
        whole = w_from.day == 1 and b == month_end(b)
        months.append({'year': y, 'month': m, 'from': iso(a), 'to': iso(b),
                       'window_from': iso(w_from), 'window_days': (b - w_from).days + 1,
                       'partial': not whole,
                       'change': change, 'per_week': change / days * 7,
                       'weighins': weighins,
                       'phase': phase_at(profile.get('phases'), iso(b))})

    fat_all = [p for p in build_fat_series(weekly, profile) if p['date'] <= e_iso]
    fat_q = [p for p in fat_all if p['date'] >= s_iso]
    fat = None
    if fat_q:  # без обмірів у кварталі — тренду жиру немає, як і ваги (B-029)
        first = at_or_before(fat_all, iso(start - timedelta(days=1))) or fat_q[0]
        last = fat_q[-1]
        fat = {'from': first['trend'], 'from_date': first['date'],
               'to': last['trend'], 'to_date': last['date'],
               'change': last['trend'] - first['trend'], 'measures': len(fat_q)}

    in_quarter = any(isinstance(r, dict) and isinstance(r.get('date'), str)
                     and s_iso <= r['date'] <= e_iso for r in [*daily, *weekly])
    return {
        'start': s_iso, 'end': e_iso,
        'empty': not in_quarter,
        'weighins': q_weighins,
        'weight': weight, 'fat': fat, 'months': months,
        'fat_earlier': bool(fat_all) and not fat,
        # обмір у кварталі є, але неповний (лише талія) — не «обмірів немає» (B-030)
        'fat_partial': not fat and any(isinstance(r, dict) and isinstance(r.get('date'), str)
                                       and s_iso <= r['date'] <= e_iso for r in weekly),
        # «бракує» — лише коли формулі справді бракує даних; обміри, що є,
        # але до кварталу, — не брак, а «обмірів за квартал немає»
        'fat_missing': None if fat or not weekly else
                       ('зріст і стать у профілі' if not (profile.get('sex') and num(profile.get('height')))
                        else None if fat_all else 'повних обмірів'),
    }


def short(day):
    d = parse(day)
    return f'{d.day} {MONTHS[d.month - 1][:3]} {d.year}'


def signed(v, digits):
    """Зміна зі знаком; нуль після округлення — без знака (B-030): «−0.0 кг»
    читається як рух, якого не було."""
    if round(v, digits) == 0:
        return f'{0:.{digits}f}'
    s = f'{v:+.{digits}f}'
    return s.replace('-', '−') if v < 0 else s


def report(r):
    lines = [f'hakari · квартал {short(r["start"])} — {short(r["end"])}', '']
    if r.get('empty'):
        # Жодного запису за квартал — один рядок, без нулів і без тренду (B-029)
        lines.append('у цьому кварталі записів немає')
        return '\n'.join(lines)
    lines.append(f'днів зі зважуванням   {r["weighins"]}')
    w = r['weight']
    if w:
        lines.append(f'тренд ваги            {w["from"]:.1f} → {w["to"]:.1f} кг  ({signed(w["change"], 1)} кг)')
    else:
        lines.append('тренд ваги            зважувань за квартал немає')
    f = r['fat']
    if f:
        lines.append(f'тренд жиру            {f["from"]:.1f} → {f["to"]:.1f}%  ({signed(f["change"], 1)}%, '
                     f'обмірів {f["measures"]})')
    elif r['fat_missing']:
        lines.append(f'тренд жиру            для формули бракує: {r["fat_missing"]}')
    elif r.get('fat_earlier'):
        lines.append('тренд жиру            ' + ('повних обмірів за квартал немає' if r.get('fat_partial')
                                                 else 'обмірів за квартал немає'))
    if r['months']:
        lines += ['', 'по місяцях (тренд ваги)']
        for m in r['months']:
            lines.append(f'  {month_label(m):<15} {signed(m["change"], 1):>6} кг   '
                         f'{signed(m["per_week"], 2):>6} кг/тиж   '
                         f'зважувань {m["weighins"]:<3} {PHASES[m["phase"]]}')
    lines += ['', 'Тренд — згладжена лінія (EMA), як на телефоні. Жир — власна лінійка US Navy:',
              'порівнювати себе з собою, а не з чужими числами.']
    return '\n'.join(lines)


def main(argv=None):
    ap = argparse.ArgumentParser(description='Квартальний звіт hakari з файлу бекапу.')
    ap.add_argument('backup', help='файл hakari-*.json')
    ap.add_argument('--end', help='останній день кварталу, РРРР-ММ-ДД (за замовчуванням — останній день з даними)')
    ap.add_argument('--json', action='store_true', help='вивести обчислене як JSON (для тестів)')
    args = ap.parse_args(argv)

    try:
        with open(args.backup, encoding='utf-8') as fh:
            payload = json.load(fh)
    except (OSError, ValueError) as e:
        print(f'не вдалося прочитати бекап: {e}', file=sys.stderr)
        return 2
    if not isinstance(payload, dict) or payload.get('app') != 'hakari':
        print('це не файл бекапу hakari', file=sys.stderr)
        return 2
    try:
        end = parse(args.end) if args.end else None
    except ValueError:
        print('--end має бути датою РРРР-ММ-ДД', file=sys.stderr)
        return 2

    r = analyze(payload, end)
    if r is None:
        print('у бекапі ще немає записів')
        return 0
    print(json.dumps(r, ensure_ascii=False, indent=2) if args.json else report(r))
    return 0


if __name__ == '__main__':
    sys.exit(main())
