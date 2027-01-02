/* hakari — екрани і взаємодія */

import * as db from './db.js';
import {
  todayISO, fmtShort, fmtKg, fmtSigned, fmtPct, daysBetween, addDays,
  buildSeries, rateKgPerWeek, consistency, recentMap, daysSinceLast, marksTally, totalWeighins,
  rateWarning, isFlatRate, fmtRate, buildFatSeries, buildWaistSeries, fatRatePerMonth,
  isRecomposition, usualWeekday, previousMeasure,
  phaseAt, withPhase, measureDrop, totalIsPassed, plateau,
  withHoldBreak, holdUntil, dueReturn, goalPct, goalReached, jumpAfterBreak, warmReturn, cutSince,
  GOAL_MIN_PCT, GOAL_MAX_PCT,
  CONSISTENCY_GOAL, FAST_LOSS_PCT, FAST_GAIN_PCT, MEASURE_STALE_DAYS,
} from './calc.js';
import { monthBack } from './calc.js';
import { renderChart, renderEnso, playChart } from './chart.js';
import { currentKou } from './kou.js';
import { photoTakenDate } from './exif.js';

const $ = id => document.getElementById(id);

/* Версія коду. Піднімати разом з CACHE у sw.js — показується внизу «записи»,
   щоб з телефону було видно, що саме зараз працює. */
const VERSION = 45;

/* Тепле слово на першому зважуванні після короткої перерви (B-027). */
const WARM_WORD = 'добре, що ти тут';

/* Речення екрана повернення, що розгортаються тапом (B-023, B-025). */
const EXPANDABLE = ['okaeri-why', 'okaeri-plan-text'];

/* стан у пам'яті: усе перемальовуємо з нього, щоб не смикати базу */
const state = {
  entries: [],
  weekly: [],
  photos: [],
  profile: null,
  range: 30,
  breakNote: null,   // дата, коли записано стрибок після перерви (B-018), тільки в пам'яті
  warmDay: null,     // дата, коли перше зважування після 3–6 днів дало тепле слово (B-027), тільки в пам'яті
  metric: 'kg',          // обране на «тренд»: 'kg', 'fat' або 'waist'; без даних показуємо вагу
  compareMode: false,
  monthPhotos: null,    // id пари фото «місяць тому → зараз» (B-007)
  plateauPhotos: null,  // id пари фото «початок плато → зараз» (B-010)
  comparePick: [],
};

/* ═════════════════════════  запуск  ═════════════════════════ */

init();

async function init() {
  db.requestPersistence();                 // навмисно без await — не блокує перший екран
  registerSW();

  if (isBrowserTab()) { await showBrowserNotice(); return; }

  state.profile = await db.getProfile();
  state.entries = await db.daily.all();
  state.weekly = await db.weekly.all();
  state.photos = await db.photos.all();

  const returned = await applyDueReturn();

  bindNav();
  bindEntry();
  bindTrend();
  bindLog();
  bindPhotos();

  $('version').textContent = `версія ${VERSION}`;
  showDay();
  renderAll();
  if (returned) toastReturn();

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshIfNewDay();
  });
  window.addEventListener('pageshow', refreshIfNewDay);
}

/* ── новий день у відкритому застосунку ──
 *
 * iOS не закриває застосунок з домашнього екрана, а тримає його у фоні
 * годинами. Вранці він повертається тим, що намалював учора: вчорашня
 * дата, «записано», натиснуті перемикачі — і тап по «білок» тоді
 * вимикає його замість увімкнути. Тому при поверненні звіряємо дату. */

let shownDay = null;

function showDay() {
  shownDay = todayISO();
  $('today-date').textContent = fmtShort(shownDay);
  $('kou-name').textContent = currentKou().name;
}

async function refreshIfNewDay() {
  if (todayISO() === shownDay) return;
  const returned = await applyDueReturn();
  showDay();
  renderAll();
  if (returned) toastReturn();
}

/* ── повернення після двох тижнів підтримки (B-015) ──
   Записується при першому відкритті після дати повернення, датою цієї
   дати. Одне тихе повідомлення — без «час повертатись до роботи». */
async function applyDueReturn() {
  const phases = dueReturn(state.profile.phases, todayISO());
  if (!phases) return false;
  state.profile = { ...state.profile, phases };
  await db.setProfile({ phases });
  return true;
}

function toastReturn() {
  toast('два тижні підтримки позаду, етап знову схуднення', 4000);
}

/* ── вкладка браузера замість іконки ──────────────────────────
 *
 * На iOS у застосунка з домашнього екрана своє сховище, окреме від
 * Safari. Той самий сайт у вкладці — це інша база: порожня історія,
 * і введена там вага лягає в паралельну копію, якої більше ніколи
 * не побачиш. Помилка тиха, тому ввід у вкладці просто закритий.
 *
 * Потрібно це через нагадування: Команди вміють «Відкрити URL», але
 * не вміють відкрити застосунок з домашнього екрана (у списку його
 * немає). Отже вкладка вранці таки відкриється — хай вона буде
 * сигналом «тапни іконку», а не місцем, де можна зіпсувати дані.
 *
 * localhost виняток: інакше розробка перетворилась би на роботу
 * наосліп — так само, як service worker там навмисно не кешує.
 */

function isBrowserTab() {
  // список тримаємо всередині: init() викликається вище за це місце,
  // і const на рівні модуля був би ще в тимчасовій мертвій зоні
  if (['localhost', '127.0.0.1'].includes(location.hostname)) return false;
  const standalone = navigator.standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches;
  return !standalone;
}

async function showBrowserNotice() {
  $('browser').hidden = false;

  /* якщо в цю вкладку колись уже щось ввели — дати це забрати,
     а не сховати мовчки разом з екраном */
  const stray = await db.daily.all();
  if (!stray.length) return;

  $('browser-rescue').hidden = false;
  $('browser-count').textContent =
    `у цій вкладці ${stray.length} ${plural(stray.length, 'запис', 'записи', 'записів')}`;
  $('browser-export').addEventListener('click', doExport);
}

function renderAll() {
  renderToday();
  renderTrend();
  renderLog();
}

/* ═════════════════════════  навігація  ═════════════════════════ */

/* перехід, що зараз доганяє (fall ще не доіграв) — щоб швидкий
   повторний тап не лишив по собі два одночасно "активні" екрани */
let leaving = null;

function bindNav() {
  $('nav').addEventListener('click', e => {
    const btn = e.target.closest('button[data-screen]');
    if (!btn || btn.getAttribute('aria-selected') === 'true') return;
    switchScreen(btn);
  });
}

