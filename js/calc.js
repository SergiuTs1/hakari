/* hakari — математика
 *
 * Тут живе вся аналітика: тренд ваги, темп, консистентність, US Navy.
 * Жодних звертань до DOM чи бази — тільки чисті функції.
 */

/* ── дати (завжди локальні, ніколи UTC) ───────────────────── */

export function toISO(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function fromISO(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export const todayISO = () => toISO(new Date());

export function addDays(iso, n) {
  const d = fromISO(iso);
  d.setDate(d.getDate() + n);
  return toISO(d);
}

export function daysBetween(a, b) {
  return Math.round((fromISO(b) - fromISO(a)) / 86400000);
}

const MONTHS = ['січ', 'лют', 'бер', 'кві', 'тра', 'чер', 'лип', 'сер', 'вер', 'жов', 'лис', 'гру'];

export function fmtShort(iso) {
  const d = fromISO(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/* ── згладжений тренд ─────────────────────────────────────────
 *
 * EMA за методом Hacker's Diet. Ключова властивість — толерантність до
 * пропусків: у день без зважування тренд просто не рухається. Саме це
 * дозволяє пропустити тиждень і повернутись, нічого не зламавши.
 *
 *   trend[i] = trend[i-1] + α · (weight[i] − trend[i-1])
 */

export const ALPHA = 0.1;

/**
 * Будує щільний ряд по днях від першого запису до сьогодні.
 * @returns {Array<{date, weight: number|null, trend: number}>}
 */
export function buildSeries(entries, alpha = ALPHA) {
  const withWeight = entries.filter(e => typeof e.weight === 'number' && e.weight > 0);
  if (!withWeight.length) return [];

  const byDate = new Map(withWeight.map(e => [e.date, e.weight]));
  const first = withWeight[0].date;
  const last = maxISO(withWeight[withWeight.length - 1].date, todayISO());

  const out = [];
  let trend = withWeight[0].weight;

  for (let iso = first; daysBetween(iso, last) >= 0; iso = addDays(iso, 1)) {
    const w = byDate.has(iso) ? byDate.get(iso) : null;
    if (w !== null) trend += alpha * (w - trend);
    out.push({ date: iso, weight: w, trend });
  }
  return out;
}

const maxISO = (a, b) => (a > b ? a : b);

function byDate(a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; }

/* ── темп зміни ───────────────────────────────────────────────
 * Лінійна регресія по згладженому тренду за останні N днів.
 * Береться саме тренд, а не сирі ваги — інакше один солоний вечір
 * перетворює тижневий висновок на сміття.
 *
 * Точки — лише дні зі зважуванням, а вікно закінчується останнім
 * зважуванням, а не сьогоднішнім днем. У пропущені дні тренд стоїть
 * рівно, і якщо рахувати й їх, після десяти днів без ваг темп −0.5
 * показувався як −0.25: пропуск удавав, що схуднення сповільнилось.
 */

export function rateKgPerWeek(series, days = 21) {
  const tail = lastWindow(series.filter(p => p.weight != null), days);
  if (tail.length < 4) return null;
  const s = slopePerDay(tail);
  return s == null ? null : s * 7;   // кг за день → кг за тиждень
}

/* ── смуга «рівно» ────────────────────────────────────────────
 * На справжньому плато з щоденним шумом ваги ±0.5 кг темп за 21 день
 * ходить у межах приблизно ±0.1 кг/тиж (прогін на вигаданих даних,
 * аудит 2026-12-02). Зі смугою ±0.05 приблизно один день з п'яти
 * показував «+0.07 кг за тиждень» — ніби набір — саме тоді, коли вага
 * стоїть і найбільше хочеться кинути (D-008). Усередині смуги напрямок
 * — це шум, тому знак не показуємо.
 */

export const FLAT_RATE_KG = 0.1;

export function isFlatRate(rate) {
  return rate != null && Math.abs(rate) < FLAT_RATE_KG;
}

/** Темп для показу: у смузі «рівно» — без знака. */
export function fmtRate(rate, digits = 2) {
  if (rate == null || Number.isNaN(rate)) return '—';
  return isFlatRate(rate) ? Math.abs(rate).toFixed(digits) : fmtSigned(rate, digits);
}

/** Точки за останні `days` днів, рахуючи від найновішої точки. */
function lastWindow(points, days) {
  if (!points.length) return [];
  const start = addDays(points[points.length - 1].date, -(days - 1));
  return points.filter(p => p.date >= start);
}

/** Нахил тренду за день; x — справжня відстань у днях, а не номер точки. */
function slopePerDay(points) {
  const n = points.length;
  const x0 = points[0].date;
  let sx = 0, sy = 0, sxy = 0, sxx = 0;
  for (const p of points) {
    const x = daysBetween(x0, p.date);
    sx += x; sy += p.trend; sxy += x * p.trend; sxx += x * x;
  }
  const denom = n * sxx - sx * sx;
  return denom === 0 ? null : (n * sxy - sx * sy) / denom;
}

/* ── нагляд за швидкістю ──────────────────────────────────────
 * Втрата понад ~1% маси тіла на тиждень — зона, де починають
 * відчутно горіти м'язи. Це підказка, а не діагноз.
 */

export const FAST_LOSS_PCT = 1.0;

export function lossPctPerWeek(rate, weight) {
  if (rate == null || !weight) return null;
  return (-rate / weight) * 100;
}

/* Попередження про м'язи — тільки на схудненні: на підтримці й наборі
   «втрачаєш надто швидко» не про те, що відбувається (D-009). */
export function isTooFast(rate, weight, phase = DEFAULT_PHASE) {
  if (phase !== 'cut') return false;
  const pct = lossPctPerWeek(rate, weight);
  return pct != null && pct > FAST_LOSS_PCT;
}

/* На наборі — дзеркальна підказка. Огляд Iraki et al., 2019 («Nutrition
   Recommendations for Bodybuilders in the Off-Season», Sports 7(7):154)
   радить набирати ~0.25–0.5% маси на тиждень: швидше — більша частка
   набору йде в жир, а не в м'яз. Беремо верхню межу як орієнтир. Набір
   повільніший за нижню межу — не попередження: недобору тут не буває. */
export const FAST_GAIN_PCT = 0.5;

export function isTooFastGain(rate, weight, phase = DEFAULT_PHASE) {
  if (phase !== 'gain' || rate == null || !weight) return false;
  return (rate / weight) * 100 > FAST_GAIN_PCT;
}

/** Підказка про темп для поточного етапу: null | {kind: 'loss'|'gain', pct}. */
export function rateWarning(rate, weight, phase = DEFAULT_PHASE) {
  if (isTooFast(rate, weight, phase)) return { kind: 'loss', pct: lossPctPerWeek(rate, weight) };
  if (isTooFastGain(rate, weight, phase)) return { kind: 'gain', pct: (rate / weight) * 100 };
  return null;
}

/* ── етапи: схуднення / підтримка / набір (D-009) ─────────────
 *
 * Що вважати «добрим рухом», залежить від етапу: на підтримці рівний
 * тренд — успіх, на наборі ріст ваги — не регрес. Тому підказки про
 * темп, «за місяць» і відгук після обміру читають етап, а не
 * припускають дефіцит.
 *
 * Зберігається лише історія переходів [{date, phase}] — поточний етап
 * з неї виводиться, тож двох джерел правди немає. Порожня історія =
 * схуднення від самого початку: для наявних даних нічого не змінюється.
 * Дати переходів знадобляться графіку, щоб показати межі етапів.
 */

export const PHASES = ['cut', 'hold', 'gain'];
export const DEFAULT_PHASE = 'cut';

const okPhase = p => PHASES.includes(p);

/** Етап на дату `date` за історією переходів. Підтримка з датою
    повернення (`until`, B-015) після цієї дати вже схуднення — навіть
    якщо запис про повернення ще не зроблено. */
export function phaseAt(log, date = todayISO()) {
  let last = null;
  if (!Array.isArray(log)) return DEFAULT_PHASE;
  for (const r of log.filter(r => r && okPhase(r.phase) && r.date).sort(byDate)) {
    if (r.date <= date) last = r;
  }
  if (!last) return DEFAULT_PHASE;
  if (last.phase === 'hold' && last.until && last.until <= date) return 'cut';
  return last.phase;
}

/** Нова історія після перемикання на `phase` у день `date`.
    Кілька перемикань за день — лишається останнє. */
export function withPhase(log, phase, date = todayISO()) {
  const prev = (Array.isArray(log) ? log : []).filter(r => r && okPhase(r.phase) && r.date && r.date < date);
  if (!okPhase(phase)) return prev;
  if (phaseAt(prev, date) === phase) return prev;
  return [...prev.sort(byDate), { date, phase }];
}

/* ── два тижні підтримки з плато (B-015, D-009) ───────────────
 *
 * MATADOR (Byrne et al., 2018): чергування двох тижнів дефіциту й двох
 * тижнів підтримки дало більше втрати жиру й краще її втримання. Тому
 * в блоці плато — один тап: етап стає підтримкою з датою повернення
 * (`until`), а через 14 днів застосунок сам повертає схуднення. Якщо
 * застосунок у той день не відкривали, повернення записується при
 * першому відкритті, але датою `until`: історія етапів має бути
 * правдивою, а не «коли я згадав». Ручне перемикання етапу додає новий
 * запис — тоді `until` старого вже не останній і нічого не робить.
 */

export const HOLD_BREAK_DAYS = 14;

/** Історія після тапу «два тижні підтримки» в день `date`. */
export function withHoldBreak(log, date = todayISO()) {
  const prev = (Array.isArray(log) ? log : []).filter(r => r && okPhase(r.phase) && r.date && r.date < date);
  return [...prev.sort(byDate), { date, phase: 'hold', until: addDays(date, HOLD_BREAK_DAYS) }];
}

/** Останній запис історії, якщо це запланована підтримка; інакше null. */
function holdBreak(log) {
  if (!Array.isArray(log)) return null;
  const valid = log.filter(r => r && okPhase(r.phase) && r.date).sort(byDate);
  const last = valid[valid.length - 1];
  return last && last.phase === 'hold' && last.until ? last : null;
}

/** Дата автоповернення, поки підтримка триває (на `today`), інакше null. */
export function holdUntil(log, today = todayISO()) {
  const b = holdBreak(log);
  return b && b.date <= today && today < b.until ? b.until : null;
}

/** Якщо два тижні минули, а повернення ще не записане, — нова історія із
    записом {date: until, phase: 'cut'}; інакше null (нічого не робити). */
export function dueReturn(log, today = todayISO()) {
  const b = holdBreak(log);
  if (!b || b.until > today) return null;
  const valid = log.filter(r => r && okPhase(r.phase) && r.date).sort(byDate);
  return [...valid, { date: b.until, phase: 'cut' }];
}

/* Поточний етап на `today` і день, з якого він триває безперервно:
   останній перехід на нього — запис іншого етапу або `until`
   запланованої підтримки (навіть ще не записаний). from = null — етап
   той самий від самого початку історії. */
function phaseRun(log, today) {
  if (!Array.isArray(log)) return { phase: DEFAULT_PHASE, from: null };
  const valid = log.filter(r => r && okPhase(r.phase) && r.date && r.date <= today).sort(byDate);
  const events = [];
  valid.forEach((r, i) => {
    events.push({ date: r.date, phase: r.phase });
    const next = valid[i + 1];
    if (r.phase === 'hold' && r.until && r.until <= today && (!next || r.until < next.date)) {
      events.push({ date: r.until, phase: 'cut' });
    }
  });
  let cur = DEFAULT_PHASE, from = null;
  for (const e of events) {
    if (e.phase !== cur) from = e.date;
    cur = e.phase;
  }
  return { phase: cur, from };
}

/** День, з якого на `today` безперервно триває поточний етап, або null —
    етап не змінювався від початку історії. Вікна в минуле, чий сенс
    залежить від етапу («вага тримається» на підтримці, «набрано» на
    наборі — B-016), обрізаються цим днем: тижні іншого етапу в
    порівняння не входять. */
export function phaseSince(log, today = todayISO()) {
  return phaseRun(log, today).from;
}

/** День, з якого на `today` безперервно триває схуднення: останній
    перехід на нього — запис `cut` після іншого етапу або `until`
    запланованої підтримки (навіть ще не записаний). null — схуднення від
    самого початку історії або зараз не схуднення. Вікна в минуле (плато)
    обрізаються цим днем: рівна вага на підтримці — успіх (D-009), а не
    «стоїть на схудненні». */
export function cutSince(log, today = todayISO()) {
  const r = phaseRun(log, today);
  return r.phase === 'cut' ? r.from : null;
}

/* ── склад тіла: US Navy ──────────────────────────────────────
 *
 * Абсолютна похибка методу — близько ±3–4% жиру: щоб знати точну
 * цифру, потрібен DEXA. Але похибка стабільна й зсуває результат
 * завжди в один бік, тому це власна лінійка: порівнювати себе з
 * собою минулого місяця вона дозволяє, з чужими числами — ні.
 *
 * Найчутливіше місце — не талія сама по собі, а різниця
 * (талія − шия): один сантиметр помилки в будь-якій з двох дає
 * ~0.7% жиру. Тому шию треба мірити так само дисципліновано,
 * як талію, і завжди в тій самій позі.
 *
 *   ч:  495 / (1.0324  − 0.19077·log₁₀(талія − шия)          + 0.15456·log₁₀(зріст)) − 450
 *   ж:  495 / (1.29579 − 0.35004·log₁₀(талія + стегна − шия) + 0.22100·log₁₀(зріст)) − 450
 */

const NAVY = {
  m: { c0: 1.0324,  c1: 0.19077, c2: 0.15456 },
  f: { c0: 1.29579, c1: 0.35004, c2: 0.22100 },
};

/**
 * Відсоток жиру за US Navy. Усі обміри в сантиметрах.
 * Повертає null, якщо даних ще не вистачає — рахувати з null
 * не можна, краще нічого не показати.
 */
export function bodyFatPct({ sex, height, neck, waist, hips }) {
  const k = NAVY[sex];
  if (!k || !height || !neck || !waist) return null;
  if (sex === 'f' && !hips) return null;

  const girth = sex === 'f' ? waist + hips - neck : waist - neck;
  if (girth <= 0) return null;                    // шия більша за талію — описка у вводі

  const denom = k.c0 - k.c1 * Math.log10(girth) + k.c2 * Math.log10(height);
  if (denom <= 0) return null;

  const pct = 495 / denom - 450;
  return pct > 2 && pct < 70 ? pct : null;        // за межами — теж описка
}

/* ── тренд жиру ───────────────────────────────────────────────
 *
 * Той самий принцип, що й з вагою: головна цифра — згладжена, а не
 * останній сирий обмір. Сантиметр похибки на талії чи шиї — це ~0.7%
 * жиру, тож одиночний обмір стрибає не менше за ранкову вагу.
 *
 * Обміри раз на тиждень, тому точок у сім разів менше, ніж зважувань,
 * і α більша: з 0.1 тренд жиру доганяв би реальність півроку. 0.35 —
 * приблизно місяць обмірів на те, щоб зміна стала видно.
 *
 * При рекомпозиції вага може місяцями стояти, поки жир іде. Саме цей
 * тренд тоді й показує, що рух є.
 */

export const FAT_ALPHA = 0.35;

/**
 * Лише обміри, з яких формула дала число; неповні пропускаються.
 * @returns {Array<{date, pct: number, trend: number}>}
 */
export function buildFatSeries(weekly, { sex, height }, alpha = FAT_ALPHA) {
  const out = [];
  let trend = null;
  for (const r of weekly) {
    const pct = bodyFatPct({ sex, height, neck: r.neck, waist: r.waist, hips: r.hips });
    if (pct == null) continue;
    trend = trend == null ? pct : trend + alpha * (pct - trend);
    out.push({ date: r.date, pct, trend });
  }
  return out;
}

/* ── тренд талії (B-031) ──────────────────────────────────────
 *
 * Сама стрічка, без формули: шия, зріст і стать не потрібні, тож обмір
 * лише з талією теж рахується. α та сама, що в жиру: ритм обмірів один,
 * і дві лінії мають відгукуватись однаково швидко.
 * @returns {Array<{date, waist: number, trend: number}>}
 */
export function buildWaistSeries(weekly, alpha = FAT_ALPHA) {
  const out = [];
  let trend = null;
  for (const { date, waist } of weekly) {
    if (waist == null) continue;
    trend = trend == null ? waist : trend + alpha * (waist - trend);
    out.push({ date, waist, trend });
  }
  return out;
}

/* Темп жиру — за місяць, а не за тиждень: на тижневих точках тижневий
   темп був би шумом одного обміру. Вікно — вісім тижнів, мінімум три
   обміри, щоб лінія мала через що проходити. Читає лише `trend`, тож
   темп талії (см за місяць) рахується нею ж. */
export function fatRatePerMonth(fat, days = 56) {
  const tail = lastWindow(fat, days);
  if (tail.length < 3) return null;
  const s = slopePerDay(tail);
  return s == null ? null : s * 30;
}

/* ── рекомпозиція ─────────────────────────────────────────────
 *
 * Вага за чотири тижні майже стоїть, а жир за той самий час пішов
 * униз — отже, те, що зникло з жиру, прийшло в м'яз. Саме той
 * момент, коли без цієї підказки найбільше хочеться все кинути:
 * ваги кажуть «нічого не відбувається».
 *
 * Показується лише тоді, коли це правда. В інші тижні рядка просто
 * немає — його неможливо «не досягти». Пороги грубі навмисно: краще
 * змовчати, ніж пообіцяти рекомпозицію на шумі одного обміру.
 *
 * Етап тут не читається і вікно переходом етапу не обрізається (B-016):
 * «вага стоїть, а жир іде» — це факт про дані, правдивий у будь-якому
 * етапі, і доброю новиною він лишається, навіть якщо чотири тижні
 * захопили і схуднення, і набір.
 */

export const RECOMP_DAYS = 28;
const RECOMP_FLAT_KG = 0.5;     // вага в межах ±0.5 кг за чотири тижні — «стоїть»
const RECOMP_FAT_DROP = 0.3;    // тренд жиру впав щонайменше на 0.3%

export function isRecomposition(series, fat, today = todayISO()) {
  if (series.length < RECOMP_DAYS || fat.length < 3) return false;
  const last = fat[fat.length - 1];
  if (daysBetween(last.date, today) >= MEASURE_STALE_DAYS) return false;   // стара новина — не новина

  const w = series[series.length - 1].trend - series[series.length - RECOMP_DAYS].trend;
  const from = addDays(last.date, -RECOMP_DAYS);
  let base = null;
  for (const p of fat) if (p.date <= from) base = p;
  if (!base) return false;

  return Math.abs(w) < RECOMP_FLAT_KG && last.trend - base.trend <= -RECOMP_FAT_DROP;
}

/* ── пройдене за місяць (D-007, D-008) ────────────────────────
 *
 * Погляд назад, а не вперед: що вже змінилось за місяць. Саме тоді,
 * коли ваги стоять, порівняння з місяцем тому показує рух, якого
 * щоденні числа не видно.
 *
 * Показуємо тільки рух у правильний бік, і тільки більший за шум:
 * талія — від 0.5 см (похибка стрічки), тренд жиру — від 0.3% (як у
 * рекомпозиції). Якщо не покращилось нічого — null, і картки немає
 * зовсім: її неможливо «не досягти». Фото — лише поруч із рядком.
 *
 * «Місяць тому» — найновіша точка, старша за останню щонайменше на 28
 * днів, але не більше ніж на 42: з пропусками в ряді беремо найближчу
 * до місяця, а точка з двомісячної давнини місяцем не називається.
 * Остання точка має бути свіжою — стара новина не новина.
 *
 * «Правильний бік» читає етап (B-008, D-009):
 *   схуднення — тренд жиру й талія вниз;
 *   підтримка — те саме, плюс «вага тримається»: тренд ваги за місяць
 *               у межах ±0.5 кг (як «стоїть» у рекомпозиції) — це успіх;
 *   набір     — тренд ваги вгору від 0.5 кг; жир і талія, що пішли
 *               вниз, теж показуються. Ріст жиру чи талії на наборі не
 *               показується ніде — і не ховається з докором.
 * Рядок ваги порівнює тільки тижні поточного етапу (`phases`, B-016).
 */

export const MONTH_DAYS = 28;
export const MONTH_MAX_DAYS = 42;
export const MONTH_WAIST_DROP = 0.5;   // см — межа похибки стрічки
export const MONTH_FAT_DROP = 0.3;     // % тренду жиру
export const MONTH_WEIGHT_KG = 0.5;    // кг тренду ваги: «тримається» на підтримці / «набрано» на наборі


/** Точка «місяць тому» відносно дати `nowDate`, або null. */
export function monthAgoPoint(points, nowDate) {
  const from = addDays(nowDate, -MONTH_DAYS);
  const lo = addDays(nowDate, -MONTH_MAX_DAYS);
  let best = null;
  for (const p of points) {
    if (p.date <= from && p.date >= lo && (!best || p.date > best.date)) best = p;
  }
  return best;
}

/** Остання свіжа точка і точка місяць тому — або null. */
function monthPair(points, today) {
  const pts = points.slice().sort(byDate);
  if (!pts.length) return null;
  const now = pts[pts.length - 1];
  if (daysBetween(now.date, today) >= MEASURE_STALE_DAYS) return null;
  const then = monthAgoPoint(pts, now.date);
  return then ? { then, now } : null;
}

function monthDrop(points, key, minDrop, today) {
  const pair = monthPair(points.filter(p => typeof p[key] === 'number'), today);
  if (!pair) return null;
  const then = pair.then[key], now = pair.now[key];
  return then - now >= minDrop - 1e-9 ? { then, now, from: pair.then.date } : null;
}

/**
 * @param fat     ряд з buildFatSeries
 * @param weekly  обміри
 * @param photos  фото ({id, date})
 * @returns null, якщо показувати нічого; інакше
 *   { fat: {then, now, from} | null, waist: … | null, photos: {then, now} (id) | null }
 */
export function monthBack({ fat = [], weekly = [], photos = [], series = [], phase = DEFAULT_PHASE, phases = null } = {}, today = todayISO()) {
  const fatRow = monthDrop(fat, 'trend', MONTH_FAT_DROP, today);
  const waistRow = monthDrop(weekly, 'waist', MONTH_WAIST_DROP, today);
  const weightRow = phase === 'cut' ? null : monthWeight(series, phase, phaseSince(phases, today), today);
  if (!fatRow && !waistRow && !weightRow) return null;
  const pp = monthPair(photos, today);
  return {
    fat: fatRow,
    waist: waistRow,
    weight: weightRow,
    photos: pp ? { then: pp.then.id, now: pp.now.id } : null,
  };
}

/* Тренд ваги місяць тому → зараз, лише по днях зі зважуванням.
   Підтримка: рух менший за поріг — «тримається». Набір: ріст від порогу.
   «Місяць тому» — не раніше за початок поточного етапу (`since`, B-016):
   рівні тижні схуднення — не «вага тримається», а ріст на схудненні —
   не «набрано». Тож рядок ваги з'являється через місяць етапу.
   Жиру й талії це не стосується: їхнє падіння — добра новина в будь-якому
   етапі, і показується однаково. */
function monthWeight(series, phase, since, today) {
  const pair = monthPair(series.filter(p => p.weight != null && (!since || p.date >= since)), today);
  if (!pair) return null;
  const then = pair.then.trend, now = pair.now.trend, d = now - then;
  const ok = phase === 'hold' ? Math.abs(d) < MONTH_WEIGHT_KG
    : phase === 'gain' ? d >= MONTH_WEIGHT_KG - 1e-9
    : false;
  return ok ? { then, now, from: pair.then.date, kind: phase } : null;
}

/* ── відгук після обміру ──────────────────────────────────────
 * На скільки сантиметрів зменшилось від минулого разу — або null, і
 * тоді просто «збережено». Шия не рахується ніколи: її зменшення
 * підіймає відсоток. Стегна — тільки на схудненні й підтримці: на
 * наборі вони ростуть і від м'яза, тож їхнє «−» не обов'язково добра
 * новина, а «+» — не погана. Ріст не показується в жодному етапі. */
export function measureDrop(key, prev, v, phase = DEFAULT_PHASE) {
  const keys = phase === 'gain' ? ['waist'] : ['waist', 'hips'];
  if (!keys.includes(key) || prev == null || v == null) return null;
  const down = prev - v;
  return down >= 0.1 - 1e-9 ? down : null;
}

/* «разом» на «тренд»: яскраво — коли пройдене від першого зважування
   видно в бік бодай одного прожитого напряму; інакше приглушено (не
   червоне). На наборі після схуднення мінус лишається пройденим. */
export function totalIsPassed(total, phase = DEFAULT_PHASE) {
  if (total == null) return false;
  return total < -0.2 || (phase === 'gain' && total > 0.2);
}

/* ── закрита ціль етапу (B-009, D-009) ───────────────────────
 *
 * Застосунок може знати цільовий відсоток жиру етапу схуднення, але не
 * показує його ніде: ні числа, ні кола, ні «залишилось». Відлік «до цілі»
 * мотивує лише поруч із нею, а на довгому шляху й у плато працює як борг
 * (Koo & Fishbach). Єдине, що робиться з ціллю, — тиха відмітка, коли
 * етап завершено.
 *
 * Умова: згладжений тренд жиру ≤ цілі на двох повних обмірах поспіль,
 * обидва — не раніше за день, коли ціль задано. Один обмір не рахується:
 * біля 15% жиру сантиметр на стрічці дає ~0.8% (аудит 2026-12-02), тож
 * один викид може штовхнути тренд за межу. А абсолютна похибка Navy
 * ±3–4% — ціль досягнута «за цією лінійкою», і саме тому «поспіль» не
 * послаблюється. Неповні обміри формула пропускає (`buildFatSeries`),
 * тож «поспіль» — це сусідні точки ряду жиру; тиждень між ними — не
 * пропуск.
 *
 * Тільки на схудненні: на підтримці й наборі ціль «жиру менше» сенсу не
 * має. Після досягнення умова лишається правдою в історії, навіть якщо
 * тренд потім підріс: «майже» чи «ще трохи» не буває ніколи. Один раз
 * означає, що відмітка стоїть, доки людина не вибере, що далі, — тоді
 * ціль стирається (app.js).
 */

export const GOAL_MIN_PCT = 3;
export const GOAL_MAX_PCT = 50;
export const GOAL_RUN = 2;   // обмірів поспіль

/** Введене число цілі або null, якщо воно поза розумними межами. */
export function goalPct(v) {
  const n = typeof v === 'string' ? parseFloat(v.replace(',', '.')) : v;
  return Number.isFinite(n) && n >= GOAL_MIN_PCT && n <= GOAL_MAX_PCT ? n : null;
}

/** Дата обміру, на якому ціль етапу вважається досягнутою, або null.
    `goal` — {pct, date}; `fat` — ряд з buildFatSeries; `since` — день
    останнього переходу на схуднення (`cutSince`). Обміри, зроблені до
    нього, у «два поспіль» не входять: ціль переживає ручне перемикання
    етапу, а обмір із підтримки чи набору — не обмір схуднення (B-020). */
export function goalReached(fat, goal, phase = DEFAULT_PHASE, since = null) {
  if (phase !== 'cut' || !goal || goalPct(goal.pct) == null || !goal.date) return null;
  const from = since && since > goal.date ? since : goal.date;
  let run = 0;
  for (const p of fat) {
    if (p.date < from) continue;
    run = p.trend <= goal.pct ? run + 1 : 0;
    if (run >= GOAL_RUN) return p.date;
  }
  return null;
}

/* ── плато як подія (B-010, D-008, D-009) ────────────────────
 *
 * Найризиковіший момент — коли вага й талія стоять: саме тоді хочеться
 * кинути. Плато тут — подія з поясненням, а не провал: застосунок помічає
 * його й спокійно показує, що кажуть тренд жиру й фото за той самий час.
 *
 * Умова: на схудненні (на підтримці рівний тренд — це успіх, на наборі —
 * інша історія) тренд ваги за ≥ 21 день не відходить від початкового
 * більше ніж на ±0.3 кг, а талія — на ±0.5 см (межа похибки стрічки), і
 * обидва ряди свіжі. Пороги грубі навмисно, як у рекомпозиції.
 *
 * Перші шість тижнів плато не буває: EMA ще розганяється й занижує темп
 * (аудит 2026-12-02: рівні −0.5 кг/тиж після 21 дня показуються як
 * −0.31, після 42 — як −0.48), тож «стоїть» там — артефакт формули.
 *
 * Початок плато — найдавніший день, від якого умова ще тримається
 * (не далі за PLATEAU_MAX_DAYS): «за цей час» має означати весь час.
 * І не раніше за останній перехід на схуднення (`cutSince`): тижні
 * підтримки чи набору у вікно не входять, тож одразу після повернення
 * з підтримки плато немає, а знову може бути лише через 21 рівний день.
 */

export const PLATEAU_DAYS = 21;
export const PLATEAU_KG = 0.3;          // кг тренду — «вага стоїть»
export const PLATEAU_WAIST_CM = 0.5;    // см — межа похибки стрічки
export const PLATEAU_WARMUP_DAYS = 42;  // EMA розганяється — до того мовчимо
const PLATEAU_MAX_DAYS = 180;

/** Чи стоять вага й талія від дня `start` до сьогодні. */
function flatSince(start, series, waists) {
  const i = series.findIndex(p => p.date === start);
  if (i < 0) return false;
  const base = series[i].trend;
  for (let j = i; j < series.length; j++) {
    if (Math.abs(series[j].trend - base) > PLATEAU_KG + 1e-9) return false;
  }
  let w0 = null;
  for (const r of waists) if (r.date <= start) w0 = r;
  if (!w0 || daysBetween(w0.date, start) >= MEASURE_STALE_DAYS) return false;   // на початку теж треба обмір
  const after = waists.filter(r => r.date > start);
  if (!after.length) return false;
  return after.every(r => Math.abs(r.waist - w0.waist) <= PLATEAU_WAIST_CM + 1e-9);
}

/**
 * @returns null, якщо плато немає; інакше
 *   { since, days, fat: {then, now} | null, photos: {then, now} (id) | null }
 */
export function plateau({ series = [], weekly = [], fat = [], photos = [], phase = DEFAULT_PHASE, phases = null } = {}, today = todayISO()) {
  if (phase !== 'cut') return null;
  const from = cutSince(phases, today);   // вікно — не раніше за повернення на схуднення
  const weighed = series.filter(p => p.weight != null);
  if (!weighed.length) return null;
  if (daysBetween(weighed[0].date, today) < PLATEAU_WARMUP_DAYS) return null;
  if (daysBetween(weighed[weighed.length - 1].date, today) >= MEASURE_STALE_DAYS) return null;

  const waists = weekly.filter(r => typeof r.waist === 'number').sort(byDate);
  if (!waists.length || daysBetween(waists[waists.length - 1].date, today) >= MEASURE_STALE_DAYS) return null;

  let since = null;
  for (let k = PLATEAU_DAYS; k <= PLATEAU_MAX_DAYS; k++) {
    const start = addDays(today, -k);
    if (start < weighed[0].date || (from && start < from) || !flatSince(start, series, waists)) break;
    since = start;
  }
  if (!since) return null;

  /* Тренд жиру за той самий час — тільки якщо не виріс зовсім (порівняння
     з нулем, а не з порогом шуму): у плато ця цифра має підтримувати, а
     не додавати поганої новини, навіть на десяту відсотка. */
  let fatRow = null;
  const fats = fat.slice().sort(byDate);
  if (fats.length) {
    let f0 = null;
    for (const p of fats) if (p.date <= since) f0 = p;
    const f1 = fats[fats.length - 1];
    if (f0 && f1.date > since && f1.trend <= f0.trend) fatRow = { then: f0.trend, now: f1.trend };
  }

  /* Фото: останнє до початку плато (не давніше за два тижні до нього) і
     найновіше після — те, що стрічка може не побачити. */
  let pics = null;
  const ps = photos.slice().sort(byDate);
  let p0 = null;
  for (const p of ps) if (p.date <= since && daysBetween(p.date, since) <= 14) p0 = p;
  const p1 = ps[ps.length - 1];
  if (p0 && p1 && p1.date > since) pics = { then: p0.id, now: p1.id };

  return { since, days: daysBetween(since, today), fat: fatRow, photos: pics };
}

/* ── звичний день обмірів ─────────────────────────────────────
 * День тижня, у який найчастіше міряються. Застосунок його не
 * призначає й ніколи не каже «пропущено» — він лише помічає ритм,
 * який уже склався, і в цей день тихо про нього нагадує.
 * null — ритму ще немає: менше трьох обмірів або жоден день не
 * тримає хоча б половини з них.
 */
export function usualWeekday(weekly) {
  if (weekly.length < 3) return null;
  const count = new Array(7).fill(0);
  for (const r of weekly) count[fromISO(r.date).getDay()]++;
  const best = count.indexOf(Math.max(...count));
  return count[best] * 2 >= weekly.length ? best : null;
}

/** Останнє значення поля (neck, waist, hips) з обміру до дати `before`. */
export function previousMeasure(weekly, key, before) {
  for (let i = weekly.length - 1; i >= 0; i--) {
    const r = weekly[i];
    if (r.date < before && typeof r[key] === 'number') return r[key];
  }
  return null;
}

/* ── стрибок після перерви (B-018) ───────────────────────────
 *
 * Після кількох днів без зважування сира вага часто вища за тренд: вода
 * й сіль, а не жир. Людина бачить це як «все зіпсував» і махає рукою
 * (abstinence violation effect; самоспівчутливе пояснення його зменшує —
 * Adams & Leary, 2007). Тож перше зважування після перерви зі стрибком
 * отримує одне спокійне пояснення.
 *
 * Перерва — щонайменше два дні без зважування, тобто між попереднім
 * зважуванням і сьогоднішнім ≥ 3 дні. Стрибок рахується від тренду ДО
 * сьогоднішнього числа: тренд після нього вже трохи підтягнувся. 1 кг —
 * звичайний денний шум сирої ваги (CLAUDE.md, «±1 кг від солі й сну»),
 * менше пояснювати нічого. На наборі ріст — не регрес, рядка немає.
 */

export const BREAK_GAP_DAYS = 3;
export const BREAK_JUMP_KG = 1.0;

export function jumpAfterBreak(entries, phase = DEFAULT_PHASE, today = todayISO()) {
  if (phase === 'gain') return false;
  const weighed = entries
    .filter(e => typeof e.weight === 'number' && e.weight > 0 && e.date <= today)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const now = weighed[weighed.length - 1];
  if (!now || now.date !== today || weighed.length < 2) return false;

  const before = weighed.slice(0, -1);
  if (daysBetween(before[before.length - 1].date, today) < BREAK_GAP_DAYS) return false;

  // та сама EMA, що в buildSeries: дні без зважування тренд не рухають
  let trend = before[0].weight;
  for (const e of before.slice(1)) trend += ALPHA * (e.weight - trend);
  return now.weight - trend >= BREAK_JUMP_KG - 1e-9;
}

/* ── «повернення рахується» (B-027) ──────────────────────────
 *
 * Нагорода саме за повернення після пропуску найкраще тримає звичку
 * (Milkman et al. 2021). Тож на першому збереженні ваги після 3–6 днів
 * без зважувань замість «записано» стоїть тепле слово. Перерва — як на
 * екрані повернення: днів від останнього зважування до сьогодні (1 —
 * учора зважувався, перерви немає). З 3, а не з 2 днів (D-022): один
 * пропущений день — ще не повернення. Від 7 днів є екран повернення, там
 * звичайне «записано». Дні з одними перемикачами перерву не закривають —
 * так само, як у jumpAfterBreak.
 *
 * `entries` — стан ДО збереження: якщо сьогодні вага вже була, слово не
 * повторюється (правка описки — не повернення).
 */
export const WARM_RETURN_MIN = 3;
export const WARM_RETURN_MAX = 6;

export function warmReturn(entries, today = todayISO()) {
  const weighed = (entries || []).filter(e => e && typeof e.weight === 'number' && e.weight > 0);
  if (weighed.some(e => e.date === today)) return false;
  const before = weighed.filter(e => e.date < today).map(e => e.date).sort();
  if (!before.length) return false;
  const gap = daysBetween(before[before.length - 1], today);
  return gap >= WARM_RETURN_MIN && gap <= WARM_RETURN_MAX;
}

/* Після скількох днів цифра вважається підстарілою й гасне.
   Десять, а не сім: пропущена неділя — не причина щось міняти. */
export const MEASURE_STALE_DAYS = 10;

/* ── консистентність (замість стріків) ────────────────────────
 *
 * Свідомо НЕ рахуємо серію поспіль. Стрік, який обнуляється, —
 * машина для провини. Рахуємо частку заповнених днів за вікно,
 * а ціль ставимо 80%, а не 100% (вабі-сабі — неповне теж добре).
 */

export const CONSISTENCY_GOAL = 0.8;

export function consistency(entries, days = 30, endISO = todayISO()) {
  /* Дні до першого запису не рахуються: тоді ще нічого не почалось.
     Інакше три дні з трьох на старті виглядали як енсо на 12%. */
  if (entries.length) days = Math.max(1, Math.min(days, daysBetween(entries[0].date, endISO) + 1));
  const start = addDays(endISO, -(days - 1));
  const hit = new Set(entries.filter(e => e.date >= start && e.date <= endISO).map(e => e.date));
  return { filled: hit.size, days, ratio: hit.size / days };
}

/** Мапа останніх N днів: true = є запис. Для календаря-кінцугі. */
export function recentMap(entries, days = 30, endISO = todayISO()) {
  const hit = new Set(entries.map(e => e.date));
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const iso = addDays(endISO, -i);
    out.push({ date: iso, on: hit.has(iso) });
  }
  return out;
}

/* ── тижневий підсумок перемикачів ────────────────────────────
 *
 * Перемикачі досі тільки писались у базу й виринали хіба що підписами в
 * журналі. Дія, за яку нічого не повертається, з часом перестає
 * здаватись вартою тапу, — тому рахуємо, скільки разів натиснуто.
 *
 * Знаменника тут навмисно немає: «5 з 7» читається як недобір, а
 * недобирати нічого — норми на тиждень не існує.
 */

export function marksTally(entries, days = 7, endISO = todayISO()) {
  const start = addDays(endISO, -(days - 1));
  let protein = 0, trained = 0;
  for (const e of entries) {
    if (e.date < start || e.date > endISO) continue;
    if (e.protein) protein++;
    if (e.trained) trained++;
  }
  return { protein, trained, days };
}

/* ── скільки зважувань за весь час ────────────────────────────
 *
 * Не серія поспіль, а сума від першого запису: число, якого пропуск
 * не зменшує. Стрік у день пропуску забирає накопичене — і саме в
 * той день застосунок закривають назавжди. Це не вміє забирати
 * нічого, тому його нема як провалити й нема чого уникати.
 *
 * Рахуємо дні саме зі зважуванням, а не будь-який рядок у базі:
 * тап по «білок» теж створює запис, і лічильник, що росте від самого
 * перемикача, швидко перестав би щось означати.
 */

export function totalWeighins(entries) {
  const days = entries.filter(e => typeof e.weight === 'number' && e.weight > 0);
  return { count: days.length, since: days.length ? days[0].date : null };
}

/** Скільки днів минуло від останнього запису. null — записів ще немає. */
export function daysSinceLast(entries) {
  if (!entries.length) return null;
  return daysBetween(entries[entries.length - 1].date, todayISO());
}

/* ── числа ────────────────────────────────────────────────── */

export function fmtKg(v, digits = 1) {
  return v == null || Number.isNaN(v) ? '—' : v.toFixed(digits);
}

export function fmtPct(v, digits = 1) {
  return v == null || Number.isNaN(v) ? '—' : `${v.toFixed(digits)}%`;
}

export function fmtSigned(v, digits = 2) {
  if (v == null || Number.isNaN(v)) return '—';
  const s = v.toFixed(digits);
  if (Number(s) === 0) return (0).toFixed(digits);   // не «−0.00»
  return v > 0 ? `+${s}` : s.replace('-', '−');   // U+2212, а не дефіс
}
