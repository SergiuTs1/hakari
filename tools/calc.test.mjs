/* hakari — тести формул calc.js
 *
 * Запуск з кореня репозиторію:   node --test
 * (або явно: node --test tools/*.test.mjs)
 *
 * Без package.json і залежностей — тільки вбудований node:test.
 * Усі числа тут вигадані: жодних особистих даних у репозиторії.
 *
 * Важливо: `node --test tools/` (каталог) у Node 22 не працює — він
 * намагається виконати каталог як модуль. Без аргументів node сам
 * знаходить *.test.mjs і не чіпає tools/smoke.mjs.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  toISO, fromISO, todayISO, addDays, daysBetween,
  ALPHA, buildSeries, rateKgPerWeek, isTooFast, lossPctPerWeek,
  bodyFatPct, buildFatSeries, fatRatePerMonth, FAT_ALPHA,
  consistency, recentMap, marksTally, totalWeighins, usualWeekday,
  fmtSigned, FLAT_RATE_KG, isFlatRate, fmtRate,
} from '../js/calc.js';

const near = (a, b, eps, msg) =>
  assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} очікувалось ${b} ± ${eps}, вийшло ${a}`);

/** Дата відносно сьогодні: buildSeries тягне ряд до todayISO(). */
const ago = n => addDays(todayISO(), -n);

/* ── дати: локальні, ніколи UTC ──────────────────────────────── */

test('toISO дає місцеву дату, а не UTC', async (t) => {
  const saved = process.env.TZ;
  t.after(() => { process.env.TZ = saved ?? ''; if (saved === undefined) delete process.env.TZ; });

  await t.test('Варшава, 00:30 — сьогодні, хоча в UTC ще вчора', () => {
    process.env.TZ = 'Europe/Warsaw';
    const d = new Date(2026, 11, 3, 0, 30);
    assert.equal(d.toISOString().slice(0, 10), '2026-12-02');   // пастка, від якої захищає toISO
    assert.equal(toISO(d), '2026-12-03');
  });

  await t.test('Варшава, 23:30 — сьогодні', () => {
    process.env.TZ = 'Europe/Warsaw';
    assert.equal(toISO(new Date(2026, 11, 3, 23, 30)), '2026-12-03');
  });

  await t.test('Лос-Анджелес, 23:30 — сьогодні, хоча в UTC вже завтра', () => {
    process.env.TZ = 'America/Los_Angeles';
    const d = new Date(2026, 11, 3, 23, 30);
    assert.equal(d.toISOString().slice(0, 10), '2026-12-04');
    assert.equal(toISO(d), '2026-12-03');
  });

  await t.test('перехід на літній час не з’їдає день', () => {
    process.env.TZ = 'Europe/Warsaw';
    assert.equal(addDays('2026-03-28', 1), '2026-03-29');
    assert.equal(addDays('2026-03-29', 1), '2026-03-30');
    assert.equal(daysBetween('2026-03-28', '2026-03-30'), 2);
    assert.equal(daysBetween('2026-10-24', '2026-10-26'), 2);
  });
});

test('fromISO і toISO взаємно обернені', () => {
  for (const s of ['2026-01-01', '2026-02-28', '2028-02-29', '2026-12-31']) {
    assert.equal(toISO(fromISO(s)), s);
  }
});

/* ── EMA-тренд витримує пропуски ─────────────────────────────── */

test('buildSeries: порожній ряд і записи без ваги', () => {
  assert.deepEqual(buildSeries([]), []);
  assert.deepEqual(buildSeries([{ date: ago(1), protein: true }]), []);
});

test('buildSeries: у день без зважування тренд не рухається', () => {
  const s = buildSeries([
    { date: ago(3), weight: 80 },
    { date: ago(2), protein: true },          // запис без ваги — теж «не зважувався»
    { date: ago(0), weight: 82 },
  ]);
  assert.equal(s.length, 4);
  assert.equal(s[0].trend, 80);
  assert.equal(s[1].trend, 80);
  assert.equal(s[1].weight, null);
  assert.equal(s[2].trend, 80);
  near(s[3].trend, 80 + ALPHA * 2, 1e-9);
});