function switchScreen(btn) {
  const next = $('s-' + btn.dataset.screen);
  for (const b of $('nav').children) b.setAttribute('aria-selected', String(b === btn));

  if (leaving) {
    leaving.el.removeEventListener('animationend', leaving.onEnd);
    leaving.el.classList.remove('is-active', 'is-leaving');
    leaving = null;
  }

  const current = document.querySelector('.screen.is-active');
  const reveal = () => {
    if (current) current.classList.remove('is-active', 'is-leaving');
    next.classList.add('is-active');
    window.scrollTo(0, 0);
    if (next.id === 's-trend') playChart($('chart'));   // мазок домальовується, коли його видно
    if (next.id === 's-today') syncExpand();           // обрізане чи ні, видно лише на видимому екрані
  };

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!current || current === next || reduced) { reveal(); return; }

  current.classList.remove('is-active');
  current.classList.add('is-leaving');
  const onEnd = e => {
    if (e.target !== current) return;
    current.removeEventListener('animationend', onEnd);
    leaving = null;
    reveal();
  };
  current.addEventListener('animationend', onEnd);
  leaving = { el: current, onEnd };
}

/* ═════════════════════════  сьогодні  ═════════════════════════ */

function todayRecord() {
  return state.entries.find(e => e.date === todayISO()) || null;
}

function renderToday() {
  const series = buildSeries(state.entries);
  const last = series.length ? series[series.length - 1] : null;

  /* велика цифра — це ТРЕНД, а не сьогоднішня вага.
     Сира вага стрибає на ±1 кг від солі й сну; показувати її як
     головний результат — найшвидший спосіб втратити мотивацію.
     Десята частка йде меншим кеглем і приглушено: цілі кілограми
     читаються першими, а найрухливіша частина числа перестає тягнути
     погляд на себе щоранку. */
  $('trend-value').innerHTML = last
    ? `${splitKg(last.trend)}<span class="figure__unit">кг</span>`
    : `—<span class="figure__unit">кг</span>`;

  /* енсо = консистентність за 30 днів */
  const c = consistency(state.entries);
  renderEnso($('enso-wrap'), c.ratio / CONSISTENCY_GOAL);

  /* дельта за тиждень */
  const rate = rateKgPerWeek(series);
  const deltaEl = $('delta');
  if (rate == null) {
    deltaEl.textContent = state.entries.length ? 'тренд збирається' : 'перше зважування — і почнеться';
  } else {
    const warn = last && rateWarning(rate, last.trend, phase());
    const cls = warn ? 'is-warn' : isFlatRate(rate) ? 'is-flat' : '';
    deltaEl.innerHTML = `<b class="${cls}">${fmtRate(rate)}</b> кг за тиждень`;
  }

  /* ── відсоток жиру ──
     Одна цифра, без кілограмів жирової й сухої маси: питання «скільки
     в мене жиру» має одну відповідь, і вона тут.
     Кольору навмисно не даємо — --shu читався б як тривога, а це
     просто показник, не попередження. Немає даних — немає й рядка:
     порожній стан на головному екрані працює як щоденний докір. */
  const fatEl = $('fat');
  const m = latestMeasured();
  if (!m) {
    fatEl.hidden = true;
  } else {
    fatEl.hidden = false;
    $('fat-value').textContent = fmtPct(m.pct);
    const stale = daysBetween(m.date, todayISO()) >= MEASURE_STALE_DAYS;
    fatEl.className = stale ? 'fat is-stale' : 'fat';
  }

  /* «з поверненням» — тихе повернення без докорів */
  const gap = daysSinceLast(state.entries);
  const ok = $('okaeri');
  if (gap != null && gap >= 7) {
    ok.hidden = false;
    $('okaeri-text').innerHTML =
      `минуло ${gap} ${plural(gap, 'день', 'дні', 'днів')}.<br>нічого не загубилось — просто зважся.`;
    /* Власні слова «навіщо я почав» — тільки тут, у день повернення: саме
       тоді вирішується, чи лишитись. У звичайні дні їх на екрані немає,
       а порожнє поле нічого не просить. textContent — це текст людини. */
    const why = $('okaeri-why');
    why.textContent = state.profile.why || '';
    why.hidden = !state.profile.why;
    showPlan('okaeri-plan');
    for (const id of EXPANDABLE) $(id).classList.remove('is-open');
    $('enso-wrap').hidden = true;
  } else {
    ok.hidden = true;
    $('enso-wrap').hidden = false;
  }
  syncExpand();

  /* сьогоднішній запис, якщо вже є */
  const rec = todayRecord();
  $('t-protein-sw').checked = !!(rec && rec.protein);
  $('t-trained-sw').checked = !!(rec && rec.trained);
  renderEntry();
  renderTally();
}

/* ── поле ваги ──
   Сире число на головний екран не виходить. Раніше поле тримало
   введену вагу цілий день — за 60px під трендом, тобто рівно та цифра,
   яка стрибає на ±1 кг від солі й сну й тригерить емоцію. Тепер після
   збереження поле порожнє, а поруч стоїть «записано»: видно, що день
   зарахований, і не видно самого числа. Воно за один тап по полю —
   перевірити описку можна, натрапляти на нього щоранку ні. */
function renderEntry() {
  const rec = todayRecord();
  const saved = rec && rec.weight ? rec.weight : null;
  const input = $('weight');

  // поле під пальцем не чіпаємо: renderToday() смикається й з інших екранів
  if (document.activeElement !== input) input.value = '';
  input.placeholder = saved ? '' : '00.0';
  $('entry-unit').hidden = !!saved;      // «кг» без числа — самотній підпис
  $('entry-done').hidden = !saved;
  /* B-027: після 3–6 днів без ваг на місці «записано» — тепле слово.
     Те саме місце, той самий рядок: висоти екрану не додає. Про
     пропуск і кількість днів — ні слова. До перезапуску, як і B-018. */
  const warm = !!saved && state.warmDay === todayISO();
  $('entry-done').textContent = warm ? WARM_WORD : 'записано';
  $('entry-done').classList.toggle('is-warm', warm);
  /* B-018: пояснення стрибка після перерви — лише в той день, коли його
     записали, і лише до перезапуску: один раз, а не щоранку */
  $('entry-note').hidden = !(saved && state.breakNote === todayISO());
  validateEntry();
}

/* ── підсумок перемикачів за тиждень ──
   Досі перемикачі писались у базу й нічого не повертали; це віддача за
   них — рівно те, що натиснуто, без цілі й без знаменника. Порожнє
   ховаємо цілком, а нуль в одному з двох — разом із його підписом:
   «тренування 0» на головному екрані читається як докір, а не як число. */
function renderTally() {
  fillTally('tally', 'tally', marksTally(state.entries));
}

/** Рядок «білок N · тренування M»: клітинки `<prefix>-protein` і
    `<prefix>-trained`. Нуль ховається разом із підписом, обидва нулі —
    рядка немає. */
function fillTally(rowId, prefix, t) {
  const row = $(rowId);
  row.hidden = !t.protein && !t.trained;
  if (row.hidden) return;
  for (const [key, n] of [['protein', t.protein], ['trained', t.trained]]) {
    const cell = $(`${prefix}-${key}`);
    cell.hidden = !n;
    cell.querySelector('b').textContent = n;
  }
}

/** «75.4» → ціла частина звичайним кеглем, десята — тихішим. */
function splitKg(v) {
  const [whole, frac] = fmtKg(v).split('.');
  return frac ? `${whole}<span class="figure__frac">.${frac}</span>` : whole;
}

