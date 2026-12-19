/* hakari — тести tools/analyze.py (B-005)
 *
 * Запуск з кореня:   node --test
 *
 * Генерує вигаданий бекап у тимчасовій папці, запускає analyze.py з
 * --json і звіряє тренди з js/calc.js: та сама EMA, ті самі пропуски.
 * Жодного реального бекапу в репозиторії — усі числа вигадані тут.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildSeries, buildFatSeries, addDays } from '../js/calc.js';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'analyze.py');
const dir = mkdtempSync(join(tmpdir(), 'hakari-analyze-'));
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} ≠ ${b}`);

function run(payload, ...args) {
  const file = join(dir, `hakari-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, typeof payload === 'string' ? payload : JSON.stringify(payload));
  return spawnSync('python3', [SCRIPT, file, ...args], { encoding: 'utf8' });
}

/* Вигаданий бекап: пів року, вага повільно йде вниз з шумом, тижневі
   пропуски, обміри щотижня з пропусками й одним неповним. */
const END = '2026-11-30';
const START = '2026-06-01';
function fakeBackup() {
  const daily = [], weekly = [];
  for (let i = 0, d = START; d <= END; i++, d = addDays(d, 1)) {
    if (i % 23 >= 18) continue;                       // п'ять днів без зважування раз на ~3 тижні
    daily.push({ date: d, weight: 90 - i * 0.03 + ((i * 7) % 5 - 2) * 0.2, protein: i % 2 === 0 });
    if (i % 7 === 0 && i % 35 !== 14) {
      weekly.push(i === 70 ? { date: d, waist: 95 } : { date: d, neck: 41, waist: 98 - i * 0.03 });
    }
  }
  daily.push({ date: addDays(END, -3) });             // день без ваги — лише перемикачі
  return {
    app: 'hakari', version: 3,
    profile: { height: 178, sex: 'm', phases: [{ date: '2026-11-01', phase: 'hold' }] },
    daily, weekly, photos: [],
  };
}

test('analyze.py: тренди ваги й жиру збігаються з calc.js', () => {
  const b = fakeBackup();
  const r = run(b, '--json');
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  const lastDay = [...b.daily, ...b.weekly].map(r => r.date).sort().at(-1);
  assert.equal(out.end, lastDay);                             // кінець — останній день з даними
  assert.equal(out.start, addDays(lastDay, -90));

  const series = buildSeries(b.daily);                        // тягнеться до сьогодні — беремо за датою
  const at = d => series.filter(p => p.date <= d).at(-1);
  near(out.weight.to, at(out.end).trend, 'тренд ваги в кінці');
  near(out.weight.from, at(addDays(out.start, -1)).trend, 'тренд ваги перед кварталом');
  assert.equal(out.weighins, series.filter(p => p.date >= out.start && p.date <= out.end && p.weight != null).length);

  const fat = buildFatSeries(b.weekly, b.profile);
  near(out.fat.to, fat.at(-1).trend, 'тренд жиру в кінці');
  near(out.fat.from, fat.filter(p => p.date < out.start).at(-1).trend, 'тренд жиру перед кварталом');

  // квартал починається з кінця серпня, але ті дні серпня — без зважувань:
  // місяця без зважувань у звіті немає зовсім (не рядок «0»).
  // Листопад — підтримка.
  assert.equal(out.start.slice(5, 7), '08');
  assert.deepEqual(out.months.map(m => m.month), [9, 10, 11]);
  const oct = out.months[1];
  near(oct.change, at('2026-10-31').trend - at('2026-09-30').trend, 'зміна за жовтень');
  assert.equal(out.months[2].phase, 'hold');
  assert.equal(oct.phase, 'cut');
});

test('analyze.py: --end обрізає квартал, пізніші дані не враховані', () => {
  const b = fakeBackup();
  const out = JSON.parse(run(b, '--json', '--end', '2026-09-15').stdout);
  assert.equal(out.end, '2026-09-15');
  const series = buildSeries(b.daily);
  near(out.weight.to, series.find(p => p.date === '2026-09-15').trend, 'тренд на --end');
  assert.ok(out.months.every(m => m.to <= '2026-09-15'));
});

test('analyze.py: неповний місяць підписаний днями вікна (B-021)', () => {
  const b = fakeBackup();
  // останній день з даними — 27 листопада: вересень і жовтень повні,
  // листопад — до 27
  const full = JSON.parse(run(b, '--json').stdout);
  assert.equal(full.end, '2026-11-27');
  assert.deepEqual(full.months.map(m => m.partial), [false, false, true]);
  const fullText = run(b).stdout;
  assert.match(fullText, /  вересень +[−+]/);
  assert.match(fullText, /листопад до 27 /);

  // квартал 2026-07-14 — 2026-10-12: липень обрізаний початком, жовтень — кінцем
  const out = JSON.parse(run(b, '--json', '--end', '2026-10-12').stdout);
  assert.equal(out.start, '2026-07-14');
  const [jul, aug, sep, oct] = out.months;
  assert.deepEqual([jul.partial, aug.partial, sep.partial, oct.partial], [true, false, false, true]);
  assert.equal(jul.window_from, '2026-07-14');
  assert.equal(jul.window_days, 18);
  assert.equal(oct.window_days, 12);
  const text = run(b, '--end', '2026-10-12').stdout;
  assert.match(text, /липень з 14 /);
  assert.match(text, /жовтень до 12 /);
  assert.match(text, /  серпень +[−+]/);              // повний місяць — лише назва

  // записи почались посеред місяця: вікно від першого зважування
  const late = fakeBackup();
  late.daily = late.daily.filter(r => r.date >= '2026-09-12');
  const lo = JSON.parse(run(late, '--json').stdout);
  assert.equal(lo.months[0].month, 9);
  assert.equal(lo.months[0].window_from, '2026-09-12');
  assert.equal(lo.months[0].window_days, 19);
  assert.match(run(late).stdout, /вересень з 12 /);
});