test('buildSeries: тиждень пропуску нічого не ламає', () => {
  const entries = [];
  for (let i = 30; i >= 15; i--) entries.push({ date: ago(i), weight: 80 });
  // 15…8 днів тому — пропуск
  for (let i = 7; i >= 0; i--) entries.push({ date: ago(i), weight: 79 });

  const s = buildSeries(entries);
  assert.equal(s.length, 31, 'ряд щільний по днях від першого запису до сьогодні');
  assert.ok(s.every(p => Number.isFinite(p.trend)), 'жодного NaN');

  const gap = s.filter(p => p.date > ago(15) && p.date < ago(7));
  assert.equal(gap.length, 7);
  assert.ok(gap.every(p => p.weight === null && p.trend === 80), 'у пропуск тренд стоїть');

  // після пропуску тренд іде від того ж місця, ніби пропуску не було
  const back = s.find(p => p.date === ago(7));
  near(back.trend, 80 - ALPHA, 1e-9);
});

test('buildSeries: ряд доходить до сьогодні, навіть якщо останнє зважування давно', () => {
  const s = buildSeries([{ date: ago(5), weight: 70 }]);
  assert.equal(s.at(-1).date, todayISO());
  assert.equal(s.at(-1).trend, 70);
});

/* ── темп за 21 день ─────────────────────────────────────────── */

function linear(fromDaysAgo, toDaysAgo, start, perDay) {
  const out = [];
  for (let i = fromDaysAgo; i >= toDaysAgo; i--) {
    out.push({ date: ago(i), weight: start + perDay * (fromDaysAgo - i) });
  }
  return out;
}

test('rateKgPerWeek: порожній ряд і замало точок → null', () => {
  assert.equal(rateKgPerWeek([]), null);
  assert.equal(rateKgPerWeek(buildSeries(linear(2, 0, 80, 0))), null);   // 3 точки
});

test('rateKgPerWeek: рівна вага → нуль', () => {
  near(rateKgPerWeek(buildSeries(linear(30, 0, 80, 0))), 0, 1e-9);
});

test('rateKgPerWeek: рівний спуск −0.5 кг/тиж після розгону EMA', () => {
  const r = rateKgPerWeek(buildSeries(linear(120, 0, 90, -0.5 / 7)));
  near(r, -0.5, 0.01);
});

test('rateKgPerWeek: десять днів пропуску не вдають сповільнення', () => {
  const r = rateKgPerWeek(buildSeries(linear(130, 10, 90, -0.5 / 7)));
  near(r, -0.5, 0.01);
});

/* ── смуга «рівно» (B-013) ──────────────────────────────────── */

test('isFlatRate: межа смуги — ±FLAT_RATE_KG, сама межа вже не рівно', () => {
  assert.equal(FLAT_RATE_KG, 0.1);
  assert.equal(isFlatRate(0), true);
  assert.equal(isFlatRate(0.0999), true);
  assert.equal(isFlatRate(-0.0999), true);
  assert.equal(isFlatRate(0.1), false);
  assert.equal(isFlatRate(-0.1), false);
  assert.equal(isFlatRate(null), false);
});

test('fmtRate: у смузі без знака, поза нею — зі знаком', () => {
  assert.equal(fmtRate(0.07), '0.07');      // не «+0.07»: на плато це не набір
  assert.equal(fmtRate(-0.07), '0.07');
  assert.equal(fmtRate(-0.004), '0.00');    // не «−0.00»
  assert.equal(fmtRate(0.15), '+0.15');
  assert.equal(fmtRate(-0.5), '−0.50');
  assert.equal(fmtRate(null), '—');
});