function bindEntry() {
  const input = $('weight');

  /* Екран повернення (B-023): власні речення там обрізані до двох рядків,
     щоб поле ваги лишалось на першому екрані; тап по реченню розгортає
     його повністю і згортає назад. */
  for (const id of EXPANDABLE) {
    const el = $(id);
    const toggle = () => { el.classList.toggle('is-open'); syncExpand(); };
    el.addEventListener('click', toggle);
    el.addEventListener('keydown', e => {
      if (el.getAttribute('role') === 'button' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(); }
    });
  }

  input.addEventListener('input', validateEntry);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); saveWeight(); }
  });

  /* тап по полю дістає збережене число — на випадок описки. Вихід
     без правки ховає його знову; набране, але не збережене лишаємо
     на місці, інакше правка зникала б просто під пальцем. */
  input.addEventListener('focus', () => {
    const rec = todayRecord();
    if (!input.value && rec && rec.weight) input.value = String(rec.weight);
  });
  input.addEventListener('blur', () => {
    const rec = todayRecord();
    const typed = parseWeight(input.value);
    if (typed === null || (rec && typed === rec.weight)) renderEntry();
  });
  /* Кнопки тут — підписи зі схованим системним перемикачем усередині
     (див. index.html): лише справжній дотик до перемикача дає на iPhone
     тактильний тік. Тож слухаємо change самого перемикача, а не click. */
  $('save-sw').addEventListener('change', saveWeight);

  for (const [id, key] of [['t-protein-sw', 'protein'], ['t-trained-sw', 'trained']]) {
    $(id).addEventListener('change', async () => {
      const next = $(id).checked;
      await upsertToday({ [key]: next });
      /* перемальовуємо тільки підсумок: renderToday() тут перезаписав би
         поле ваги просто під пальцем, поки цифру ще набирають */
      renderTally();
    });
  }
}

/* B-025: речення на екрані повернення, що розгортаються тапом. Обрізане
   (чи вже розгорнуте) — кнопка з aria-expanded, щоб VoiceOver казав
   «згорнуто / розгорнуто»; коротке, що вміщається, — просто текст, без
   обіцянки розгорнути нічого. Міряти можна лише на видимому екрані:
   невидиме не має висоти, тож атрибути знімаємо до наступного показу. */
function syncExpand() {
  for (const id of EXPANDABLE) {
    const el = $(id);
    const open = el.classList.contains('is-open');
    const can = el.clientHeight > 0 && (open || el.scrollHeight > el.clientHeight + 1);
    if (can) {
      el.setAttribute('role', 'button');
      el.setAttribute('aria-expanded', String(open));
      el.tabIndex = 0;
    } else {
      for (const a of ['role', 'aria-expanded', 'tabindex']) el.removeAttribute(a);
    }
  }
}

/** Кома як десятковий роздільник — на українській розкладці це звична крапка. */
function parseWeight(raw) {
  const v = parseFloat(String(raw).replace(',', '.').trim());
  return Number.isFinite(v) && v >= 30 && v <= 300 ? v : null;
}

function validateEntry() {
  const input = $('weight');
  $('save-sw').disabled = parseWeight(input.value) === null;

  /* У стані спокою після зважування кнопці нема чого робити, а «ЗАПИСАНО»
     і «ЗАПИСАТИ» поруч — два однакові слова в один рядок. Кнопка
     повертається, щойно в полі знову щось набрано. */
  const rec = todayRecord();
  $('save').hidden = !!(rec && rec.weight) && input.value === '';
}

async function saveWeight() {
  const w = parseWeight($('weight').value);
  if (w === null) return;
  /* рахуємо до запису: якщо сьогодні вага вже була, це правка, а не повернення */
  const warm = warmReturn(state.entries, todayISO());
  if (warm) state.warmDay = todayISO();
  await upsertToday({ weight: w });
  /* Рахується в момент запису й живе тільки в пам'яті: після
     перезапуску рядка вже немає, сире число й стрибок не нагадуються. */
  state.breakNote = jumpAfterBreak(state.entries, phase(), todayISO()) ? todayISO() : null;
  $('weight').blur();
  /* B-028: сповіщення тепле лише на самому поверненні. Правка описки в
     тій самій сесії — «записано»; рядок під полем лишається теплим. */
  toast(warm ? WARM_WORD : 'записано');
  renderAll();
}

/* Та сама черга, що й в обмірів: два швидкі тапи (білок, одразу
   тренування) інакше читали б однаковий старий запис, і другий
   перетирав би перший. Попередній стан — з бази, а не з пам'яті. */
let dailyQueue = Promise.resolve();

function upsertToday(patch) {
  const run = dailyQueue.then(async () => {
    const iso = todayISO();
    const prev = (await db.daily.get(iso)) || { date: iso, weight: null, protein: false, trained: false };
    await db.daily.put({ ...prev, ...patch, date: iso });
    state.entries = await db.daily.all();
    if (!state.profile.startDate) {
      // найраніший наявний запис, а не сьогодні: інакше після відновлення
      // з бекапу початок відліку зсунувся б на день імпорту
      const start = state.entries.length ? state.entries[0].date : iso;
      state.profile = { ...state.profile, startDate: start };
      await db.setProfile({ startDate: start });
    }
  });
  dailyQueue = run.catch(() => {});   // одна невдача не має заклинити чергу
  return run;
}

/* ═════════════════════════  склад тіла  ═════════════════════════ */

/**
 * Тренд жиру на дату останнього обміру, з якого формула дала число.
 * Не сирий обмір: як і з вагою, головна цифра — згладжена. Неповні
 * обміри пропускаються, тож забута шия не гасить показник.
 */
function latestMeasured() {
  const fat = buildFatSeries(state.weekly, state.profile);
  if (!fat.length) return null;
  const last = fat[fat.length - 1];
  return { date: last.date, pct: last.trend };
}

/* Записи йдуть чергою, і попередній стан читається з бази, а не з
   пам'яті. Інакше два швидкі збереження підряд (ввів шию, одразу
   талію) читають однаково порожній запис і друге перетирає перше —
   обмір зникає мовчки. */
let weeklyQueue = Promise.resolve();

function upsertWeekly(patch) {
  const run = weeklyQueue.then(async () => {
    const iso = todayISO();
    const prev = (await db.weekly.get(iso)) || { date: iso };
    await db.weekly.put({ ...prev, ...patch, date: iso });
    state.weekly = await db.weekly.all();
  });
  weeklyQueue = run.catch(() => {});
  return run;
}

/* ═════════════════════════  тренд  ═════════════════════════ */

function bindTrend() {
  $('ranges').addEventListener('click', e => {
    const btn = e.target.closest('button[data-range]');
    if (!btn) return;
    for (const b of $('ranges').children) b.setAttribute('aria-selected', String(b === btn));
    state.range = Number(btn.dataset.range);
    renderTrend();
    playChart($('chart'));
  });
  $('metric').addEventListener('click', e => {
    const btn = e.target.closest('button[data-metric]');
    if (!btn) return;
    state.metric = btn.dataset.metric;
    renderTrend();                       // вона ж позначає обрану кнопку
    playChart($('chart'));
  });
}

