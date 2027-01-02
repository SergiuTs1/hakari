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
  bodyFatPct, buildFatSeries, buildWaistSeries, fatRatePerMonth, FAT_ALPHA,
  consistency, recentMap, marksTally, totalWeighins, usualWeekday,
  fmtSigned, FLAT_RATE_KG, isFlatRate, fmtRate,
} from '../js/calc.js';
import { monthBack, monthAgoPoint, MONTH_DAYS, MONTH_MAX_DAYS } from '../js/calc.js';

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

test('buildWaistSeries: лише записи з талією, тренд — EMA з α жиру, пропуск не ламає', () => {
  const waist = buildWaistSeries([
    { date: '2026-10-01', waist: 92 },                 // без шиї й без профілю — рахується
    { date: '2026-10-08', neck: 40 },                  // без талії — пропуск
    { date: '2026-10-15', neck: 40, waist: null },     // талію стерли — теж пропуск
    { date: '2026-11-20', neck: 40, waist: 90 },       // після п'яти тижнів перерви
    { date: '2026-11-27', waist: 91 },
  ]);
  assert.deepEqual(waist.map(p => p.date), ['2026-10-01', '2026-11-20', '2026-11-27']);
  assert.deepEqual(waist.map(p => p.waist), [92, 90, 91]);
  assert.equal(waist[0].trend, 92);
  const t1 = 92 + FAT_ALPHA * (90 - 92);
  near(waist[1].trend, t1, 1e-9);
  near(waist[2].trend, t1 + FAT_ALPHA * (91 - t1), 1e-9);
  assert.deepEqual(buildWaistSeries([]), []);
  assert.deepEqual(buildWaistSeries([{ date: '2026-10-08', neck: 40 }]), []);
});