test('analyze.py: звіт у терміналі — без цілей і без «провальних» слів', () => {
  const r = run(fakeBackup());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /днів зі зважуванням/);
  assert.match(r.stdout, /тренд ваги/);
  assert.match(r.stdout, /тренд жиру/);
  for (const bad of ['не досяг', 'відстаєш', 'ціль', 'цілі', 'норм', 'пропущено', 'з 91', '%  з']) {
    assert.ok(!r.stdout.includes(bad), `у звіті «${bad}»`);
  }
});

test('analyze.py: без зросту — тренду жиру немає, а не помилка', () => {
  const b = fakeBackup();
  b.profile = {};
  const r = run(b);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /бракує: зріст і стать/);
});

test('analyze.py: порожній бекап і чужий файл', () => {
  const empty = run({ app: 'hakari', daily: [], weekly: [], photos: [] });
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.stdout, /ще немає записів/);
  assert.notEqual(run({ app: 'other' }).status, 0);
  assert.notEqual(run('не json').status, 0);
});

test('analyze.py: --end пізніше за останні дані — місяць до останнього дня з даними (B-026)', () => {
  const b = fakeBackup();
  // останній день з даними — 27 листопада, --end — кінець грудня
  const out = JSON.parse(run(b, '--json', '--end', '2026-12-31').stdout);
  assert.equal(out.end, '2026-12-31');
  const nov = out.months.find(m => m.month === 11);
  assert.equal(nov.partial, true, 'листопад обірвався 27-го — не повний');
  assert.equal(nov.to, '2026-11-27');
  assert.equal(nov.window_days, 27);
  assert.ok(!out.months.some(m => m.month === 12), 'грудня без даних у звіті немає');
  // темп — той самий, що й без --end
  const plain = JSON.parse(run(b, '--json').stdout).months.find(m => m.month === 11);
  near(nov.per_week, plain.per_week, 'темп листопада');
  assert.match(run(b, '--end', '2026-12-31').stdout, /листопад до 27 /);
});

test('analyze.py: квартал без записів — один рядок, без тренду (B-029)', () => {
  const b = fakeBackup();
  // останні дані — 27 листопада; квартал до кінця березня їх не містить
  const out = JSON.parse(run(b, '--json', '--end', '2027-03-31').stdout);
  assert.equal(out.empty, true);
  assert.equal(out.weighins, 0);
  assert.equal(out.weight, null, 'тренду ваги без зважувань немає');
  assert.equal(out.fat, null, 'тренду жиру без обмірів немає');
  assert.deepEqual(out.months, []);
  const text = run(b, '--end', '2027-03-31').stdout;
  assert.match(text, /у цьому кварталі записів немає/);
  for (const bad of ['тренд ваги', 'тренд жиру', '+0.0', 'днів зі зважуванням', 'бракує']) {
    assert.ok(!text.includes(bad), `у звіті порожнього кварталу «${bad}»`);
  }

  // у кварталі лише обмір, без зважувань: тренд ваги — «немає», а не X → X
  const m = fakeBackup();
  m.weekly.push({ date: '2027-02-01', neck: 41, waist: 92 });
  const mo = JSON.parse(run(m, '--json', '--end', '2027-03-31').stdout);
  assert.equal(mo.empty, false);
  assert.equal(mo.weight, null);
  assert.equal(mo.fat.measures, 1);
  assert.match(run(m, '--end', '2027-03-31').stdout, /тренд ваги +зважувань за квартал немає/);

  // у кварталі лише зважування: обміри є раніше — не «бракує», а «немає за квартал»
  const w = fakeBackup();
  w.daily.push({ date: '2027-02-01', weight: 85 });
  const wt = run(w, '--end', '2027-03-31').stdout;
  assert.match(wt, /тренд жиру +обмірів за квартал немає/);
  assert.ok(!wt.includes('бракує'));
});

test('analyze.py: неповний обмір у кварталі й нуль без знака (B-030)', () => {
  // у кварталі лише неповний обмір (тільки талія), повні були раніше
  const b = fakeBackup();
  b.daily.push({ date: '2027-02-01', weight: 85 });
  b.weekly.push({ date: '2027-02-01', waist: 92 });
  const out = JSON.parse(run(b, '--json', '--end', '2027-03-31').stdout);
  assert.equal(out.fat, null);
  assert.equal(out.fat_partial, true);
  const text = run(b, '--end', '2027-03-31').stdout;
  assert.match(text, /тренд жиру +повних обмірів за квартал немає/);
  assert.ok(!text.includes('бракує'));

  // зміна, що округлюється до нуля, — «0.0» без знака, і «−0.0», і «+0.0»
  const flat = {
    app: 'hakari', version: 3, profile: {}, photos: [], weekly: [],
    daily: [{ date: '2026-10-01', weight: 80 }, { date: '2026-10-10', weight: 79.6 }],
  };
  const fo = JSON.parse(run(flat, '--json').stdout);
  assert.ok(fo.weight.change < 0 && fo.weight.change > -0.05, `зміна ${fo.weight.change}`);
  const ft = run(flat).stdout;
  assert.match(ft, /\(0\.0 кг\)/);
  assert.ok(!/[−+-]0\.0 кг/.test(ft), 'нуль зі знаком');
  flat.daily[1].weight = 80.4;
  const up = run(flat).stdout;
  assert.match(up, /\(0\.0 кг\)/);
  assert.ok(!/[−+-]0\.0 кг/.test(up), 'нуль зі знаком');
});