/** Точки в межах обраного діапазону. «усе» — без обрізання. */
function inRange(points) {
  if (!(state.range > 0)) return points;
  const start = addDays(todayISO(), -(state.range - 1));
  const i = points.findIndex(p => p.date >= start);
  if (i < 0) return points.slice(-1);
  /* рідкі точки (жир) заходять у вікно лінією з попередньої, а не
     обриваються на першому обмірі всередині: інакше при тижневому
     ритмі 30 днів часто показували б три точки замість чотирьох */
  return points.slice(i > 0 && points[i].date > start ? i - 1 : i);
}

function renderTrend() {
  const fat = buildFatSeries(state.weekly, state.profile);
  const waist = buildWaistSeries(state.weekly);
  /* Перемикач з'являється з першим обміром: до того нема що показати, а
     порожній графік — той самий докір, що й порожній рядок. З тієї ж
     причини кожна кнопка є лише тоді, коли є її дані: талія без шиї чи
     зросту дає «талію», але не «жир». */
  const has = { kg: true, fat: fat.length > 0, waist: waist.length > 0 };
  const metric = has[state.metric] ? state.metric : 'kg';
  $('metric').hidden = !has.fat && !has.waist;
  for (const b of $('metric').children) {
    b.hidden = !has[b.dataset.metric];
    b.setAttribute('aria-selected', String(b.dataset.metric === metric));
  }
  if (metric === 'fat') renderFatTrend(fat);
  else if (metric === 'waist') renderWaistTrend(waist);
  else renderWeightTrend();

  /* рекомпозиція — на обох графіках: на вазі вона потрібна найбільше,
     бо саме там здається, що нічого не рухається */
  $('recomp').hidden = !isRecomposition(buildSeries(state.entries), fat);
  renderPlateau();
}

/* ── плато як подія (B-010) ──
   Тільки в «тренд», ніколи на «сьогодні». Якщо в цей же час є рядок
   рекомпозиції — показується він: рух є, просто не на вагах. Слова
   спокійні: «стоять», а не «застряг»; пропозиція, а не вимога. Без
   числа днів: воно росло б щодня, поки нічого не рухається, — родич
   стріку. Викликається і з renderPhotos(): видалене фото не має лишати
   в парі відкликаний URL. */
function renderPlateau() {
  const fat = buildFatSeries(state.weekly, state.profile);
  const series = buildSeries(state.entries);
  const p = isRecomposition(series, fat) ? null
    : plateau({ series, weekly: state.weekly, fat, photos: state.photos, phase: phase(), phases: state.profile.phases });
  state.plateauPhotos = p?.photos ?? null;
  $('plateau').hidden = !p;
  showPlan('plateau-plan');
  if (!p) return;
  // ті самі дні, що й плато, від його початку до сьогодні включно
  fillTally('plateau-marks', 'plateau', marksTally(state.entries, p.days + 1, todayISO()));
  $('plateau-fat').hidden = !p.fat;
  if (p.fat) $('k-plateau-fat').textContent = `${p.fat.then.toFixed(1)} → ${fmtPct(p.fat.now)}`;
  const a = p.photos && photoURL(p.photos.then);
  const b = p.photos && photoURL(p.photos.now);
  $('plateau-photos').hidden = !(a && b);
  if (a && b) {
    $('plateau-a-img').src = a;
    $('plateau-b-img').src = b;
  }
}

/* Один тап з блоку плато: підтримка на два тижні, далі схуднення само.
   Плато показується тільки на схудненні, тож після тапу блок зникає. */
async function startHoldBreak() {
  const phases = withHoldBreak(state.profile.phases, todayISO());
  await savePhases(phases);
  renderAll();
  toast(`підтримка до ${fmtShort(holdUntil(phases, todayISO()))}`, 3000);
}

/* позначки фото під лінією графіка: тап відкриває знімок */
function chartPhotos() {
  return { photos: state.photos.map(p => ({ date: p.date, id: p.id })), onPhoto: openPhoto };
}

function renderWeightTrend() {
  const full = buildSeries(state.entries);
  const series = inRange(full).map(p => ({ date: p.date, raw: p.weight, trend: p.trend, gap: p.weight == null }));

  renderChart($('chart'), series, { unit: ' кг', ...chartPhotos() });

  if (!full.length) {
    for (const id of ['k-start', 'k-now', 'k-total', 'k-rate']) $(id).textContent = '—';
    $('rate-note').hidden = true;
    return;
  }

  const first = full[0];
  const last = full[full.length - 1];
  const total = last.trend - first.trend;
  const rate = rateKgPerWeek(full);

  $('k-start').textContent = `${fmtKg(first.trend)} кг · ${fmtShort(first.date)}`;
  $('k-now').textContent = `${fmtKg(last.trend)} кг`;

  $('k-total').textContent = `${fmtSigned(total, 1)} кг`;
  $('k-total').className = 'kv__v' + (totalIsPassed(total, phase()) ? '' : ' is-dim');

  $('k-rate').textContent = rate == null ? '—' : `${fmtRate(rate)} кг / тиж`;
  const warn = rateWarning(rate, last.trend, phase());
  $('k-rate').className = 'kv__v' + (warn ? ' is-warn' : '');

  /* Нагляд за темпом читає етап (D-009). Схуднення: понад ~1% маси на
     тиждень — зона втрати м'язів. Набір: понад ~0.5% — більша частка
     набору йде в жир. Підтримка: нічого. */
  const note = $('rate-note');
  note.hidden = !warn;
  if (warn?.kind === 'loss') {
    note.innerHTML =
      `Темп ${warn.pct.toFixed(1)}% маси на тиждень — вище за орієнтир ${FAST_LOSS_PCT}%.<br>` +
      `На такій швидкості зазвичай починає йти й м’яз. Варто додати їжі або збільшити білок.`;
  } else if (warn?.kind === 'gain') {
    note.innerHTML =
      `Набір ${warn.pct.toFixed(1)}% маси на тиждень — вище за орієнтир ${FAST_GAIN_PCT}%.<br>` +
      `На такій швидкості більша частка набору зазвичай іде в жир, а не в м’яз.`;
  }
}

/* ── тренд обмірів: жир і талія ──
 * Той самий графік і ті самі рядки, інші дані. Лінія йде через обміри,
 * між ними — пряма: тиждень між обмірами — це ритм, а не пропуск.
 * Золотою тріщиною стає лише проміжок, довший за MEASURE_STALE_DAYS.
 * Ні цілі, ні лінії «до 15%», ні попереджень про темп — тільки рух.
 *
 * key — поле сирого обміру, fmt — число з одиницею, unit — одиниця для
 * «разом» і «темпу». */