test('темп талії: −0.1 см на день тренду → −3 см за місяць', () => {
  const w = ['2026-11-01', '2026-11-11', '2026-11-21'].map((date, i) => ({ date, waist: 90 - i, trend: 90 - i }));
  near(fatRatePerMonth(w), -3, 1e-9);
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

/* ── пройдене за місяць (B-007) ─────────────────────────────── */

const T = '2026-03-31';                       // «сьогодні» для цих тестів
const d = n => addDays(T, -n);                // дата n днів тому

test('monthAgoPoint: найближча до місяця, у межах 28…42 днів', () => {
  const pts = [{ date: d(50) }, { date: d(40) }, { date: d(30) }, { date: d(20) }, { date: d(0) }];
  assert.equal(monthAgoPoint(pts, T).date, d(30));
  // рівно 28 днів — уже місяць
  assert.equal(monthAgoPoint([{ date: d(28) }, { date: d(0) }], T).date, d(28));
  // 27 днів — ще ні
  assert.equal(monthAgoPoint([{ date: d(27) }, { date: d(0) }], T), null);
  // з пропуском: між 28 і 42 нічого, а 50 днів тому — вже не «місяць»
  assert.equal(monthAgoPoint([{ date: d(50) }, { date: d(10) }, { date: d(0) }], T), null);
  assert.equal(MONTH_DAYS, 28);
  assert.equal(MONTH_MAX_DAYS, 42);
});

test('monthBack: порожньо й менше місяця даних → null', () => {
  assert.equal(monthBack({}, T), null);
  const weekly = [{ date: d(21), waist: 90 }, { date: d(0), waist: 88 }];
  assert.equal(monthBack({ weekly }, T), null);
});

test('monthBack: талія й жир пішли вниз — обидва рядки', () => {
  const weekly = [{ date: d(35), waist: 90 }, { date: d(28), waist: 89.8 }, { date: d(14), waist: 89 }, { date: d(0), waist: 88.5 }];
  const fat = [{ date: d(28), trend: 22.0 }, { date: d(0), trend: 21.2 }];
  const m = monthBack({ fat, weekly }, T);
  assert.deepEqual(m.waist, { then: 89.8, now: 88.5, from: d(28) });
  near(m.fat.then - m.fat.now, 0.8, 1e-9);
  assert.equal(m.photos, null);
});

test('monthBack: рух у зворотний бік або в межах шуму — картки немає', () => {
  const up = [{ date: d(28), waist: 88 }, { date: d(0), waist: 88.6 }];
  assert.equal(monthBack({ weekly: up }, T), null);
  const noise = [{ date: d(28), waist: 88 }, { date: d(0), waist: 87.6 }];   // 0.4 см < похибки стрічки
  assert.equal(monthBack({ weekly: noise }, T), null);
  const fatNoise = [{ date: d(28), trend: 22 }, { date: d(0), trend: 21.8 }];
  assert.equal(monthBack({ fat: fatNoise }, T), null);
});

test('monthBack: лише покращене — талія виросла, жир пішов → тільки жир', () => {
  const weekly = [{ date: d(28), waist: 88 }, { date: d(0), waist: 88.5 }];
  const fat = [{ date: d(28), trend: 22 }, { date: d(0), trend: 21.5 }];
  const m = monthBack({ fat, weekly }, T);
  assert.equal(m.waist, null);
  assert.ok(m.fat);
});

test('monthBack: пропуски — обмір без талії не рахується, стара остання точка — мовчимо', () => {
  // останній обмір лише з шиєю: «зараз» для талії — попередній
  const weekly = [{ date: d(33), waist: 90 }, { date: d(5), waist: 89 }, { date: d(0), neck: 38 }];
  assert.deepEqual(monthBack({ weekly }, T).waist, { then: 90, now: 89, from: d(33) });
  // остання талія 12 днів тому — не свіжа, рядка немає
  const stale = [{ date: d(45), waist: 90 }, { date: d(12), waist: 88 }];
  assert.equal(monthBack({ weekly: stale }, T), null);
});

test('monthBack: фото — тільки поруч із рядком, пара «місяць тому → останнє»', () => {
  const weekly = [{ date: d(30), waist: 90 }, { date: d(0), waist: 89 }];
  const photos = [{ id: 3, date: d(2) }, { id: 1, date: d(40) }, { id: 2, date: d(31) }];
  assert.deepEqual(monthBack({ weekly, photos }, T).photos, { then: 2, now: 3 });
  // фото є, а покращення немає — картки немає зовсім
  assert.equal(monthBack({ weekly: [{ date: d(30), waist: 89 }, { date: d(0), waist: 89 }], photos }, T), null);
  // друге фото молодше за місяць — пари немає, рядок лишається
  const m = monthBack({ weekly, photos: [{ id: 1, date: d(10) }, { id: 2, date: d(0) }] }, T);
  assert.equal(m.photos, null);
  assert.ok(m.waist);
});

/* ── етапи (B-008, D-009) ────────────────────────────────────── */

import {
  PHASES, DEFAULT_PHASE, phaseAt, withPhase, isTooFastGain, rateWarning,
  FAST_GAIN_PCT, measureDrop, totalIsPassed, MONTH_WEIGHT_KG,
} from '../js/calc.js';

test('етапи: порожня чи відсутня історія — схуднення, як було', () => {
  assert.deepEqual(PHASES, ['cut', 'hold', 'gain']);
  assert.equal(DEFAULT_PHASE, 'cut');
  assert.equal(phaseAt(undefined, T), 'cut');
  assert.equal(phaseAt([], T), 'cut');
  assert.equal(phaseAt([{ date: d(1), phase: 'дурниця' }], T), 'cut');
});

test('етапи: phaseAt читає історію за датою, у будь-якому порядку', () => {
  const log = [{ date: d(10), phase: 'gain' }, { date: d(40), phase: 'hold' }];
  assert.equal(phaseAt(log, d(50)), 'cut');    // до першого переходу
  assert.equal(phaseAt(log, d(40)), 'hold');   // з дня переходу
  assert.equal(phaseAt(log, d(11)), 'hold');
  assert.equal(phaseAt(log, T), 'gain');
});

test('етапи: withPhase пише перехід з датою, повтор того самого — без запису', () => {
  let log = withPhase([], 'cut', d(5));
  assert.deepEqual(log, []);                               // вже схуднення
  log = withPhase(log, 'hold', d(5));
  assert.deepEqual(log, [{ date: d(5), phase: 'hold' }]);
  assert.deepEqual(withPhase(log, 'hold', T), log);       // нічого не змінилось
  log = withPhase(log, 'gain', T);
  assert.deepEqual(log, [{ date: d(5), phase: 'hold' }, { date: T, phase: 'gain' }]);
  // передумав того самого дня — лишається останнє, повернення назад стирає перехід
  assert.deepEqual(withPhase(log, 'cut', T), [{ date: d(5), phase: 'hold' }, { date: T, phase: 'cut' }]);
  assert.deepEqual(withPhase(log, 'hold', T), [{ date: d(5), phase: 'hold' }]);
  assert.equal(phaseAt(withPhase(log, 'cut', T), T), 'cut');
});

test('темп: попередження про м\'язи — тільки на схудненні', () => {
  assert.equal(isTooFast(-0.9, 80, 'cut'), true);
  assert.equal(isTooFast(-0.9, 80, 'hold'), false);
  assert.equal(isTooFast(-0.9, 80, 'gain'), false);
  assert.equal(isTooFast(-0.9, 80), true);                 // без етапу — схуднення
});

test('темп: на наборі — орієнтир 0.5% маси на тиждень', () => {
  assert.equal(FAST_GAIN_PCT, 0.5);
  assert.equal(isTooFastGain(0.4, 80, 'gain'), false);     // рівно 0.5% — ще ні
  assert.equal(isTooFastGain(0.5, 80, 'gain'), true);
  assert.equal(isTooFastGain(0.5, 80, 'cut'), false);
  assert.equal(isTooFastGain(0.5, 80, 'hold'), false);
  assert.equal(isTooFastGain(-1, 80, 'gain'), false);
  assert.equal(isTooFastGain(null, 80, 'gain'), false);
});

test('темп: rateWarning за етапом', () => {
  assert.equal(rateWarning(-0.9, 80, 'cut').kind, 'loss');
  near(rateWarning(-0.9, 80, 'cut').pct, 1.125, 1e-9);
  assert.equal(rateWarning(0.6, 80, 'gain').kind, 'gain');
  near(rateWarning(0.6, 80, 'gain').pct, 0.75, 1e-9);
  assert.equal(rateWarning(-0.9, 80, 'hold'), null);       // підтримка — нічого
  assert.equal(rateWarning(0.6, 80, 'hold'), null);
  assert.equal(rateWarning(-0.3, 80, 'cut'), null);
});

test('відгук після обміру: шия ніколи, стегна — не на наборі, ріст — ніколи', () => {
  near(measureDrop('waist', 90, 89.5, 'cut'), 0.5, 1e-9);
  near(measureDrop('waist', 90, 89.9, 'cut'), 0.1, 1e-9);  // 0.1 з плаваючою комою — рахується
  near(measureDrop('hips', 100, 99, 'hold'), 1, 1e-9);
  assert.equal(measureDrop('hips', 100, 99, 'gain'), null);
  near(measureDrop('waist', 90, 89, 'gain'), 1, 1e-9);
  assert.equal(measureDrop('waist', 90, 90.5, 'gain'), null);   // на наборі талія +0.5 — просто «збережено»
  assert.equal(measureDrop('neck', 40, 39, 'cut'), null);
  assert.equal(measureDrop('waist', null, 89, 'cut'), null);
});

test('«разом»: на наборі ріст — пройдене, мінус після схуднення теж', () => {
  assert.equal(totalIsPassed(-1, 'cut'), true);
  assert.equal(totalIsPassed(1, 'cut'), false);
  assert.equal(totalIsPassed(1, 'gain'), true);
  assert.equal(totalIsPassed(-5, 'gain'), true);
  assert.equal(totalIsPassed(0.1, 'hold'), false);
});

/* ряд ваги: тренд від `from` до `to` лінійно за `days` днів, зважування щодня */
function weightSeries(days, from, to, endAgo = 0) {
  const out = [];
  for (let i = days; i >= endAgo; i--) {
    const k = (days - i) / (days - endAgo);
    out.push({ date: d(i), weight: 80, trend: from + (to - from) * k });
  }
  return out;
}

test('monthBack за етапом: підтримка — «вага тримається»', () => {
  const series = weightSeries(35, 80, 80.3);
  const m = monthBack({ series, phase: 'hold' }, T);
  assert.equal(m.weight.kind, 'hold');
  assert.equal(m.weight.from, d(28));
  // на схудненні той самий рівний ряд — нічого (як до B-008)
  assert.equal(monthBack({ series, phase: 'cut' }, T), null);
  assert.equal(monthBack({ series }, T), null);
  // на підтримці вага пішла на 1 кг — не «тримається»
  assert.equal(monthBack({ series: weightSeries(35, 80, 79), phase: 'hold' }, T), null);
});

test('monthBack за етапом: набір — ріст ваги від порогу, падіння не показується', () => {
  assert.equal(MONTH_WEIGHT_KG, 0.5);
  const up = monthBack({ series: weightSeries(35, 80, 81), phase: 'gain' }, T);
  assert.equal(up.weight.kind, 'gain');
  assert.ok(up.weight.now > up.weight.then);
  assert.equal(monthBack({ series: weightSeries(35, 80, 80.2), phase: 'gain' }, T), null);
  assert.equal(monthBack({ series: weightSeries(35, 80, 79), phase: 'gain' }, T), null);
  // на наборі талія, що виросла, рядка не дає, а жир, що пішов, — дає
  const weekly = [{ date: d(28), waist: 88 }, { date: d(0), waist: 88.5 }];
  const fat = [{ date: d(28), trend: 18 }, { date: d(0), trend: 17.5 }];
  const m = monthBack({ fat, weekly, phase: 'gain' }, T);
  assert.equal(m.waist, null);
  assert.ok(m.fat);
  assert.equal(m.weight, null);
});

test('monthBack за етапом: остання вага не свіжа — мовчимо', () => {
  const series = weightSeries(45, 80, 80.1, 12);
  assert.equal(monthBack({ series, phase: 'hold' }, T), null);
});

/* ── плато (B-010) ───────────────────────────────────────────── */

import { plateau, PLATEAU_DAYS, PLATEAU_KG, PLATEAU_WAIST_CM, PLATEAU_WARMUP_DAYS } from '../js/calc.js';

/* щільний ряд від n днів тому до T; trend(i) — i днів тому; skip(i) — день без ваги */
function dense(n, trend, skip = () => false) {
  const out = [];
  for (let i = n; i >= 0; i--) out.push({ date: d(i), weight: skip(i) ? null : 80, trend: trend(i) });
  return out;
}
/* щотижневі обміри талії від n днів тому; waist(i) */
function waistEvery7(n, waist) {
  const out = [];
  for (let i = n; i >= 0; i -= 7) out.push({ date: d(i), neck: 38, waist: waist(i) });
  return out;
}
// 60 днів: перші 30 тренд іде вниз, останні 30 стоїть; талія так само
const slopeThenFlat = i => (i > 30 ? 80 + (i - 30) * 0.05 : 80);
const waistThenFlat = i => (i > 30 ? 90 + (i - 30) * 0.05 : 90);

test('плато: константи', () => {
  assert.equal(PLATEAU_DAYS, 21);
  assert.equal(PLATEAU_KG, 0.3);
  assert.equal(PLATEAU_WAIST_CM, 0.5);
  assert.equal(PLATEAU_WARMUP_DAYS, 42);
});

test('плато: вага й талія стоять місяць — подія з початком', () => {
  const p = plateau({ series: dense(60, slopeThenFlat), weekly: waistEvery7(63, waistThenFlat) }, T);
  assert.ok(p);
  assert.ok(p.days >= 28 && p.days <= 36, `days = ${p.days}`);
  assert.equal(p.fat, null);
  assert.equal(p.photos, null);
});

test('плато: тільки на схудненні', () => {
  const args = { series: dense(60, slopeThenFlat), weekly: waistEvery7(63, waistThenFlat) };
  assert.equal(plateau({ ...args, phase: 'hold' }, T), null);
  assert.equal(plateau({ ...args, phase: 'gain' }, T), null);
});

test('плато: менше трьох тижнів або вага рухається — немає', () => {
  const recentFlat = i => (i > 15 ? 80 + (i - 15) * 0.1 : 80);   // стоїть лише 15 днів
  assert.equal(plateau({ series: dense(60, recentFlat), weekly: waistEvery7(63, waistThenFlat) }, T), null);
  const moving = i => 80 + i * 0.03;                          // −0.2 кг/тиж — рух є
  assert.equal(plateau({ series: dense(60, moving), weekly: waistEvery7(63, () => 90) }, T), null);
});

test('плато: талія рухається більше за похибку — немає', () => {
  const waistDown = i => 89 + i * 0.03;                       // −0.9 см за 30 днів
  assert.equal(plateau({ series: dense(60, slopeThenFlat), weekly: waistEvery7(63, waistDown) }, T), null);
});

test('плато: перші шість тижнів даних — мовчимо', () => {
  assert.equal(plateau({ series: dense(40, () => 80), weekly: waistEvery7(42, () => 90) }, T), null);
  assert.ok(plateau({ series: dense(45, () => 80), weekly: waistEvery7(49, () => 90) }, T));
});

test('плато: пропуски в зважуваннях не заважають, стара вага чи талія — мовчимо', () => {
  const gaps = i => i % 3 === 0 || (i > 10 && i < 18);        // пропущено тиждень і кожен третій день
  assert.ok(plateau({ series: dense(60, slopeThenFlat, gaps), weekly: waistEvery7(63, waistThenFlat) }, T));
  // останнє зважування 12 днів тому
  assert.equal(plateau({ series: dense(60, slopeThenFlat, i => i < 12), weekly: waistEvery7(63, waistThenFlat) }, T), null);
  // остання талія 14 днів тому
  const oldWaist = waistEvery7(63, waistThenFlat).filter(r => r.date <= d(14));
  assert.equal(plateau({ series: dense(60, slopeThenFlat), weekly: oldWaist }, T), null);
});

test('плато: тренд жиру за цей час — тільки якщо не виріс; фото з початку і зараз', () => {
  const series = dense(60, slopeThenFlat), weekly = waistEvery7(63, waistThenFlat);
  const down = [{ date: d(40), trend: 22.4 }, { date: d(33), trend: 22.2 }, { date: d(0), trend: 22.0 }];
  const p = plateau({ series, weekly, fat: down }, T);
  const f0 = down.filter(f => f.date <= p.since).pop();      // останній обмір до початку плато
  assert.deepEqual(p.fat, { then: f0.trend, now: 22.0 });
  const up = [{ date: d(33), trend: 22.0 }, { date: d(0), trend: 22.5 }];
  assert.equal(plateau({ series, weekly, fat: up }, T).fat, null);
  // малий ріст у межах шуму — теж погана новина в плато, рядка немає
  const upSmall = [{ date: d(40), trend: 22.0 }, { date: d(0), trend: 22.1 }];
  assert.equal(plateau({ series, weekly, fat: upSmall }, T).fat, null);
  // рівно на місці — показуємо: «тримається» не погана новина
  const same = [{ date: d(40), trend: 22.0 }, { date: d(0), trend: 22.0 }];
  assert.deepEqual(plateau({ series, weekly, fat: same }, T).fat, { then: 22.0, now: 22.0 });
  const photos = [{ id: 1, date: d(90) }, { id: 2, date: d(35) }, { id: 3, date: d(3) }];
  assert.deepEqual(plateau({ series, weekly, photos }, T).photos, { then: 2, now: 3 });
  // фото до плато надто давнє — пари немає
  assert.equal(plateau({ series, weekly, photos: [{ id: 1, date: d(90) }, { id: 3, date: d(3) }] }, T).photos, null);
});

/* ── два тижні підтримки з плато (B-015) ── */
import { withHoldBreak, holdUntil, dueReturn, HOLD_BREAK_DAYS } from '../js/calc.js';

test('підтримка з плато: один тап — підтримка з датою повернення через 14 днів', () => {
  assert.equal(HOLD_BREAK_DAYS, 14);
  const log = withHoldBreak([{ date: d(100), phase: 'gain' }, { date: d(50), phase: 'cut' }], d(0));
  assert.deepEqual(log[log.length - 1], { date: d(0), phase: 'hold', until: addDays(T, 14) });
  assert.equal(phaseAt(log, T), 'hold');
  assert.equal(holdUntil(log, T), addDays(T, 14));
  assert.equal(dueReturn(log, addDays(T, 13)), null);            // ще триває
  assert.equal(phaseAt(log, addDays(T, 13)), 'hold');
});

test('підтримка з плато: на 14-й день схуднення, записане датою повернення', () => {
  const log = withHoldBreak([], d(14));
  assert.equal(phaseAt(log, T), 'cut');                           // навіть до запису
  assert.equal(holdUntil(log, T), null);
  const back = dueReturn(log, T);
  assert.deepEqual(back[back.length - 1], { date: T, phase: 'cut' });
  assert.equal(dueReturn(back, T), null);                         // удруге нічого
});

test('підтримка з плато: не відкривали тиждень після — повернення датою 14-го дня', () => {
  const log = withHoldBreak([], d(21));
  const back = dueReturn(log, T);
  assert.deepEqual(back[back.length - 1], { date: d(7), phase: 'cut' });
  assert.equal(phaseAt(back, d(8)), 'hold');                      // історія правдива й заднім числом
  assert.equal(phaseAt(back, d(7)), 'cut');
});

test('підтримка з плато: ручне перемикання скасовує автоповернення', () => {
  const log = withHoldBreak([], d(5));
  const gain = withPhase(log, 'gain', d(2));
  assert.equal(holdUntil(gain, T), null);
  assert.equal(dueReturn(gain, addDays(T, 30)), null);
  assert.equal(phaseAt(gain, addDays(T, 30)), 'gain');
  // передумав того ж дня — запис підтримки зникає зовсім
  assert.deepEqual(withPhase(withHoldBreak([], T), 'cut', T), []);
  // звичайна підтримка без дати повернення сама не закінчується
  assert.equal(dueReturn([{ date: d(60), phase: 'hold' }], T), null);
  assert.equal(phaseAt([{ date: d(60), phase: 'hold' }], T), 'hold');
});

/* ── вікно плато не захоплює підтримку (B-015, Critic 2026-12-07) ── */
import { cutSince } from '../js/calc.js';

test('cutSince: останній перехід на схуднення — запис або until підтримки', () => {
  assert.equal(cutSince([], T), null);                               // схуднення від початку
  assert.equal(cutSince(undefined, T), null);
  assert.equal(cutSince([{ date: d(60), phase: 'cut' }], T), null);  // cut → cut — не перехід
  assert.equal(cutSince([{ date: d(60), phase: 'hold' }, { date: d(30), phase: 'cut' }], T), d(30));
  assert.equal(cutSince([{ date: d(60), phase: 'gain' }], T), null); // зараз не схуднення
  // запланована підтримка: повернення ще не записане — день until
  assert.equal(cutSince(withHoldBreak([], d(20)), T), d(6));
  // і вже записане dueReturn — той самий день
  assert.equal(cutSince(dueReturn(withHoldBreak([], d(20)), T), T), d(6));
  // підтримка ще триває — не схуднення
  assert.equal(cutSince(withHoldBreak([], d(5)), T), null);
  // ручне перемикання до until — until нічого не робить
  const manual = withPhase(withHoldBreak([], d(20)), 'gain', d(10));
  assert.equal(cutSince(manual, T), null);
  assert.equal(cutSince(withPhase(manual, 'cut', d(3)), T), d(3));
});

test('плато: у день повернення з підтримки — немає; через 21 рівний день — є', () => {
  // 120 днів рівно (тренд і талія стоять), з них останні 14 — підтримка з плато
  const flat = () => 80, waistFlat = () => 90;
  const args = (n, phases, today) => ({
    series: dense(n, flat).map(p => ({ ...p, date: addDays(p.date, daysBetween(T, today)) })),
    weekly: waistEvery7(n + 3, waistFlat).map(r => ({ ...r, date: addDays(r.date, daysBetween(T, today)) })),
    phases,
  });
  const log = withHoldBreak([], d(14));                 // тап 14 днів тому → повернення сьогодні
  assert.equal(phaseAt(log, T), 'cut');
  assert.equal(plateau(args(120, log, T), T), null);    // по колу не пропонуємо
  assert.equal(plateau(args(120, dueReturn(log, T), T), T), null);
  const later20 = addDays(T, 20), later21 = addDays(T, 21);
  assert.equal(plateau(args(120, log, later20), later20), null);
  const p = plateau(args(120, log, later21), later21);
  assert.ok(p);
  assert.equal(p.since, T);                              // вікно від повернення, не раніше
  // без історії етапів — як раніше: плато на весь рівний відрізок
  assert.ok(plateau(args(120, [], T), T).days > 21);
});

test('плато: після ручного «підтримка → схуднення» вікно теж обрізане', () => {
  const series = dense(90, () => 80), weekly = waistEvery7(93, () => 90);
  const phases = [{ date: d(60), phase: 'hold' }, { date: d(10), phase: 'cut' }];
  assert.equal(plateau({ series, weekly, phases }, T), null);
  const phases2 = [{ date: d(60), phase: 'hold' }, { date: d(25), phase: 'cut' }];
  assert.equal(plateau({ series, weekly, phases: phases2 }, T).since, d(25));
});

/* ── поведінка поруч із плато (B-011) ── */
test('marksTally: довільний період з пропусками — лише дні всередині', () => {
  const entries = [
    { date: d(40), protein: true, trained: true },   // до періоду — не рахується
    { date: d(30), protein: true },                   // перший день періоду (31 день до T включно)
    { date: d(20), trained: true },
    { date: d(12), protein: true, trained: true },
    // тиждень без жодного запису
    { date: d(2), weight: 80 },                       // зважився, без позначок
    { date: d(0), protein: true },
    { date: addDays(T, 1), protein: true, trained: true },   // після кінця — ні
  ];
  assert.deepEqual(marksTally(entries, 31, T), { protein: 3, trained: 2, days: 31 });
  assert.deepEqual(marksTally(entries, 30, T), { protein: 2, trained: 2, days: 30 });
  assert.deepEqual(marksTally([], 21, T), { protein: 0, trained: 0, days: 21 });
});

/* ── вікна «за місяць» через перехід етапу (B-016) ── */
import { phaseSince } from '../js/calc.js';

test('phaseSince: день початку поточного етапу, будь-якого', () => {
  assert.equal(phaseSince([], T), null);
  assert.equal(phaseSince(undefined, T), null);
  assert.equal(phaseSince([{ date: d(60), phase: 'cut' }], T), null);   // cut від початку
  assert.equal(phaseSince([{ date: d(60), phase: 'gain' }], T), d(60));
  assert.equal(phaseSince([{ date: d(60), phase: 'hold' }, { date: d(30), phase: 'gain' }], T), d(30));
  assert.equal(phaseSince(withHoldBreak([], d(5)), T), d(5));           // підтримка триває
  assert.equal(phaseSince(withHoldBreak([], d(20)), T), d(6));          // повернулись у день until
  // для схуднення — те саме, що cutSince
  const log = [{ date: d(60), phase: 'hold' }, { date: d(30), phase: 'cut' }];
  assert.equal(phaseSince(log, T), cutSince(log, T));
});

test('monthBack: набір після схуднення — ріст ваги на схудненні не «набрано»', () => {
  // вага росла цілий місяць схуднення, учора — перемикання на набір
  const series = weightSeries(35, 80, 81);
  const phases = [{ date: d(1), phase: 'gain' }];
  assert.ok(monthBack({ series, phase: 'gain' }, T).weight);            // без історії — як раніше
  assert.equal(monthBack({ series, phase: 'gain', phases }, T), null);
  // місяць набору вже минув — рядок є, «місяць тому» не раніше за перехід
  const m = monthBack({ series, phase: 'gain', phases: [{ date: d(30), phase: 'gain' }] }, T);
  assert.equal(m.weight.from, d(28));
  // набір триває 26 днів — до місяця не дотягує, рядка ще немає
  assert.equal(monthBack({ series, phase: 'gain', phases: [{ date: d(26), phase: 'gain' }] }, T), null);
});

test('monthBack: підтримка після схуднення — рівні тижні схуднення не «тримається»', () => {
  const series = weightSeries(35, 80, 80.3);
  assert.equal(monthBack({ series, phase: 'hold', phases: [{ date: d(14), phase: 'hold' }] }, T), null);
  // два тижні підтримки з плато — рядка ваги немає взагалі
  assert.equal(monthBack({ series, phase: 'hold', phases: withHoldBreak([], d(3)) }, T), null);
  // а жир і талія, що пішли вниз, лишаються — вони добрі в будь-якому етапі
  const weekly = [{ date: d(28), waist: 90 }, { date: d(0), waist: 89 }];
  const m = monthBack({ series, weekly, phase: 'hold', phases: [{ date: d(14), phase: 'hold' }] }, T);
  assert.equal(m.weight, null);
  assert.ok(m.waist);
});

/* ── закрита ціль етапу (B-009) ──
   Ряд жиру тут вигаданий: дати й тренд напряму, без формули. */
import { goalReached, goalPct, GOAL_RUN } from '../js/calc.js';

const fatPts = trends => trends.map((trend, i) => ({ date: addDays('2026-01-05', i * 7), pct: trend, trend }));
const GOAL = { pct: 20, date: '2026-01-01' };   // вигадана ціль

test('ціль: два обміри поспіль ≤ цілі — етап завершено датою другого', () => {
  const fat = fatPts([23, 22, 21, 19.9, 19.5]);
  assert.equal(GOAL_RUN, 2);
  assert.equal(goalReached(fat, GOAL), fat[4].date);
});

test('ціль: рівно на цілі рахується', () => {
  assert.equal(goalReached(fatPts([21, 20, 20]), GOAL), fatPts([21, 20, 20])[2].date);
});

test('ціль: один обмір за межею — ще ні, і жодного «майже»', () => {
  assert.equal(goalReached(fatPts([22, 21, 19.8]), GOAL), null);
});

test('ціль: одиничний викид униз, потім знову вище — не завершено', () => {
  assert.equal(goalReached(fatPts([21, 19.6, 20.4, 20.6]), GOAL), null);
});

test('ціль: викид, а потім два поспіль — завершено на другому з пари', () => {
  const fat = fatPts([21, 19.6, 20.4, 19.9, 19.8]);
  assert.equal(goalReached(fat, GOAL), fat[4].date);
});

test('ціль: пропуск тижнів між обмірами не ламає «поспіль»', () => {
  const fat = [
    { date: '2026-01-05', trend: 21 },
    { date: '2026-01-12', trend: 19.9 },
    { date: '2026-02-23', trend: 19.7 },   // шість тижнів без обміру
  ];
  assert.equal(goalReached(fat, GOAL), '2026-02-23');
});

test('ціль: неповний обмір між двома повними не рве пару', () => {
  const prof = { sex: 'm', height: 180 };   // вигадані
  const weekly = [
    { date: '2026-01-05', neck: 40, waist: 80 },
    { date: '2026-01-12', waist: 79 },          // без шиї — формула пропускає
    { date: '2026-01-19', neck: 40, waist: 80 },
  ];
  const fat = buildFatSeries(weekly, prof);
  assert.equal(fat.length, 2);
  const goal = { pct: fat[1].trend + 0.01, date: '2026-01-01' };
  assert.equal(goalReached(fat, goal), '2026-01-19');
});

test('ціль: обміри до дня, коли ціль задано, не рахуються', () => {
  const fat = fatPts([19, 19, 19.5]);   // уже нижче на момент цілі
  assert.equal(goalReached(fat, { pct: 20, date: fat[2].date }), null);
  assert.equal(goalReached(fat, { pct: 20, date: fat[1].date }), fat[2].date);
});

test('ціль: після досягнення лишається, навіть якщо тренд підріс', () => {
  const fat = fatPts([21, 19.8, 19.7, 20.5, 21]);
  assert.equal(goalReached(fat, GOAL), fat[2].date);
});

test('ціль: лише на схудненні; без цілі чи з поганою — нічого', () => {
  const fat = fatPts([19, 19]);
  assert.equal(goalReached(fat, GOAL, 'hold'), null);
  assert.equal(goalReached(fat, GOAL, 'gain'), null);
  assert.equal(goalReached(fat, null), null);
  assert.equal(goalReached(fat, { pct: 'x', date: '2026-01-01' }), null);
  assert.equal(goalReached(fat, { pct: 20 }), null);
  assert.equal(goalReached([], GOAL), null);
});

test('ціль: обміри до повернення на схуднення не входять у «два поспіль» (B-020)', () => {
  // ціль задана на схудненні, потім підтримка, потім знову схуднення
  const fat = fatPts([23, 21, 19.5, 19.4, 19.3]);
  const back = fat[3].date;                      // день повернення на схуднення
  // без вікна — пару дали б обміри з підтримки
  assert.equal(goalReached(fat, GOAL), fat[3].date);
  // обмір на підтримці нижче цілі + один після повернення — ще ні
  assert.equal(goalReached(fat.slice(0, 4), GOAL, 'cut', back), null);
  // два після повернення — так
  assert.equal(goalReached(fat, GOAL, 'cut', back), fat[4].date);
});

test('ціль: вікно — пізніший з двох днів, цілі чи повернення', () => {
  const fat = fatPts([19, 19, 19, 19]);
  // повернення раніше за ціль — рахуємо від цілі
  assert.equal(goalReached(fat, { pct: 20, date: fat[3].date }, 'cut', fat[0].date), null);
  // null — схуднення від початку історії, вікно від дня цілі
  assert.equal(goalReached(fat, { pct: 20, date: fat[1].date }, 'cut', null), fat[2].date);
});

test('ціль: межі введення', () => {
  assert.equal(goalPct('15,5'), 15.5);
  assert.equal(goalPct(2), null);
  assert.equal(goalPct(51), null);
  assert.equal(goalPct(''), null);
});

/* ── B-018: стрибок після перерви ── */
import { jumpAfterBreak, BREAK_GAP_DAYS, BREAK_JUMP_KG } from '../js/calc.js';

/** Вигаданий рівний ряд 80 кг з N днів тому до вказаного дня (включно). */
const flat = (from, to, kg = 80) => {
  const out = [];
  for (let i = from; i >= to; i--) out.push({ date: ago(i), weight: kg });
  return out;
};

test('jumpAfterBreak: константи — два дні без ваг і кілограм', () => {
  assert.equal(BREAK_GAP_DAYS, 3);
  assert.equal(BREAK_JUMP_KG, 1);
});

test('jumpAfterBreak: перерва й стрибок ≥ 1 кг → є; межа 1 кг включно', () => {
  const base = flat(20, 3);                                  // останнє зважування 3 дні тому
  assert.equal(jumpAfterBreak([...base, { date: ago(0), weight: 81.5 }], 'cut', todayISO()), true);
  assert.equal(jumpAfterBreak([...base, { date: ago(0), weight: 81 }], 'cut', todayISO()), true);
  assert.equal(jumpAfterBreak([...base, { date: ago(0), weight: 80.9 }], 'cut', todayISO()), false);
});

test('jumpAfterBreak: без перерви стрибок — це шум, рядка немає', () => {
  assert.equal(jumpAfterBreak([...flat(20, 1), { date: ago(0), weight: 82 }], 'cut', todayISO()), false);
  // один день без ваг — ще не перерва
  assert.equal(jumpAfterBreak([...flat(20, 2), { date: ago(0), weight: 82 }], 'cut', todayISO()), false);
});

test('jumpAfterBreak: вага нижча за тренд — пояснювати нічого', () => {
  assert.equal(jumpAfterBreak([...flat(20, 5), { date: ago(0), weight: 78 }], 'cut', todayISO()), false);
});

test('jumpAfterBreak: стрибок рахується від тренду до сьогодні, а не від останнього сирого', () => {
  // тренд ~80, останнє сире 82 (шум), сьогодні 81.2: від сирого −0.8, від тренду +1.2
  const e = [...flat(30, 6), { date: ago(5), weight: 82 }, { date: ago(0), weight: 81.2 }];
  assert.equal(jumpAfterBreak(e, 'cut', todayISO()), true);
});

test('jumpAfterBreak: на наборі ріст — не регрес; на підтримці пояснюємо', () => {
  const e = [...flat(20, 4), { date: ago(0), weight: 82 }];
  assert.equal(jumpAfterBreak(e, 'gain', todayISO()), false);
  assert.equal(jumpAfterBreak(e, 'hold', todayISO()), true);
});

test('jumpAfterBreak: без сьогоднішнього зважування, з одним записом і з записами без ваги', () => {
  assert.equal(jumpAfterBreak(flat(20, 4), 'cut', todayISO()), false);
  assert.equal(jumpAfterBreak([{ date: ago(0), weight: 82 }], 'cut', todayISO()), false);
  // день з одними перемикачами не закриває перерву
  const e = [...flat(20, 5), { date: ago(2), weight: null, protein: true }, { date: ago(0), weight: 82 }];
  assert.equal(jumpAfterBreak(e, 'cut', todayISO()), true);
});

test('jumpAfterBreak: довга перерва з тижнем і більше теж рахується', () => {
  assert.equal(jumpAfterBreak([...flat(40, 12), { date: ago(0), weight: 81.5 }], 'cut', todayISO()), true);
});

/* ── B-027: «повернення рахується» ── */
import { warmReturn, WARM_RETURN_MIN, WARM_RETURN_MAX } from '../js/calc.js';

test('warmReturn: межі перерви 3–6 днів (D-022; екран повернення — від 7)', () => {
  assert.equal(WARM_RETURN_MIN, 3);
  assert.equal(WARM_RETURN_MAX, 6);
  // стан ДО збереження: останнє зважування N днів тому, сьогодні ще немає
  const at = n => warmReturn(flat(30, n), todayISO());
  assert.equal(at(1), false, 'учора зважувався — звичайне «записано»');
  assert.equal(at(2), false, 'один пропущений день — ще не повернення (D-022)');
  assert.equal(at(3), true);
  assert.equal(at(4), true);
  assert.equal(at(6), true);
  assert.equal(at(7), false, 'від 7 днів — екран повернення, слово не дублюємо');
  assert.equal(at(12), false);
});

test('warmReturn: не повторюється того самого дня', () => {
  // сьогодні вага вже є — повторне збереження це правка, а не повернення
  assert.equal(warmReturn([...flat(30, 4), { date: ago(0), weight: 80.2 }], todayISO()), false);
  // сьогоднішній запис з одними перемикачами — ще не зважування
  assert.equal(warmReturn([...flat(30, 4), { date: ago(0), weight: null, protein: true }], todayISO()), true);
});

test('warmReturn: перше зважування взагалі й дні з одними перемикачами', () => {
  assert.equal(warmReturn([], todayISO()), false);
  assert.equal(warmReturn([{ date: ago(3), weight: null, trained: true }], todayISO()), false);
  // день з одними перемикачами перерву не закриває (як у jumpAfterBreak)
  assert.equal(warmReturn([...flat(30, 5), { date: ago(1), weight: null, protein: true }], todayISO()), true);
});