test('плато з шумом ±0.5 кг: темп щодня лишається в смузі «рівно»', () => {
  // детермінований генератор: тест не має падати від випадку
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const entries = [];
  for (let i = 120; i >= 0; i--) {
    entries.push({ date: ago(i), weight: 80 + (rnd() - 0.5) });   // шум ±0.5
  }
  const series = buildSeries(entries);
  // темп кожного з останніх 60 днів, рахуючи лише ряд до того дня
  let out = 0;
  for (let k = 0; k < 60; k++) {
    const r = rateKgPerWeek(series.slice(0, series.length - k));
    if (!isFlatRate(r)) out++;
  }
  assert.equal(out, 0, `днів поза смугою: ${out}`);
});

test('isTooFast: поріг — 1% маси на тиждень', () => {
  near(lossPctPerWeek(-0.8, 80), 1, 1e-9);
  assert.equal(isTooFast(-0.8, 80), false);       // рівно 1% — ще ні
  assert.equal(isTooFast(-0.9, 80), true);
  assert.equal(isTooFast(0.5, 80), false);        // набір — не «надто швидко втрачаєш»
  assert.equal(isTooFast(null, 80), false);
});

/* ── US Navy ─────────────────────────────────────────────────── */

test('bodyFatPct: чоловік — збігається з формулою README', () => {
  // очікувані значення пораховані окремо за формулою з README (вигадані обміри)
  near(bodyFatPct({ sex: 'm', height: 180, neck: 40, waist: 90 }), 18.37, 0.01);
  near(bodyFatPct({ sex: 'm', height: 170, neck: 38, waist: 80 }), 13.71, 0.01);
});

test('bodyFatPct: жінка — збігається з формулою README', () => {
  near(bodyFatPct({ sex: 'f', height: 165, neck: 32, waist: 75, hips: 100 }), 29.93, 0.01);
  near(bodyFatPct({ sex: 'f', height: 160, neck: 30, waist: 70, hips: 95 }), 27.25, 0.01);
});

test('bodyFatPct: бракує даних або описка → null, а не число з null', () => {
  assert.equal(bodyFatPct({ sex: null, height: 180, neck: 40, waist: 90 }), null);
  assert.equal(bodyFatPct({ sex: 'm', height: null, neck: 40, waist: 90 }), null);
  assert.equal(bodyFatPct({ sex: 'm', height: 180, neck: 40 }), null);
  assert.equal(bodyFatPct({ sex: 'f', height: 165, neck: 32, waist: 75 }), null, 'жінці потрібні стегна');
  assert.equal(bodyFatPct({ sex: 'm', height: 180, neck: 45, waist: 40 }), null, 'шия більша за талію');
  assert.equal(bodyFatPct({ sex: 'm', height: 180, neck: 40, waist: 41 }), null, 'менше 2% — описка');
});

test('bodyFatPct: сантиметр на різниці талія − шия ≈ 0.7% жиру', () => {
  const a = bodyFatPct({ sex: 'm', height: 180, neck: 40, waist: 90 });
  const b = bodyFatPct({ sex: 'm', height: 180, neck: 40, waist: 91 });
  near(b - a, 0.7, 0.15);
});

test('buildFatSeries: неповні обміри пропускаються, тренд — EMA', () => {
  const profile = { sex: 'm', height: 180 };
  const fat = buildFatSeries([
    { date: '2026-11-01', neck: 40, waist: 92 },
    { date: '2026-11-08', waist: 91 },                 // без шиї — пропуск
    { date: '2026-11-15', neck: 40, waist: 90 },
  ], profile);
  assert.equal(fat.length, 2);
  assert.equal(fat[0].trend, fat[0].pct);
  near(fat[1].trend, fat[0].pct + FAT_ALPHA * (fat[1].pct - fat[0].pct), 1e-9);
  assert.deepEqual(buildFatSeries([], profile), []);
  assert.deepEqual(buildFatSeries([{ date: '2026-11-01', neck: 40, waist: 90 }], { sex: null, height: null }), []);
});