function renderMeasureTrend(points, { key, fmt, unit }) {
  const today = todayISO();
  const pts = points.map((p, i) => ({
    date: p.date, raw: p[key], trend: p.trend,
    gap: i > 0 && daysBetween(points[i - 1].date, p.date) >= MEASURE_STALE_DAYS,
  }));
  const last = points[points.length - 1];
  // лінія доходить до сьогодні, як і у ваги; давно не міряно — тріщиною
  if (last.date < today) {
    pts.push({ date: today, raw: null, trend: last.trend, gap: daysBetween(last.date, today) >= MEASURE_STALE_DAYS });
  }

  // один обмір — ще не лінія, а горизонталь до сьогодні нічого не каже
  renderChart($('chart'), points.length < 2 ? [] : inRange(pts),
    { fmt, empty: 'ще замало обмірів', rawMark: 'enso', ...chartPhotos() });

  const first = points[0];
  const total = last.trend - first.trend;
  const rate = fatRatePerMonth(points);

  $('k-start').textContent = `${fmt(first.trend)} · ${fmtShort(first.date)}`;
  $('k-now').textContent = fmt(last.trend);

  $('k-total').textContent = `${fmtSigned(total, 1)}${unit}`;
  $('k-total').className = 'kv__v';

  $('k-rate').textContent = rate == null ? '—' : `${fmtSigned(rate, 1)}${unit} / міс`;
  $('k-rate').className = 'kv__v';

  $('rate-note').hidden = true;
  return total;
}

function renderFatTrend(fat) {
  const total = renderMeasureTrend(fat, { key: 'pct', fmt: v => fmtPct(v), unit: '%' });
  $('k-total').classList.toggle('is-dim', !(total < -0.2));
}

/* Талія (B-031): ріст не приглушується й не виділяється — на наборі він
   нормальний, а число й так каже все. */
function renderWaistTrend(waist) {
  renderMeasureTrend(waist, { key: 'waist', fmt: v => `${v.toFixed(1)} см`, unit: ' см' });
}

/* ═════════════════════════  записи  ═════════════════════════ */

function bindLog() {
  $('log').addEventListener('click', async e => {
    const btn = e.target.closest('button[data-del]');
    if (btn) {
      await db.daily.del(btn.dataset.del);
      state.entries = await db.daily.all();
      renderAll();
      toast('видалено');
      return;
    }
    /* Тап по рядку відкриває «видалити» саме в ньому й закриває решту:
       стерти день з першого дотику не можна, як і фото в галереї. */
    const row = e.target.closest('.log__item');
    if (!row) return;
    const open = row.classList.contains('is-open');
    for (const li of $('log').children) li.classList.remove('is-open');
    row.classList.toggle('is-open', !open);
  });

  bindProfileField('p-height', 'height', v => (v >= 100 && v <= 250 ? v : null));

  /* Етап (D-009): перемикається рідко, тут, у профілі. Зберігається
     історія переходів з датами — поточний етап виводиться з неї. */
  $('p-phase').addEventListener('click', async e => {
    const btn = e.target.closest('button[data-phase]');
    if (!btn || btn.dataset.phase === phase()) return;
    await savePhases(withPhase(state.profile.phases, btn.dataset.phase, todayISO()));
    renderAll();
    toast('збережено');
  });

  /* Закрита ціль етапу (B-009): по change, як решта профілю. Після
     збереження поле знову порожнє — число цілі не показується ніде. */
  $('p-goal').addEventListener('change', async () => {
    const inp = $('p-goal');
    const typed = inp.value.trim();
    const pct = goalPct(typed);
    inp.value = '';
    /* поза межами — не мовчки: тихий підпис без числа й без червоного (B-020) */
    $('p-goal-bad').textContent = `не збережено — число від ${GOAL_MIN_PCT} до ${GOAL_MAX_PCT}`;
    $('p-goal-bad').hidden = pct != null || !typed;
    if (pct == null) { renderLog(); return; }
    const goal = { pct, date: todayISO() };
    state.profile = { ...state.profile, goal };
    await db.setProfile({ goal });
    renderLog();
    toast('збережено');
  });
  $('p-goal-clear').addEventListener('click', async () => {
    await clearGoal();
    renderLog();
    toast('збережено');
  });

  /* Що далі після завершеного етапу: інший етап або лишити схуднення.
     Будь-який вибір стирає ціль — відмітка була один раз. */
  $('goal-next').addEventListener('click', async e => {
    const btn = e.target.closest('button[data-next]');
    if (!btn) return;
    if (btn.dataset.next === 'cut') await clearGoal();
    else await savePhases(withPhase(state.profile.phases, btn.dataset.next, todayISO()));
    renderAll();
    toast('збережено');
  });

  $('p-sex').addEventListener('click', async e => {
    const btn = e.target.closest('button[data-sex]');
    if (!btn) return;
    const sex = btn.dataset.sex;
    state.profile = { ...state.profile, sex };
    await db.setProfile({ sex });
    renderAll();
  });

  /* «навіщо я почав» і план «якщо-то» (B-019) — по change, як решта
     профілю. Порожнє стирає. Обидва речення живуть лише на екрані
     «з поверненням» (план — ще й у плато на «тренд»). */
  for (const [id, key] of [['p-why', 'why'], ['p-plan', 'plan']]) {
    $(id).addEventListener('change', async () => {
      const v = $(id).value.replace(/\s+/g, ' ').trim().slice(0, 200) || null;
      if (v === (state.profile[key] ?? null)) return;
      state.profile = { ...state.profile, [key]: v };
      await db.setProfile({ [key]: v });
      renderAll();
      toast('збережено');
    });
  }

  /* Обміри зберігаються так само, як профіль: по change, без кнопки.
     Тижневий ввід і так рідкий — не додаємо до нього ще один тап. */
  bindMeasure('m-neck', 'neck', 20, 70);
  bindMeasure('m-waist', 'waist', 40, 200);
  bindMeasure('m-hips', 'hips', 50, 200);

  /* Стан згорток далі належить людині, тому вирішуємо його один раз
     на старті, а не в renderLog(): інакше перемальовування після
     кожного збереження саме розкривало б те, що щойно згорнули. */
  $('fold-profile').open = !state.profile.height || !state.profile.sex;
  $('fold-how').open = state.weekly.length < 3;

  $('export').addEventListener('click', doExport);
  $('import-btn').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', doImport);
}

function bindProfileField(id, key, validate) {
  const inp = $(id);
  inp.addEventListener('change', async () => {
    const raw = inp.value.replace(',', '.').trim();
    const v = validate(parseFloat(raw));
    if (v === null || Number.isNaN(v)) { renderLog(); return; }   // тихо відкочуємо
    state.profile = { ...state.profile, [key]: v };
    await db.setProfile({ [key]: v });
    renderToday();                       // зріст живить формулу Navy, тобто % жиру
    renderTrend();
    toast('збережено');
  });
}

function bindMeasure(id, key, lo, hi) {
  const inp = $(id);
  inp.addEventListener('change', async () => {
    const raw = inp.value.replace(',', '.').trim();
    const v = parseFloat(raw);
    if (!Number.isFinite(v) || v < lo || v > hi) { renderLog(); return; }   // тихо відкочуємо
    await upsertWeekly({ [key]: v });
    renderAll();
    toast(measureFeedback(key, v));
  });
}

/* ── відгук одразу після обміру ──
   Віддача в ту саму секунду, а не десь на графіку: сантиметри відчутніші
   за відсотки й менше шумлять. Число з'являється тільки після вводу —
   показане заздалегідь, воно підказувало б руці, що міряти.
   Лише талія й стегна: шия, що зменшилась, у формулі Navy підіймає
   відсоток, тож «−0.5 см» там читалось би як успіх, яким воно не є.
   Стало більше — просто «збережено», без мінуса й без плюса. */
