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