test('fatRatePerMonth: менше трьох обмірів → null, рівний тренд → 0', () => {
  assert.equal(fatRatePerMonth([]), null);
  const flat = ['2026-11-01', '2026-11-08', '2026-11-15'].map(date => ({ date, pct: 20, trend: 20 }));
  assert.equal(fatRatePerMonth(flat.slice(0, 2)), null);
  near(fatRatePerMonth(flat), 0, 1e-9);
});

/* ── консистентність за 30 днів ──────────────────────────────── */

test('consistency: порожній ряд', () => {
  assert.deepEqual(consistency([], 30, '2026-12-03'), { filled: 0, days: 30, ratio: 0 });
});

test('consistency: дні до першого запису не рахуються', () => {
  const end = '2026-12-03';
  const entries = [0, 1, 2].map(i => ({ date: addDays(end, -2 + i) }));
  assert.deepEqual(consistency(entries, 30, end), { filled: 3, days: 3, ratio: 1 });
});

test('consistency: пропуски в ряді, вікно 30 днів', () => {
  const end = '2026-12-03';
  const entries = [];
  for (let i = 59; i >= 0; i--) if (i % 5 !== 0) entries.push({ date: addDays(end, -i) });
  const c = consistency(entries, 30, end);
  assert.equal(c.days, 30);
  assert.equal(c.filled, 24);
  near(c.ratio, 0.8, 1e-9);
});

test('recentMap: N днів, останній — кінець вікна', () => {
  const m = recentMap([{ date: '2026-12-01' }], 30, '2026-12-03');
  assert.equal(m.length, 30);
  assert.equal(m.at(-1).date, '2026-12-03');
  assert.deepEqual(m.filter(d => d.on).map(d => d.date), ['2026-12-01']);
});

/* ── перемикачі й лічильники ─────────────────────────────────── */

test('marksTally: довільний період з пропусками', () => {
  const end = '2026-12-03';
  const entries = [
    { date: '2026-11-10', protein: true, trained: true },   // поза вікном 21 дня
    { date: '2026-11-13', protein: true },                  // перший день вікна
    { date: '2026-11-20', trained: true },
    { date: '2026-11-28', protein: true, trained: true },
    { date: '2026-12-03', protein: true },
    { date: '2026-12-04', protein: true, trained: true },   // після кінця
  ];
  assert.deepEqual(marksTally(entries, 21, end), { protein: 3, trained: 2, days: 21 });
  assert.deepEqual(marksTally([], 21, end), { protein: 0, trained: 0, days: 21 });
});

test('totalWeighins: рахуються лише дні з вагою', () => {
  assert.deepEqual(totalWeighins([]), { count: 0, since: null });
  assert.deepEqual(totalWeighins([
    { date: '2026-11-01', protein: true },
    { date: '2026-11-02', weight: 80 },
    { date: '2026-11-09', weight: 79.5 },
  ]), { count: 2, since: '2026-11-02' });
});

test('usualWeekday: ритм помічається лише коли він склався', () => {
  // 2026-11-01 — неділя
  const sundays = ['2026-11-01', '2026-11-08', '2026-11-15'].map(date => ({ date }));
  assert.equal(usualWeekday(sundays), 0);
  assert.equal(usualWeekday(sundays.slice(0, 2)), null, 'менше трьох обмірів');
  const mixed = ['2026-11-01', '2026-11-03', '2026-11-05', '2026-11-07'].map(date => ({ date }));
  assert.equal(usualWeekday(mixed), null, 'жоден день не тримає половини');
});

test('fmtSigned: мінус — U+2212, нуль без знака', () => {
  assert.equal(fmtSigned(-0.004), '0.00');
  assert.equal(fmtSigned(-0.5), '−0.50');
  assert.equal(fmtSigned(0.25), '+0.25');
  assert.equal(fmtSigned(null), '—');
});