function measureFeedback(key, v) {
  const name = { waist: 'талія', hips: 'стегна' }[key];
  const prev = name ? previousMeasure(state.weekly, key, todayISO()) : null;
  const down = measureDrop(key, prev, v, phase());   // етап: на наборі стегна мовчать
  return down != null ? `${name} −${down.toFixed(1)} см від минулого разу` : 'збережено';
}

/* Новий етап. Якщо ціль схуднення вже досягнута, перехід — і є
   відповідь на «що далі», тож ціль стирається разом із відміткою:
   повернувшись колись на схуднення, старої відмітки не побачиш. */
async function savePhases(phases) {
  const patch = reachedGoal() ? { phases, goal: null } : { phases };
  state.profile = { ...state.profile, ...patch };
  await db.setProfile(patch);
}

async function clearGoal() {
  state.profile = { ...state.profile, goal: null };
  await db.setProfile({ goal: null });
}

/** Дата обміру, на якому ціль етапу досягнута, або null (B-009). */
function reachedGoal() {
  return goalReached(buildFatSeries(state.weekly, state.profile), state.profile.goal, phase(),
    cutSince(state.profile.phases, todayISO()));
}

/** Поточний етап: 'cut' | 'hold' | 'gain' (D-009). */
function phase() {
  return phaseAt(state.profile.phases, todayISO());
}

const PHASE_NAMES = { cut: 'схуднення', hold: 'підтримка', gain: 'набір' };

/** Обмір повний — усе, що потрібно формулі. */
function isComplete(r) {
  if (!r || !r.neck || !r.waist) return false;
  return state.profile.sex !== 'f' || !!r.hips;
}

function measuredToday() {
  return isComplete(state.weekly.find(w => w.date === todayISO()));
}

function renderLog() {
  /* календар-кінцугі: пропуск — не провал, а золота тріщина */
  const start = state.entries.length ? state.entries[0].date : null;
  const grid = $('grid');
  grid.textContent = '';
  for (const d of recentMap(state.entries)) {
    const i = document.createElement('i');
    // Дні до першого запису — не пропуски: тоді ще нічого не почалось.
    // Без цього чисте встановлення зустрічає людину тридцятьма золотими
    // рисками, тобто докором за невідстежені дні, яких не існувало.
    const before = !start || d.date < start;
    if (d.on) i.className = 'is-on';
    else if (!before) i.className = 'is-gap';
    i.title = fmtShort(d.date);
    grid.appendChild(i);
  }

  /* Сама кількість записаних днів, без «10%» і без «з 30»: знаменник
     перетворював рядок на табель успішності, а відсоток — на оцінку.
     Ціль 80% лишається живою в енсо на «сьогодні», де чисел немає.
     Нуль ховаємо цілком — «0 днів» на чистому старті це докір. */
  const c = consistency(state.entries);
  $('consist-row').hidden = !c.filled;
  if (c.filled) {
    $('k-consist').textContent = `${c.filled} ${plural(c.filled, 'день', 'дні', 'днів')}`;
    $('k-consist').className = 'kv__v';
  }

  /* ── зважувань за весь час ──
     Число, яке пропуск не зменшує: провалити його неможливо, тому
     й уникати застосунку після зриву немає причини. Працює не в
     моменті, а на довгій дистанції — тому стоїть у «записи», куди
     заходять на тижневий ритуал, а не на «сьогодні» поруч із трендом.
     Нуль ховаємо: «0 зважувань» на чистому старті — це докір. */
  const total = totalWeighins(state.entries);
  $('weighins-row').hidden = !total.count;
  if (total.count) {
    $('k-weighins').innerHTML =
      `${total.count}<i class="kv__since">з ${fmtShort(total.since)}</i>`;
  }

  /* Підсумок профілю прямо в згортці: розгортати, щоб перевірити
     зріст, не треба. Порожнього не пишемо — там і так відкрито. */
  const { height, sex } = state.profile;
  const ph = phase();
  $('profile-note').textContent = [
    height && sex ? `${height} см · ${sex === 'f' ? 'жін.' : 'чол.'}` : '',
    ph !== 'cut' ? PHASE_NAMES[ph] : '',          // схуднення — звичний стан, не підписуємо
  ].filter(Boolean).join(' · ');

  /* записи, найновіші зверху */
  const list = $('log');
  list.textContent = '';
  const recent = state.entries.slice().reverse();
  $('log-empty').hidden = recent.length > 0;
  $('archive-note').textContent = recent.length
    ? `${recent.length} ${plural(recent.length, 'запис', 'записи', 'записів')}`
    : '';
  $('fold-archive').hidden = !recent.length;
  $('rule-archive').hidden = !recent.length;

  for (const e of recent.slice(0, 60)) {
    const li = document.createElement('li');
    li.className = 'log__item';
    // одна літера на кожен перемикач: рядок журналу вузький, а слова
    // цілком тут відсунули б саму вагу
    const marks = (e.protein ? 'Б' : '') + (e.trained ? 'Т' : '');
    li.innerHTML =
      `<span class="log__date">${fmtShort(e.date)}</span>` +
      `<span class="log__w">${e.weight ? fmtKg(e.weight) + ' кг' : '—'}</span>` +
      `<span class="log__marks">${marks}</span>` +
      `<button class="log__del" data-del="${e.date}">видалити</button>`;
    list.appendChild(li);
  }

  $('p-height').value = state.profile.height ?? '';
  if (document.activeElement !== $('p-why')) $('p-why').value = state.profile.why ?? '';
  if (document.activeElement !== $('p-plan')) $('p-plan').value = state.profile.plan ?? '';
  $('p-why-label').textContent = state.profile.sex === 'f' ? 'навіщо я почала' : 'навіщо я почав';

  for (const b of $('p-phase').children) {
    b.setAttribute('aria-checked', String(b.dataset.phase === ph));
  }
  /* дата, а не «залишилось N днів»: це не відлік, а відповідь на «а що далі» */
  const until = holdUntil(state.profile.phases, todayISO());
  $('p-phase-note').hidden = !until;
  if (until) $('p-phase-note').textContent = `схуднення повернеться само ${fmtShort(until)}`;

  /* ціль етапу: лише на схудненні; поле завжди порожнє, «збережено» —
     у підказці поля, а не число */
  const cut = ph === 'cut';
  const goal = state.profile.goal;
  $('f-goal').hidden = !cut;
  if (document.activeElement !== $('p-goal')) $('p-goal').value = '';
  $('p-goal').placeholder = goal ? 'збережено' : '—';
  $('p-goal-hint').hidden = !cut || !!goal;
  $('p-goal-clear').hidden = !cut || !goal;
  if (!cut) $('p-goal-bad').hidden = true;
  $('goal-done').hidden = !reachedGoal();
  for (const b of $('p-sex').children) {
    b.setAttribute('aria-checked', String(b.dataset.sex === state.profile.sex));
  }
  $('f-hips').hidden = state.profile.sex !== 'f';   // жіноча формула потребує стегон

  /* Поля показують лише сьогоднішній обмір. Підставляти минулотижневі
     значення не можна: тоді забута шия тихо записалась би як щойно
     зміряна. Коли обмір був — видно нижче. */
  const today = state.weekly.find(r => r.date === todayISO()) || {};
  $('m-neck').value  = today.neck  ?? '';
  $('m-waist').value = today.waist ?? '';
  $('m-hips').value  = today.hips  ?? '';

  const m = latestMeasured();
  $('k-measured').textContent = m ? fmtShort(m.date) : '—';
  $('k-measured').className = 'kv__v' + (m ? '' : ' is-dim');

  /* печатка й «звичний день» — два боки того самого ритму */
  const done = measuredToday();
  $('seal').toggleAttribute('hidden', !done);   // у SVG немає властивості .hidden, лише атрибут
  const usual = usualWeekday(state.weekly);
  $('measure-day').hidden = done || usual == null || usual !== new Date().getDay();

  /* Поки зросту або статі немає — просимо їх, а не рахуємо з null.
     Запит живе тут, а не на «сьогодні»: головний екран не місце для вимог. */
  const need = $('measure-need');
  const lacks = [
    state.profile.height ? null : 'зріст',
    state.profile.sex ? null : 'стать',
  ].filter(Boolean);
  need.hidden = lacks.length === 0;
  need.textContent = lacks.length
    ? `Щоб порахувати відсоток жиру, заповни ${lacks.join(' і ')} у профілі нижче.`
    : '';

  renderPhotos();     // разом з ним і «за місяць»: там мініатюри тих самих фото
  renderBackupAge();
}

/* Пройдене за місяць (B-007): погляд назад, не відлік. monthBack()
   повертає null, коли за місяць не покращилось нічого, — тоді блоку
   немає зовсім, без «на жаль» і без порожнього місця. Викликається
   з renderPhotos(): мініатюри беруть уже створені URL фото. */
function renderMonth() {
  const fat = buildFatSeries(state.weekly, state.profile);
  const m = monthBack({
    fat, weekly: state.weekly, photos: state.photos,
    series: buildSeries(state.entries), phase: phase(), phases: state.profile.phases,
  });
  state.monthPhotos = m?.photos ?? null;
  $('month').hidden = !m;
  if (!m) return;

  $('month-fat').hidden = !m.fat;
  if (m.fat) $('k-month-fat').textContent = `${m.fat.then.toFixed(1)} → ${fmtPct(m.fat.now)}`;
  $('month-weight').hidden = !m.weight;
  if (m.weight) {
    $('month-weight-label').textContent = m.weight.kind === 'hold' ? 'вага тримається' : 'тренд ваги';
    $('k-month-weight').textContent = `${fmtKg(m.weight.then)} → ${fmtKg(m.weight.now)} кг`;
  }
  $('month-waist').hidden = !m.waist;
  if (m.waist) $('k-month-waist').textContent = `${m.waist.then.toFixed(1)} → ${m.waist.now.toFixed(1)} см`;

  const a = m.photos && photoURLs.get(m.photos.then);
  const b = m.photos && photoURLs.get(m.photos.now);
  $('month-photos').hidden = !(a && b);
  if (a && b) {
    $('month-a-img').src = a;
    $('month-b-img').src = b;
  }
}

/* ═════════════════════════  фото прогресу  ═════════════════════════
 *
 * Дата тут — не ключ, а просто поле: на відміну від ваги чи обмірів,
 * фото не одне на день. Ключ — окремий id (автоінкремент у db.js),
 * інакше друге фото того самого дня мовчки перетирало б перше.
 *
 * Перед збереженням стискаємо до розумного розміру — інакше через
 * рік бекап важить десятки мегабайтів заради пікселів, яких телефон
 * і не показує. Blob лежить в IndexedDB напряму, без base64 —
 * той рядок з'являється тільки на експорті, у db.js.
 */

const PHOTO_MAX_DIM = 1280;
const PHOTO_QUALITY = 0.82;

/* URL-и для <img src>, по одному на id; ревокуються, коли фото
   зникає з вибірки — інакше кожен перерендер зʼїдає ще памʼяті. */
const photoURLs = new Map();

/* URL фото за id, створюється за потреби: «тренд» малюється раніше за
   галерею, тож мініатюри плато не можуть чекати renderPhotos(). */
function photoURL(id) {
  let url = photoURLs.get(id);
  const p = url ? null : findPhoto(id);
  if (p) { url = URL.createObjectURL(p.blob); photoURLs.set(id, url); }
  return url;
}
let viewedPhotoId = null;

function bindPhotos() {
  $('photo-add').addEventListener('click', () => $('photo-file').click());
  $('photo-file').addEventListener('change', onPhotoFile);
  $('photo-compare-toggle').addEventListener('click', togglePhotoCompare);
  $('plateau-hold').addEventListener('click', startHoldBreak);
  $('plateau-photos').addEventListener('click', () => {
    const { then, now } = state.plateauPhotos || {};
    if (then == null || now == null) return;
    state.comparePick = [then, now];
    showCompare();
    state.comparePick = [];
  });
  $('month-photos').addEventListener('click', () => {
    const { then, now } = state.monthPhotos || {};
    if (then == null || now == null) return;
    state.comparePick = [then, now];
    showCompare();
    state.comparePick = [];
  });

  $('photo-grid').addEventListener('click', e => {
    const tile = e.target.closest('.photo-tile');
    if (!tile) return;
    const id = Number(tile.dataset.id);
    if (state.compareMode) pickForCompare(id);
    else openPhoto(id);
  });

  $('photo-view-close').addEventListener('click', () => $('photo-view').close());
  $('photo-view-del').addEventListener('click', deleteViewedPhoto);
  $('photo-view').addEventListener('close', () => { viewedPhotoId = null; });

  $('photo-compare-close').addEventListener('click', () => $('photo-compare').close());
  $('photo-compare').addEventListener('close', () => {
    state.comparePick = [];
    markPickedTiles();
  });
  $('compare-slider').addEventListener('input', e => {
    $('compare-b-img').style.opacity = Number(e.target.value) / 100;
  });

  /* тап поза фото — теж закриття; для <dialog> це саме клік по самому
     елементу, а не по вмісту всередині */
  for (const dlg of [$('photo-view'), $('photo-compare')]) {
    dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
  }
}

async function onPhotoFile(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    /* дата зі знімка (EXIF), якщо є — інакше сьогодні, як і раніше */
    const taken = await photoTakenDate(file);
    const blob = await resizeImage(file, PHOTO_MAX_DIM, PHOTO_QUALITY);
    await db.photos.add({ date: taken || todayISO(), blob });
    state.photos = await db.photos.all();
    renderPhotos();
    if (taken) toast('фото збережено');
    else toast(await debugNoExifToast(file), 6000);
  } catch (err) {
    toast('не вдалося обробити фото');
    console.error(err);
  }
}

/* ТИМЧАСОВО: поки з'ясовуємо, чому EXIF-дата іноді не знаходиться на
   реальних фото з iPhone. Показує тип файлу й перші байти сигнатури —
   прибрати цей тост одразу, як тільки причина стане зрозумілою. */
async function debugNoExifToast(file) {
  try {
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const hex = [...head].map(b => b.toString(16).padStart(2, '0')).join(' ');
    return `фото збережено — EXIF не знайдено (${file.type || '?'}, ${hex})`;
  } catch {
    return 'фото збережено — EXIF не знайдено';
  }
}

/** Зменшує зображення до maxDim по довшій стороні й пакує в JPEG. */
function resizeImage(file, maxDim, quality) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * scale);
      const h = Math.round(img.naturalHeight * scale);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/jpeg', quality);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('фото не читається')); };
    img.src = url;
  });
}

function renderPhotos() {
  const grid = $('photo-grid');
  grid.textContent = '';
  $('photo-empty').hidden = state.photos.length > 0;

  const recent = state.photos.slice().reverse();   // найновіше зверху
  const seen = new Set();

  for (const p of recent) {
    seen.add(p.id);
    let url = photoURLs.get(p.id);
    if (!url) {
      url = URL.createObjectURL(p.blob);
      photoURLs.set(p.id, url);
    }

    const tile = document.createElement('button');
    tile.className = 'photo-tile';
    tile.dataset.id = p.id;
    tile.setAttribute('aria-label', fmtShort(p.date));
    if (state.comparePick.includes(p.id)) tile.classList.add('is-picked');

    const img = document.createElement('img');
    img.src = url;
    img.alt = '';
    img.loading = 'lazy';
    tile.appendChild(img);
    grid.appendChild(tile);
  }

  /* фото, яких більше немає у вибірці (видалені), звільняють URL */
  for (const [id, url] of photoURLs) {
    if (!seen.has(id)) { URL.revokeObjectURL(url); photoURLs.delete(id); }
  }

  renderMonth();     // пара фото там бере ці самі URL; видалене фото не лишає битого знімка
  renderPlateau();   // те саме для пари фото в блоці плато
}

function findPhoto(id) {
  return state.photos.find(p => p.id === id) || null;
}

function openPhoto(id) {
  viewedPhotoId = id;
  const p = findPhoto(id);
  $('photo-view-img').src = photoURLs.get(id);
  $('photo-view-date').textContent = p ? fmtShort(p.date) : '';
  $('photo-view').showModal();
}

async function deleteViewedPhoto() {
  if (viewedPhotoId == null) return;
  await db.photos.del(viewedPhotoId);
  state.photos = await db.photos.all();
  $('photo-view').close();
  renderPhotos();
  toast('фото видалено');
}

function togglePhotoCompare() {
  state.compareMode = !state.compareMode;
  state.comparePick = [];
  $('photo-compare-toggle').setAttribute('aria-pressed', String(state.compareMode));
  $('photo-grid').classList.toggle('is-compare', state.compareMode);
  markPickedTiles();
}

function pickForCompare(id) {
  const i = state.comparePick.indexOf(id);
  if (i >= 0) state.comparePick.splice(i, 1);
  else {
    state.comparePick.push(id);
    if (state.comparePick.length > 2) state.comparePick.shift();
  }
  markPickedTiles();
  if (state.comparePick.length === 2) showCompare();
}

function markPickedTiles() {
  for (const tile of $('photo-grid').children) {
    tile.classList.toggle('is-picked', state.comparePick.includes(Number(tile.dataset.id)));
  }
}

function showCompare() {
  const picked = state.comparePick.map(findPhoto);
  if (picked.length < 2 || picked.includes(null)) return;   // фото вже видалене
  const [a, b] = picked.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  $('compare-a-img').src = photoURLs.get(a.id);
  $('compare-b-img').src = photoURLs.get(b.id);
  $('compare-a-date').textContent = fmtShort(a.date);
  $('compare-b-date').textContent = fmtShort(b.date);

  $('compare-slider').value = 0;
  $('compare-b-img').style.opacity = 0;

  const days = daysBetween(a.date, b.date);
  $('compare-gap').textContent = days > 0 ? `${days} ${plural(days, 'день', 'дні', 'днів')} між фото` : '';

  $('photo-compare').showModal();
}

/* ═════════════════════════  бекап  ═════════════════════════ */

async function renderBackupAge() {
  const iso = await db.meta.get('lastBackup', null);
  const el = $('backup-age');
  if (!iso) {
    el.textContent = 'ніколи не зберігалась';
    el.className = 'is-kin';
    return;
  }
  const days = daysBetween(iso, todayISO());
  el.textContent = days === 0 ? 'сьогодні'
    : `${days} ${plural(days, 'день', 'дні', 'днів')} тому`;
  el.className = days >= 14 ? 'is-kin' : '';
}

async function doExport() {
  const data = await db.exportAll();
  const name = `hakari-${todayISO()}.json`;
  const json = JSON.stringify(data, null, 2);

  /* Дані живуть тільки на телефоні, тому позначка «збережено» мусить бути
     правдою. Через аркуш «Поділитись» видно, чи файл кудись пішов: позначку
     ставимо лише після успішного share(). Закрив аркуш (AbortError) — ні
     позначки, ні тосту: це не помилка, просто не зараз. */
  const file = new File([json], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      await markBackup();
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      /* інша відмова (напр. NotAllowedError, якщо жест «вистиг», поки
         збирались дані) — падаємо на звичайне завантаження нижче */
    }
  }

  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  await markBackup();
}

async function markBackup() {
  await db.meta.set('lastBackup', todayISO());
  renderBackupAge();
  toast('копію збережено');
}

async function doImport(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const res = await db.importAll(JSON.parse(await file.text()));
    state.profile = await db.getProfile();
    state.entries = await db.daily.all();
    state.weekly = await db.weekly.all();
    state.photos = await db.photos.all();
    renderAll();
    toast(`відновлено ${res.daily}${res.photos ? ` + ${res.photos} фото` : ''}`);
  } catch (err) {
    toast('файл не підійшов');
    console.error(err);
  }
}

/* ═════════════════════════  дрібниці  ═════════════════════════ */

let toastTimer;
function toast(msg, ms = 1900) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('is-on'), ms);
}

/* План «якщо-то» (B-019) у блоці `id`: textContent — це текст людини.
   Порожнє поле — блоку немає, і ніде нічого не нагадує. */
function showPlan(id) {
  const plan = state.profile.plan || '';
  $(`${id}-text`).textContent = plan;
  $(id).hidden = !plan;
}

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

/* iOS у режимі "з домашнього екрана" ненадійно сам перевіряє, чи зʼявився
   новий sw.js — навіть повне перезавантаження застосунку не завжди це
   запускає. Тому явно просимо перевірку при кожному відкритті й
   поверненні з фону, а щойно нова версія візьме контроль — перезавантажуємо
   сторінку самі, без ручного видалення іконки. */
function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol === 'file:') return;     // з file:// SW не реєструється

  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('sw.js');
      reg.update();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update();
      });
    } catch (err) {
      console.warn('SW:', err);
    }
  });

  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded) return;
    reloaded = true;
    location.reload();
  });
}
