/* hakari — смоук-перевірка в браузері
 *
 *   node tools/smoke.mjs
 *
 * Піднімає python -m http.server на вільному порту, відкриває застосунок у
 * Chromium (Playwright) на 375×812 у світлій і темній темі, проходить три
 * екрани, зважується вигаданим числом і перевіряє, що запис ліг в IndexedDB,
 * а поле після збереження порожнє з підписом «записано». Падає з ненульовим
 * кодом на будь-якій помилці сторінки чи консолі.
 *
 * Це інструмент для перевірки, а не частина застосунку: у SHELL не входить,
 * CACHE/VERSION не чіпає. package.json немає — Playwright береться з
 * середовища (у хмарних сесіях Claude Code він уже встановлений).
 *
 * Іде через localhost навмисно: там застосунок не кешує в service worker
 * і пропускає екран «відкрий з домашнього екрана» (app.js, isBrowserTab).
 * Тому вібрацію, standalone і кеш SW ця перевірка не бачить — їх видно
 * тільки на телефоні.
 */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  // ES-модулі не бачать NODE_PATH; глобальний пакет шукаємо явно
  const base = process.env.NODE_PATH?.split(':').find(Boolean);
  ({ chromium } = createRequire(join(base || '/usr/local/lib/node_modules', 'x'))('playwright'));
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TEST_WEIGHT = '77.7';                  // вигадане число, живе тільки в браузері тесту
const SCREENS = ['today', 'trend', 'log'];
const TEST_WHY = 'щоб легко підніматись сходами';   // вигадане речення для B-006
const TEST_PLAN = 'виходжу на довгу прогулянку';     // вигадане речення для B-019
const SAFE = { top: 44, bottom: 34 };                 // безпечні зони iPhone 375×812 з домашнього екрана (B-024)

/* Локальна дата N днів тому — так само, як toISO() у calc.js. */
function isoAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* «Схований» — це атрибут `hidden` на самому вузлі чи на предку, а не
   `isVisible()`: порожній елемент Playwright і так вважає невидимим, тож
   злам `el.hidden = false` на порожньому вузлі `isVisible()` не ловить. */
const isHidden = loc => loc.evaluate(el => el.closest('[hidden]') !== null);

/* Пише запис у сховище IndexedDB застосунку (база вже створена app.js). */
const putRecord = (page, store, rec) => page.evaluate(([store, rec]) => new Promise((ok, no) => {
  const req = indexedDB.open('hakari');
  req.onerror = () => no(req.error);
  req.onsuccess = () => {
    const tx = req.result.transaction(store, 'readwrite');
    tx.objectStore(store).put(rec);
    tx.oncomplete = () => { req.result.close(); ok(); };
    tx.onerror = () => no(tx.error);
  };
}), [store, rec]);

/* Екран «з поверненням» (B-006): без речення, з реченням, і що речення
   лежить у бекапі, а старий бекап без поля його не стирає. */
async function checkReturn(page, scheme) {
  await putRecord(page, 'daily', { date: isoAgo(10), weight: 80 });   // вигадане, перерва 10 днів
  await page.reload({ waitUntil: 'networkidle' });

  const okaeri = await page.locator('#okaeri').isVisible();
  okaeri ? pass('після 10 днів перерви видно «з поверненням»') : fail('екрана «з поверненням» немає');
  (await isHidden(page.locator('#okaeri-why')))
    ? pass('без речення екран повернення як раніше') : fail('порожнє «навіщо я почав» не сховане атрибутом hidden');
  (await isHidden(page.locator('#okaeri-plan')))
    ? pass('без плану «якщо-то» блоку на екрані повернення немає') : fail('порожній план «якщо-то» не схований');

  await page.click('#nav [data-screen="log"]');
  await page.locator('#fold-profile').evaluate(el => { el.open = true; });
  await page.fill('#p-why', TEST_WHY);
  await page.locator('#p-why').blur();
  await page.waitForTimeout(300);
  await page.fill('#p-plan', TEST_PLAN);
  await page.locator('#p-plan').blur();
  await page.waitForTimeout(300);
  await page.click('#nav [data-screen="today"]');
  await page.waitForTimeout(300);

  const why = page.locator('#okaeri-why');
  (await why.isVisible()) && (await why.textContent()) === TEST_WHY
    ? pass('речення стоїть під «з поверненням»') : fail('речення на екрані повернення не з\'явилось');
  !(await isHidden(page.locator('#okaeri-plan'))) && (await page.locator('#okaeri-plan-text').textContent()) === TEST_PLAN
    ? pass('план «якщо-то» на екрані повернення') : fail('плану «якщо-то» на екрані повернення немає');
  await page.screenshot({ path: join(shots, `${scheme}-return-why.png`), fullPage: true });

  /* B-023: короткі речення не обрізані; два речення по 200 символів не
     зсувають поле ваги й перемикачі нижче першого екрана (375×812), тап
     по реченню розгортає його. */
  const clipped = id => page.locator(`#${id}`).evaluate(el => el.scrollHeight > el.clientHeight + 1);
  !(await clipped('okaeri-why')) && !(await clipped('okaeri-plan-text'))
    ? pass('короткі речення на екрані повернення не обрізані') : fail('коротке речення обрізане');
  /* B-025: коротке речення нічого не обіцяє розгорнути — без aria-expanded */
  const expanded = id => page.locator(`#${id}`).getAttribute('aria-expanded');
  (await expanded('okaeri-why')) === null && (await expanded('okaeri-plan-text')) === null
    ? pass('коротке речення без aria-expanded') : fail('коротке речення каже VoiceOver, що згорнуте');
  const LONG = (s => s.repeat(Math.ceil(200 / s.length)).slice(0, 200))('щоб спокійно підніматись сходами й довго гуляти без задишки, ');
  await page.evaluate(async (t) => (await import('/js/db.js')).setProfile({ why: t, plan: t }), LONG);
  await page.reload({ waitUntil: 'networkidle' });
  /* B-024: у Chromium env(safe-area-inset-*) = 0, а на iPhone 375×812 з
     домашнього екрана це ~44 px зверху й ~34 px знизу. Підставляємо їх
     через обгортку --safe-top / --safe-bottom з tokens.css і спершу
     перевіряємо, що підстановка справді дійшла до каркаса й навігації:
     інакше перевірка нижче мовчки міряла б без безпечних зон. */
  const safe = await page.addStyleTag({ content: `:root { --safe-top: ${SAFE.top}px; --safe-bottom: ${SAFE.bottom}px; }` });
  const applied = await page.evaluate(() => ({
    top: getComputedStyle(document.querySelector('.app')).paddingTop,
    nav: getComputedStyle(document.getElementById('nav')).paddingBottom,
  }));
  applied.top === `${SAFE.top}px` && applied.nav === `${15 + SAFE.bottom}px`
    ? pass(`безпечні зони iPhone підставлені (${SAFE.top} / ${SAFE.bottom} px)`)
    : fail(`безпечні зони не дійшли до розмітки: ${JSON.stringify(applied)}`);
  const firstScreen = await page.evaluate(() => {
    const navTop = document.getElementById('nav').getBoundingClientRect().top;
    // від верху документа, а не вікна: після reload сторінка буває зсунута на кілька px
    const bottom = sel => document.querySelector(sel).getBoundingClientRect().bottom + window.scrollY;
    return { navTop, weight: bottom('#weight'), toggles: bottom('.toggles') };
  });
  firstScreen.weight <= firstScreen.navTop && firstScreen.toggles <= firstScreen.navTop
    ? pass('два речення по 200 символів, безпечні зони iPhone: поле ваги й перемикачі над навігацією')
    : fail(`поле ваги чи перемикачі під навігацією: ${JSON.stringify(firstScreen)}`);
  await page.screenshot({ path: join(shots, `${scheme}-return-long.png`), fullPage: false });
  await safe.evaluate(el => el.remove());
  const whyH = await page.locator('#okaeri-why').evaluate(el => el.clientHeight);
  const ariaBefore = [await expanded('okaeri-why'), await expanded('okaeri-plan-text'),
                      await page.locator('#okaeri-why').getAttribute('role')];
  ariaBefore.join() === 'false,false,button'
    ? pass('обрізані речення: кнопка з aria-expanded="false"') : fail(`обрізане речення без aria-expanded: ${JSON.stringify(ariaBefore)}`);
  await page.click('#okaeri-why');
  (await expanded('okaeri-why')) === 'true' && (await expanded('okaeri-plan-text')) === 'false'
    ? pass('тап розгортає — aria-expanded="true", друге речення не чіпає') : fail('після тапу aria-expanded не змінився');
  const whyOpen = await page.locator('#okaeri-why').evaluate(el => ({ h: el.clientHeight, clip: el.scrollHeight > el.clientHeight + 1 }));
  whyOpen.h > whyH && !whyOpen.clip
    ? pass('тап по реченню розгортає його повністю') : fail(`речення не розгорнулось: ${whyH} → ${JSON.stringify(whyOpen)}`);
  await page.click('#okaeri-why');
  (await expanded('okaeri-why')) === 'false'
    ? pass('другий тап згортає — aria-expanded="false"') : fail('після другого тапу aria-expanded не повернувся');
  await page.focus('#okaeri-plan-text');
  await page.keyboard.press('Enter');
  (await expanded('okaeri-plan-text')) === 'true'
    ? pass('Enter на реченні розгортає його') : fail('Enter не розгортає речення');
  await page.evaluate(async (p) => (await import('/js/db.js')).setProfile(p), { why: TEST_WHY, plan: TEST_PLAN });

  const result = await page.evaluate(async (why) => {
    const db = await import('/js/db.js');
    const exported = await db.exportAll();
    // бекап зразка до B-006: профіль без поля why
    await db.importAll({ app: 'hakari', version: 3, profile: { height: null, sex: null, startDate: null, reminder: '07:30' },
                         daily: [], weekly: [], photos: [] });
    const after = await db.getProfile();
    return { inBackup: exported.profile.why, afterOld: after.why,
             planInBackup: exported.profile.plan, planAfterOld: after.plan };
  }, TEST_WHY);
  result.inBackup === TEST_WHY ? pass('речення йде в бекап') : fail(`у бекапі why = ${result.inBackup}`);
  result.afterOld === TEST_WHY
    ? pass('старий бекап без поля імпортується і речення не стирає')
    : fail(`після старого бекапу why = ${result.afterOld}`);
  result.planInBackup === TEST_PLAN ? pass('план «якщо-то» йде в бекап') : fail(`у бекапі plan = ${result.planInBackup}`);
  result.planAfterOld === TEST_PLAN
    ? pass('старий бекап без плану імпортується і план не стирає')
    : fail(`після старого бекапу plan = ${result.planAfterOld}`);

  // бекап із планом відновлює його на чистому профілі
  const restored = await page.evaluate(async (plan) => {
    const db = await import('/js/db.js');
    await db.setProfile({ plan: null });
    await db.importAll({ app: 'hakari', version: 3, profile: { plan }, daily: [], weekly: [], photos: [] });
    return (await db.getProfile()).plan;
  }, TEST_PLAN);
  restored === TEST_PLAN ? pass('план «якщо-то» відновлюється з бекапу') : fail(`після відновлення plan = ${restored}`);
}

/* Пройдене за місяць (B-007): без місяця даних блоку немає; талія пішла
   вниз — рядок і пара фото; тап по парі відкриває порівняння; талія
   виросла — блоку немає зовсім. Усі числа вигадані. */
async function checkMonth(browser, url, scheme) {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, colorScheme: scheme });
  const page = await ctx.newPage();
  page.on('pageerror', e => fail(`помилка сторінки: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') fail(`помилка в консолі: ${m.text()}`); });
  await page.goto(url, { waitUntil: 'networkidle' });
  const open = async () => {
    await page.reload({ waitUntil: 'networkidle' });
    await page.click('#nav [data-screen="log"]');
    await page.waitForTimeout(200);
  };

  await putRecord(page, 'weekly', { date: isoAgo(14), neck: 38, waist: 90 });
  await putRecord(page, 'weekly', { date: isoAgo(0), neck: 38, waist: 88.5 });
  await open();
  (await isHidden(page.locator('#month')))
    ? pass('менше місяця обмірів — «за місяць» немає') : fail('«за місяць» видно без місяця даних');

  await putRecord(page, 'weekly', { date: isoAgo(30), neck: 38, waist: 90 });
  await page.evaluate(async (dates) => {
    const db = await import('/js/db.js');
    for (const [date, color] of dates) {
      const c = document.createElement('canvas');
      c.width = 30; c.height = 40;
      const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, 30, 40);
      const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg'));
      await db.photos.add({ date, blob });
    }
  }, [[isoAgo(31), '#777'], [isoAgo(1), '#999']]);
  await open();
  const waist = (await page.locator('#k-month-waist').textContent()).trim();
  !(await isHidden(page.locator('#month-waist'))) && waist === '90.0 → 88.5 см'
    ? pass(`талія за місяць: ${waist}`) : fail(`рядок талії «${waist}»`);
  (await isHidden(page.locator('#month-fat')))
    ? pass('без профілю рядка жиру немає') : fail('рядок жиру без профілю');
  !(await isHidden(page.locator('#month-photos')))
    ? pass('пара фото місяць тому → зараз') : fail('пари фото немає');
  await page.screenshot({ path: join(shots, `${scheme}-month.png`), fullPage: true });
  await page.click('#month-photos');
  await page.waitForTimeout(300);
  (await page.locator('#photo-compare').evaluate(d => d.open))
    ? pass('тап по парі відкриває порівняння') : fail('порівняння не відкрилось');
  await page.keyboard.press('Escape');

  await page.evaluate(async () => (await import('/js/db.js')).setProfile({ height: 180, sex: 'm' }));   // вигадане
  await open();
  const fatRow = (await page.locator('#k-month-fat').textContent()).trim();
  !(await isHidden(page.locator('#month-fat'))) && /^\d+\.\d → \d+\.\d%$/.test(fatRow)
    ? pass(`тренд жиру за місяць: ${fatRow}`) : fail(`рядок жиру «${fatRow}»`);
  await page.screenshot({ path: join(shots, `${scheme}-month-fat.png`), fullPage: true });

  await putRecord(page, 'weekly', { date: isoAgo(0), neck: 38, waist: 90.6 });
  await open();
  (await isHidden(page.locator('#month')))
    ? pass('талія виросла — блоку немає зовсім') : fail('«за місяць» видно, хоча нічого не покращилось');
  await ctx.close();
}

/* Етапи (B-008): перемикач у профілі пише історію з датою; на підтримці
   рівна вага — це «вага тримається» у «за місяць», на схудненні — нічого;
   на наборі швидкий ріст дає підказку про жир, на схудненні — ні.
   Старий бекап без поля етапу його не стирає. Усі числа вигадані. */
async function checkPhase(browser, url, scheme) {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, colorScheme: scheme });
  const page = await ctx.newPage();
  page.on('pageerror', e => fail(`помилка сторінки: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') fail(`помилка в консолі: ${m.text()}`); });
  await page.goto(url, { waitUntil: 'networkidle' });
  const go = async (screen) => {
    await page.reload({ waitUntil: 'networkidle' });
    await page.click(`#nav [data-screen="${screen}"]`);
    await page.waitForTimeout(200);
  };
  const checked = () => page.locator('#p-phase [aria-checked="true"]').getAttribute('data-phase');

  for (let i = 35; i >= 0; i--) await putRecord(page, 'daily', { date: isoAgo(i), weight: 80 + (i % 2) * 0.2 });
  await go('log');
  (await checked()) === 'cut' ? pass('без історії етап — схуднення') : fail(`етап за замовчуванням ${await checked()}`);
  (await isHidden(page.locator('#month')))
    ? pass('схуднення, рівна вага — «за місяць» немає') : fail('«за місяць» на схудненні з рівною вагою');

  await page.click('#p-phase [data-phase="hold"]');
  await page.waitForTimeout(300);
  /* B-016: підтримка з сьогодні — місяць рівної ваги був схудненням,
     тож «вага тримається» ще не правда, блоку немає */
  (await checked()) === 'hold' && (await isHidden(page.locator('#month')))
    ? pass('підтримка з сьогодні: тижні схуднення не «тримається»') : fail('«за місяць» порівнює тижні схуднення з підтримкою');
  const prof = await page.evaluate(async () => (await import('/js/db.js')).getProfile());
  prof.phases.length === 1 && prof.phases[0].phase === 'hold' && prof.phases[0].date === isoAgo(0)
    ? pass('перехід записано з сьогоднішньою датою') : fail(`історія етапів ${JSON.stringify(prof.phases)}`);

  // підтримка триває весь місяць — «вага тримається»
  await page.evaluate(async (d) => (await import('/js/db.js')).setProfile({ phases: [{ date: d, phase: 'hold' }] }), isoAgo(35));
  await go('log');
  const label = (await page.locator('#month-weight-label').textContent()).trim();
  (await checked()) === 'hold' && !(await isHidden(page.locator('#month-weight'))) && label === 'вага тримається'
    ? pass('підтримка місяць: «вага тримається» у «за місяць»') : fail(`підтримка: рядок ваги «${label}»`);
  await page.screenshot({ path: join(shots, `${scheme}-phase-hold.png`), fullPage: true });

  const kept = await page.evaluate(async () => {
    const db = await import('/js/db.js');
    const exported = await db.exportAll();
    await db.importAll({ app: 'hakari', daily: [], weekly: [], photos: [], profile: { reminder: '07:30' } });
    return { inBackup: exported.profile.phases, after: (await db.getProfile()).phases };
  });
  kept.inBackup?.[0]?.phase === 'hold' && kept.after?.[0]?.phase === 'hold'
    ? pass('етап іде в бекап, старий бекап без поля його не стирає')
    : fail(`етап у бекапі ${JSON.stringify(kept)}`);

  // швидкий набір: +1 кг на тиждень за останні три тижні
  for (let i = 21; i >= 0; i--) await putRecord(page, 'daily', { date: isoAgo(i), weight: 80 + (21 - i) / 7 });
  await page.evaluate(async (d) => (await import('/js/db.js')).setProfile({ phases: [{ date: d, phase: 'gain' }] }), isoAgo(0));
  await go('trend');
  const note = (await page.locator('#rate-note').textContent()).trim();
  !(await isHidden(page.locator('#rate-note'))) && note.startsWith('Набір')
    ? pass('набір: підказка про надто швидкий набір') : fail(`набір: підказка «${note}»`);
  await page.screenshot({ path: join(shots, `${scheme}-phase-gain.png`), fullPage: true });

  await page.evaluate(async () => (await import('/js/db.js')).setProfile({ phases: [] }));
  await go('trend');
  (await isHidden(page.locator('#rate-note')))
    ? pass('схуднення: ріст ваги підказки про м’язи не дає') : fail('на схудненні з’явилась підказка');
  await ctx.close();
}

/* Плато (B-010): вага й талія стоять два місяці — у «тренд» спокійний
   блок, на «сьогодні» нічого; на підтримці блоку немає; коли жир іде
   (рекомпозиція) — показується вона, а не плато. Числа вигадані. */
async function checkPlateau(browser, url, scheme) {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, colorScheme: scheme });
  const page = await ctx.newPage();
  page.on('pageerror', e => fail(`помилка сторінки: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') fail(`помилка в консолі: ${m.text()}`); });
  await page.goto(url, { waitUntil: 'networkidle' });
  const go = async (screen) => {
    await page.reload({ waitUntil: 'networkidle' });
    await page.click(`#nav [data-screen="${screen}"]`);
    await page.waitForTimeout(200);
  };

  for (let i = 60; i >= 0; i--) await putRecord(page, 'daily', { date: isoAgo(i), weight: 80 });
  for (let i = 63; i >= 0; i -= 7) await putRecord(page, 'weekly', { date: isoAgo(i), neck: 38, waist: 90 });
  await go('trend');
  const words = (await page.locator('#plateau').textContent()).toLowerCase();
  !(await isHidden(page.locator('#plateau')))
    ? pass('плато в «тренд»') : fail('плато не видно');
  !/\d/.test(await page.locator('.plateau__lead').textContent())
    ? pass('у першому рядку плато немає числа днів') : fail('у першому рядку плато є число');
  !/застряг|не працює|!/.test(words) ? pass('у блоці плато немає «застряг» і знаків оклику') : fail('тривожні слова в блоці плато');
  (await isHidden(page.locator('#plateau-marks')))
    ? pass('без білка й тренувань рядка поведінки в плато немає') : fail('рядок поведінки при нулях');
  (await isHidden(page.locator('#plateau-plan')))
    ? pass('без плану «якщо-то» блоку в плато немає') : fail('порожній план «якщо-то» в плато не схований');

  // план «якщо-то» (B-019): уписаний у «записи» — стоїть у плато, на «сьогодні» його немає
  await page.click('#nav [data-screen="log"]');
  await page.locator('#fold-profile').evaluate(el => { el.open = true; });
  await page.fill('#p-plan', TEST_PLAN);
  await page.locator('#p-plan').blur();
  await page.waitForTimeout(300);
  await page.click('#nav [data-screen="trend"]');
  await page.waitForTimeout(200);
  !(await isHidden(page.locator('#plateau-plan'))) && (await page.locator('#plateau-plan-text').textContent()) === TEST_PLAN
    ? pass('план «якщо-то» стоїть у плато') : fail('плану «якщо-то» в плато немає');
  await page.screenshot({ path: join(shots, `${scheme}-plateau-plan.png`), fullPage: true });
  await page.click('#nav [data-screen="today"]');
  await page.waitForTimeout(200);
  !(await page.locator('#s-today').textContent()).includes(TEST_PLAN)
    ? pass('на «сьогодні» плану немає') : fail('план «якщо-то» потрапив на «сьогодні»');
  await page.evaluate(async () => (await import('/js/db.js')).setProfile({ plan: null }));

  // поведінка поруч із результатом (B-011): білок 5 днів, тренувань нуль
  for (const i of [2, 5, 9, 14, 20]) await putRecord(page, 'daily', { date: isoAgo(i), weight: 80, protein: true });
  await go('trend');
  const marks = (await page.locator('#plateau-marks').textContent()).replace(/\s+/g, ' ').trim();
  !(await isHidden(page.locator('#plateau-marks'))) && (await page.locator('#plateau-protein b').textContent()) === '5'
    ? pass(`рядок поведінки в плато: ${marks}`) : fail(`рядок поведінки «${marks}»`);
  (await isHidden(page.locator('#plateau-trained')))
    ? pass('нуль тренувань схований разом із підписом') : fail('нуль тренувань видно');
  !/ з |%|молод|тримай|!/.test(marks) ? pass('без знаменника, відсотка й похвали') : fail(`зайве в рядку «${marks}»`);
  await page.screenshot({ path: join(shots, `${scheme}-plateau.png`), fullPage: true });

  // пара фото: до початку плато й учора; видалив свіже — блок перемальовується,
  // тап по ньому не падає (Critic 2026-12-06)
  await page.evaluate(async (dates) => {
    const db = await import('/js/db.js');
    for (const [date, color] of dates) {
      const c = document.createElement('canvas');
      c.width = 30; c.height = 40;
      const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, 30, 40);
      const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg'));
      await db.photos.add({ date, blob });
    }
  }, [[isoAgo(61), '#777'], [isoAgo(1), '#999']]);
  await go('trend');
  !(await isHidden(page.locator('#plateau-photos')))
    ? pass('пара фото в блоці плато') : fail('пари фото в блоці плато немає');
  await page.click('#nav [data-screen="log"]');
  await page.locator('#photo-grid .photo-tile').first().click();   // найновіше зверху
  await page.click('#photo-view-del');
  await page.waitForTimeout(300);
  await page.click('#nav [data-screen="trend"]');
  await page.waitForTimeout(200);
  (await isHidden(page.locator('#plateau-photos')))
    ? pass('після видалення фото пара в плато зникла') : fail('після видалення фото пара в плато лишилась');
  await page.locator('#plateau-photos').evaluate(b => b.click());   // навіть схована кнопка не має падати
  await page.waitForTimeout(200);
  !(await page.locator('#photo-compare').evaluate(d => d.open))
    ? pass('тап по парі без фото нічого не відкриває') : fail('порівняння відкрилось без фото');

  await page.click('#nav [data-screen="today"]');
  const today = (await page.locator('#s-today').textContent()).toLowerCase();
  !today.includes('стоять') ? pass('на «сьогодні» про плато нічого') : fail('плато потрапило на «сьогодні»');

  await page.evaluate(async (d) => (await import('/js/db.js')).setProfile({ phases: [{ date: d, phase: 'hold' }] }), isoAgo(0));
  await go('trend');
  (await isHidden(page.locator('#plateau')))
    ? pass('на підтримці плато немає') : fail('плато на підтримці');

  // вага й талія стоять, а жир за формулою іде (шия росте) — обидві умови
  // правдиві одночасно; показується рекомпозиція, а не плато
  await page.evaluate(async () => (await import('/js/db.js')).setProfile({ phases: [], height: 180, sex: 'm' }));
  for (let i = 35, n = 38; i >= 0; i -= 7, n += 0.6) await putRecord(page, 'weekly', { date: isoAgo(i), neck: n, waist: 90 });
  await go('trend');
  !(await isHidden(page.locator('#recomp'))) && (await isHidden(page.locator('#plateau')))
    ? pass('рекомпозиція є — показується вона, а не плато') : fail('рекомпозиція й плато разом або жодного');
  await ctx.close();
}

/* Два тижні підтримки з плато (B-015): тап → підтримка, блок плато
   зникає, у «записи» дата повернення; минули 14 днів, застосунок не
   відкривали — при відкритті етап знову схуднення, записаний датою
   повернення, і одне тихе повідомлення. Числа вигадані. */
async function checkHoldBreak(browser, url, scheme) {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, colorScheme: scheme });
  const page = await ctx.newPage();
  page.on('pageerror', e => fail(`помилка сторінки: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') fail(`помилка в консолі: ${m.text()}`); });
  await page.goto(url, { waitUntil: 'networkidle' });
  const phases = () => page.evaluate(async () => (await import('/js/db.js')).getProfile().then(p => p.phases));

  for (let i = 60; i >= 0; i--) await putRecord(page, 'daily', { date: isoAgo(i), weight: 80 });
  for (let i = 63; i >= 0; i -= 7) await putRecord(page, 'weekly', { date: isoAgo(i), neck: 38, waist: 90 });
  await page.reload({ waitUntil: 'networkidle' });
  await page.click('#nav [data-screen="trend"]');
  await page.waitForTimeout(200);
  !(await isHidden(page.locator('#plateau-hold')))
    ? pass('у блоці плато кнопка «два тижні підтримки»') : fail('кнопки підтримки в плато немає');
  await page.click('#plateau-hold');
  await page.waitForTimeout(300);
  const after = await phases();
  const last = after?.[after.length - 1];
  last?.phase === 'hold' && last.date === isoAgo(0) && last.until === isoAgo(-14)
    ? pass('тап: підтримка з сьогодні, повернення через 14 днів') : fail(`історія етапів ${JSON.stringify(after)}`);
  (await isHidden(page.locator('#plateau')))
    ? pass('на підтримці блок плато зник') : fail('блок плато лишився на підтримці');
  await page.click('#nav [data-screen="log"]');
  await page.locator('#fold-profile').evaluate(el => { el.open = true; });
  const note = (await page.locator('#p-phase-note').textContent()).trim();
  !(await isHidden(page.locator('#p-phase-note'))) && note.startsWith('схуднення повернеться само')
    ? pass(`у «записи»: ${note}`) : fail(`підпису про повернення немає («${note}»)`);
  await page.screenshot({ path: join(shots, `${scheme}-hold-break.png`), fullPage: true });

  // минуло 20 днів, застосунок не відкривали з 14-го
  await page.evaluate(async ([a, b]) => (await import('/js/db.js')).setProfile({ phases: [{ date: a, phase: 'hold', until: b }] }),
    [isoAgo(20), isoAgo(6)]);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(200);
  const msg = (await page.locator('#toast').textContent()).trim();
  const back = await phases();
  back.length === 2 && back[1].phase === 'cut' && back[1].date === isoAgo(6)
    ? pass('повернення записане датою 14-го дня') : fail(`історія після повернення ${JSON.stringify(back)}`);
  msg.includes('схуднення') && !/робот|!/.test(msg)
    ? pass(`тихе повідомлення: ${msg}`) : fail(`повідомлення «${msg}»`);
  (await isHidden(page.locator('#p-phase-note')))
    ? pass('після повернення підпису немає') : fail('підпис про повернення лишився');
  // вага й талія стояли всі 60 днів, але тижні підтримки у вікно плато не
  // входять: у день повернення «тренд» не пропонує ще дві тижні по колу
  await page.click('#nav [data-screen="trend"]');
  await page.waitForTimeout(200);
  (await isHidden(page.locator('#plateau')))
    ? pass('після повернення блоку плато немає (вікно від повернення)') : fail('після повернення плато знову пропонує підтримку');

  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(200);
  (await phases()).length === 2 && !(await page.locator('#toast').textContent()).includes('позаду')
    ? pass('удруге повернення не пишеться й не повідомляється') : fail('повернення повторилось');

  // ручне перемикання під час перерви скасовує автоповернення
  await page.evaluate(async ([a, b]) => (await import('/js/db.js')).setProfile({ phases: [{ date: a, phase: 'hold', until: b }] }),
    [isoAgo(3), isoAgo(-11)]);
  await page.reload({ waitUntil: 'networkidle' });
  await page.click('#nav [data-screen="log"]');
  await page.locator('#fold-profile').evaluate(el => { el.open = true; });
  await page.click('#p-phase [data-phase="gain"]');
  await page.waitForTimeout(300);
  (await isHidden(page.locator('#p-phase-note')))
    ? pass('ручне перемикання прибирає автоповернення') : fail('після ручного перемикання підпис лишився');
  await ctx.close();
}

/* Бекап (B-012): позначка «збережено» — тільки після успішного share().
   Аркуш «Поділитись» підмінено: спершу його закривають (AbortError), потім
   ділиться успішно. Справжній аркуш iOS у Chromium не відтворити. */
async function checkBackup(browser, url, scheme) {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, colorScheme: scheme });
  await ctx.addInitScript(() => {
    window.__shareCalls = [];
    window.__shareMode = 'abort';
    navigator.canShare = d => !!(d && d.files && d.files.length);
    navigator.share = async d => {
      window.__shareCalls.push(d.files.map(f => f.name));
      if (window.__shareMode === 'abort') throw new DOMException('closed', 'AbortError');
    };
  });
  const page = await ctx.newPage();
  page.on('pageerror', e => fail(`помилка сторінки: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') fail(`помилка в консолі: ${m.text()}`); });
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.click('#nav [data-screen="log"]');

  const lastBackup = () => page.evaluate(async () => (await import('/js/db.js')).meta.get('lastBackup', null));
  const age = () => page.locator('#backup-age').textContent();

  await page.click('#export');
  await page.waitForTimeout(400);
  const calls = await page.evaluate(() => window.__shareCalls);
  calls.length === 1 && /^hakari-\d{4}-\d{2}-\d{2}\.json$/.test(calls[0][0])
    ? pass('бекап іде через аркуш «Поділитись» файлом hakari-<дата>.json')
    : fail(`share викликано не так: ${JSON.stringify(calls)}`);
  (await lastBackup()) === null && (await age()) === 'ніколи не зберігалась'
    ? pass('аркуш закрили — позначки бекапу немає')
    : fail(`після закритого аркуша lastBackup = ${await lastBackup()}, підпис «${await age()}»`);
  const toastText = (await page.locator('#toast').textContent()).trim();
  toastText === '' ? pass('аркуш закрили — без тосту') : fail(`після закритого аркуша тост «${toastText}»`);

  await page.evaluate(() => { window.__shareMode = 'ok'; });
  await page.click('#export');
  await page.waitForTimeout(400);
  (await lastBackup()) === isoAgo(0) && (await age()) === 'сьогодні'
    ? pass('поділились — позначка «сьогодні»')
    : fail(`після успішного share lastBackup = ${await lastBackup()}, підпис «${await age()}»`);
  await page.screenshot({ path: join(shots, `${scheme}-backup.png`), fullPage: true });
  await ctx.close();
}

/* Смуга «рівно» (B-013): темп +0.07 кг/тиж на плато — без знака і тихим
   кольором; +0.2 — уже зі знаком. Ряд вигаданий, живе тільки в браузері. */
async function checkFlat(browser, url, scheme) {
  for (const [perWeek, flat] of [[0.07, true], [0.2, false]]) {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, colorScheme: scheme });
    const page = await ctx.newPage();
    page.on('pageerror', e => fail(`помилка сторінки: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error') fail(`помилка в консолі: ${m.text()}`); });
    await page.goto(url, { waitUntil: 'networkidle' });
    for (let i = 70; i >= 0; i--) {
      await putRecord(page, 'daily', { date: isoAgo(i), weight: 80 + perWeek / 7 * (70 - i) });
    }
    await page.reload({ waitUntil: 'networkidle' });

    const b = page.locator('#delta b');
    const text = (await b.textContent()).trim();
    const cls = await b.getAttribute('class');
    const kRate = await page.locator('#k-rate').textContent();
    if (flat) {
      /^\d\.\d\d$/.test(text) && cls === 'is-flat' && !kRate.includes('+')
        ? pass(`темп +${perWeek} на «сьогодні» і в «тренд» без знака (${text})`)
        : fail(`у смузі «рівно» темп «${text}», клас «${cls}», «тренд» «${kRate}»`);
      await page.screenshot({ path: join(shots, `${scheme}-flat.png`), fullPage: true });
    } else {
      text.startsWith('+') && cls !== 'is-flat'
        ? pass(`темп +${perWeek} поза смугою — зі знаком (${text})`)
        : fail(`поза смугою темп «${text}», клас «${cls}»`);
    }
    await ctx.close();
  }
}

function freePort() {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
    s.on('error', fail);
  });
}

/* Закрита ціль етапу (B-009): поле після збереження порожнє з
   «збережено», число цілі ніде на сторінці; один обмір після цілі —
   відмітки немає, два поспіль — є; вибір «що далі» стирає ціль.
   Усі числа вигадані. */
async function checkGoal(browser, url, scheme) {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, colorScheme: scheme });
  const page = await ctx.newPage();
  page.on('pageerror', e => fail(`помилка сторінки: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') fail(`помилка в консолі: ${m.text()}`); });
  await page.goto(url, { waitUntil: 'networkidle' });
  const go = async (screen = 'log') => {
    await page.reload({ waitUntil: 'networkidle' });
    await page.click(`#nav [data-screen="${screen}"]`);
    await page.waitForTimeout(200);
  };
  const profile = () => page.evaluate(async () => (await import('/js/db.js')).getProfile());
  const setProfile = patch => page.evaluate(async (p) => (await import('/js/db.js')).setProfile(p), patch);
  const GOAL = '27.5';                         // вигадана ціль, вище за тренд нижче
  const noNumber = async () => {
    const text = [];
    for (const s of ['today', 'trend', 'log']) {
      await page.click(`#nav [data-screen="${s}"]`);
      await page.waitForTimeout(150);
      text.push(await page.evaluate(() => document.body.innerText));
    }
    await page.click('#nav [data-screen="log"]');
    return !text.some(t => t.includes(GOAL) || t.includes(GOAL.replace('.', ',')));
  };

  await setProfile({ height: 180, sex: 'm' });
  for (const n of [14, 7]) await putRecord(page, 'weekly', { date: isoAgo(n), neck: 40, waist: 85 });
  await go();
  await page.locator('#fold-profile').evaluate(el => { el.open = true; });
  !(await isHidden(page.locator('#f-goal'))) && !(await isHidden(page.locator('#p-goal-hint')))
    ? pass('схуднення: поле цілі етапу з підказкою') : fail('поля цілі на схудненні не видно');

  await page.fill('#p-goal', GOAL);
  await page.locator('#p-goal').blur();
  await page.waitForTimeout(300);
  const saved = await profile();
  saved.goal?.pct === Number(GOAL) && saved.goal?.date === isoAgo(0)
    ? pass('ціль лягла в профіль із сьогоднішньою датою') : fail(`ціль у профілі ${JSON.stringify(saved.goal)}`);
  (await page.inputValue('#p-goal')) === '' && (await page.getAttribute('#p-goal', 'placeholder')) === 'збережено'
    ? pass('поле цілі після збереження порожнє, «збережено»') : fail('у полі цілі лишилось число');
  (await isHidden(page.locator('#goal-done')))
    ? pass('обміри до дня цілі не рахуються — відмітки немає') : fail('відмітка з обмірів, зроблених до цілі');

  await putRecord(page, 'weekly', { date: isoAgo(0), neck: 40, waist: 85 });
  await go();
  (await isHidden(page.locator('#goal-done')))
    ? pass('один обмір після цілі — відмітки ще немає') : fail('відмітка після одного обміру');

  // ціль задана тиждень тому — сьогоднішній обмір другий поспіль
  await setProfile({ goal: { pct: Number(GOAL), date: isoAgo(7) } });
  await go();
  !(await isHidden(page.locator('#goal-done')))
    ? pass('два обміри поспіль на цілі — тиха відмітка завершення') : fail('відмітки завершення немає');
  await page.locator('#fold-profile').evaluate(el => { el.open = true; });
  (await noNumber()) ? pass('числа цілі немає на жодному екрані') : fail('число цілі видно на сторінці');
  await page.locator('#goal-done').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(shots, `${scheme}-goal-done.png`), fullPage: true });

  await page.click('#goal-next [data-next="hold"]');
  await page.waitForTimeout(300);
  let p = await profile();
  p.goal === null && p.phases.at(-1)?.phase === 'hold' && (await isHidden(page.locator('#goal-done'))) && (await isHidden(page.locator('#f-goal')))
    ? pass('«перейти на підтримку»: етап змінено, ціль і відмітка зникли') : fail(`після вибору підтримки ${JSON.stringify(p)}`);

  await setProfile({ phases: [], goal: { pct: Number(GOAL), date: isoAgo(7) } });
  await go();
  await page.click('#goal-next [data-next="cut"]');
  await page.waitForTimeout(300);
  p = await profile();
  p.goal === null && !p.phases.length && (await isHidden(page.locator('#goal-done')))
    ? pass('«лишити схуднення»: ціль стерта, етап той самий') : fail(`після «лишити» ${JSON.stringify(p)}`);

  /* B-020: обмір, зроблений на підтримці, не входить у «два поспіль».
     Ціль задана на схудненні, потім підтримка (обмір 7 днів тому, нижче
     цілі), повернення на схуднення 3 дні тому і один обмір сьогодні. */
  const goalOld = { pct: Number(GOAL), date: isoAgo(21) };
  await setProfile({ goal: goalOld, phases: [{ date: isoAgo(20), phase: 'hold' }, { date: isoAgo(3), phase: 'cut' }] });
  await go();
  (await isHidden(page.locator('#goal-done')))
    ? pass('обмір з підтримки + один після повернення — відмітки немає') : fail('відмітка з обміру, зробленого на підтримці');
  await setProfile({ phases: [{ date: isoAgo(20), phase: 'hold' }, { date: isoAgo(10), phase: 'cut' }] });
  await go();
  !(await isHidden(page.locator('#goal-done')))
    ? pass('два обміри після повернення на схуднення — відмітка є') : fail('відмітки немає після двох обмірів на схудненні');
  await setProfile({ phases: [], goal: null });

  /* B-020: число поза 3–50 не відкидається мовчки — тихий підпис без
     числа й без червоного; правильне число підпис прибирає. */
  await go();
  await page.locator('#fold-profile').evaluate(el => { el.open = true; });
  await page.fill('#p-goal', '70');
  await page.locator('#p-goal').blur();
  await page.waitForTimeout(300);
  const bad = page.locator('#p-goal-bad');
  const badText = await bad.innerText().catch(() => '');
  const [badColor, hintColor] = await page.evaluate(() => [
    getComputedStyle(document.getElementById('p-goal-bad')).color,
    getComputedStyle(document.getElementById('p-goal-hint')).color,
  ]);
  !(await isHidden(bad)) && badText.includes('від 3 до 50') && !badText.includes('70') && badColor === hintColor
    ? pass('ціль поза межами: тихий підпис без числа, колір звичайної підказки')
    : fail(`підпис поза межами: «${badText}», колір ${badColor} проти ${hintColor}`);
  (await profile()).goal == null && (await page.inputValue('#p-goal')) === ''
    ? pass('ціль поза межами не збережена, поле порожнє') : fail('число поза межами потрапило в профіль чи лишилось у полі');
  await page.fill('#p-goal', GOAL);
  await page.locator('#p-goal').blur();
  await page.waitForTimeout(300);
  (await isHidden(bad)) && (await profile()).goal?.pct === Number(GOAL)
    ? pass('правильне число прибирає підпис') : fail('підпис лишився після правильного числа');
  await setProfile({ goal: null });

  // ціль, якої ще не досягнуто, можна прибрати
  await setProfile({ goal: { pct: 5, date: isoAgo(0) } });
  await go();
  await page.locator('#fold-profile').evaluate(el => { el.open = true; });
  await page.click('#p-goal-clear');
  await page.waitForTimeout(300);
  (await profile()).goal === null && (await isHidden(page.locator('#p-goal-clear')))
    ? pass('«прибрати ціль» стирає її') : fail('ціль не прибрана');
  await ctx.close();
}

/* Стрибок після перерви (B-018): перше зважування після кількох днів без
   ваг на кілограм вище за тренд — спокійний рядок під «записано»; без
   перерви, на наборі й після перезапуску рядка немає. Числа вигадані. */
async function checkAfterBreak(browser, url, scheme) {
  const run = async ({ lastAgo, phases = null, weight = '81.5' }) => {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, colorScheme: scheme });
    const page = await ctx.newPage();
    page.on('pageerror', e => fail(`помилка сторінки: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error') fail(`помилка в консолі: ${m.text()}`); });
    await page.goto(url, { waitUntil: 'networkidle' });
    for (let i = 30; i >= lastAgo; i--) await putRecord(page, 'daily', { date: isoAgo(i), weight: 80 });
    if (phases) await page.evaluate(async (phases) => (await import('/js/db.js')).setProfile({ phases }), phases);
    await page.reload({ waitUntil: 'networkidle' });
    await page.fill('#weight', weight);
    await page.click('#save');
    await page.waitForTimeout(400);
    return { ctx, page, note: page.locator('#entry-note') };
  };

  let { ctx, page, note } = await run({ lastAgo: 3 });
  const text = (await note.textContent()) || '';
  !(await isHidden(note)) && (await note.isVisible())
    ? pass('після перерви зі стрибком є спокійний рядок') : fail('рядка після перерви зі стрибком немає');
  /пропуск|зрив|зіпсув/i.test(text) || /\d/.test(text)
    ? fail(`у рядку провальне слово чи число: «${text}»`) : pass('у рядку немає чисел і провальних слів');
  (await page.inputValue('#weight')) === '' && (await page.locator('#entry-done').isVisible())
    ? pass('сире число не показується, поруч «записано»') : fail('після запису видно сире число');
  await page.screenshot({ path: join(shots, `${scheme}-after-break.png`), fullPage: true });
  await page.reload({ waitUntil: 'networkidle' });
  (await isHidden(note)) ? pass('після перезапуску рядка немає — один раз') : fail('рядок повторюється після перезапуску');
  await ctx.close();

  ({ ctx, page, note } = await run({ lastAgo: 10 }));
  (await page.locator('#okaeri').isVisible())
    ? fail('після зважування лишився «з поверненням» поруч із рядком')
    : (!(await isHidden(note)) ? pass('після 10 днів: рядок є, «з поверненням» уже немає') : fail('після 10 днів рядка немає'));
  await ctx.close();

  ({ ctx, page, note } = await run({ lastAgo: 1 }));
  (await isHidden(note)) ? pass('без перерви рядка немає') : fail('рядок без перерви');
  await ctx.close();

  ({ ctx, page, note } = await run({ lastAgo: 3, phases: [{ date: isoAgo(40), phase: 'gain' }] }));
  (await isHidden(note)) ? pass('на наборі рядка немає') : fail('рядок на наборі');
  await ctx.close();
}

/* «Повернення рахується» (B-027): перше зважування після 3–6 днів без ваг (D-022) —
   на місці «записано» тепле слово; без перерви, після тижня й після
   перезапуску — звичайне «записано». Слово стоїть у тому ж рядку: з
   безпечними зонами поле ваги й перемикачі над навігацією. Числа вигадані. */
async function checkWarmReturn(browser, url, scheme) {
  const run = async (lastAgo) => {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, colorScheme: scheme });
    const page = await ctx.newPage();
    page.on('pageerror', e => fail(`помилка сторінки: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error') fail(`помилка в консолі: ${m.text()}`); });
    await page.goto(url, { waitUntil: 'networkidle' });
    for (let i = 20; i >= lastAgo; i--) await putRecord(page, 'daily', { date: isoAgo(i), weight: 80 });
    await page.reload({ waitUntil: 'networkidle' });
    await page.fill('#weight', '80.2');
    await page.click('#save');
    await page.waitForTimeout(400);
    const done = page.locator('#entry-done');
    return { ctx, page, done, text: ((await done.textContent()) || '').trim() };
  };

  let { ctx, page, done, text } = await run(3);
  (await done.isVisible()) && text && text !== 'записано'
    ? pass(`після 3 днів перерви тепле слово: «${text}»`) : fail(`після 3 днів перерви немає теплого слова: «${text}»`);
  /пропуск|зрив|перерв|пропуст|\d|!/i.test(text)
    ? fail(`у слові згадка про пропуск, число чи наказ: «${text}»`) : pass('у слові немає пропуску, чисел і наказів');
  const toast = ((await page.locator('#toast').textContent().catch(() => '')) || '').trim();
  toast && toast !== text ? fail(`сповіщення каже інше: «${toast}»`) : pass('сповіщення не дублює «записано»');
  const safe = await page.addStyleTag({ content: `:root { --safe-top: ${SAFE.top}px; --safe-bottom: ${SAFE.bottom}px; }` });
  const fs = await page.evaluate(() => {
    const navTop = document.getElementById('nav').getBoundingClientRect().top;
    const bottom = sel => document.querySelector(sel).getBoundingClientRect().bottom + window.scrollY;
    const row = document.querySelector('.entry__row').getBoundingClientRect();
    return { navTop, weight: bottom('#weight'), toggles: bottom('.toggles'), rowH: row.height };
  });
  fs.weight <= fs.navTop && fs.toggles <= fs.navTop
    ? pass('з теплим словом і безпечними зонами поле ваги й перемикачі над навігацією')
    : fail(`тепле слово зсунуло поле чи перемикачі: ${JSON.stringify(fs)}`);
  await page.screenshot({ path: join(shots, `${scheme}-warm-return.png`), fullPage: false });
  await safe.evaluate(el => el.remove());
  /* B-028: правка описки без перезапуску — сповіщення «записано», а не
     слово вдруге. Сповіщення спершу гасимо, щоб читати саме нове. */
  await page.evaluate(() => { const t = document.getElementById('toast'); t.textContent = ''; t.classList.remove('is-on'); });
  await page.fill('#weight', '80.3');
  await page.click('#save');
  await page.waitForTimeout(400);
  const toast2 = ((await page.locator('#toast').textContent().catch(() => '')) || '').trim();
  toast2 === 'записано'
    ? pass('правка без перезапуску — сповіщення «записано»')
    : fail(`правка без перезапуску повторює сповіщення: «${toast2}»`);
  /* правка описки того самого дня — слово лишається, але не з'являється вдруге після перезапуску */
  await page.reload({ waitUntil: 'networkidle' });
  ((await done.textContent()) || '').trim() === 'записано'
    ? pass('після перезапуску — звичайне «записано»') : fail('тепле слово повторюється після перезапуску');
  await page.fill('#weight', '80.4');
  await page.click('#save');
  await page.waitForTimeout(400);
  ((await done.textContent()) || '').trim() === 'записано'
    ? pass('повторне збереження того самого дня — без слова') : fail('слово повторюється того самого дня');
  await ctx.close();

  for (const n of [1, 2, 9]) {
    ({ ctx, done, text } = await run(n));
    text === 'записано' ? pass(`перерва ${n} дн. — звичайне «записано»`) : fail(`перерва ${n} дн.: «${text}»`);
    await ctx.close();
  }
}

/* Талія на графіку (B-031): кнопка є лише з даними, жир без зросту не
   з'являється, один обмір — «ще замало обмірів», довга перерва — тріщина,
   ріст не приглушений, дані зникли — графік ваги. Усі числа вигадані. */
async function checkWaistTrend(browser, url, scheme) {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, colorScheme: scheme });
  const page = await ctx.newPage();
  page.on('pageerror', e => fail(`помилка сторінки: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') fail(`помилка в консолі: ${m.text()}`); });
  await page.goto(url, { waitUntil: 'networkidle' });
  const go = async () => {
    await page.reload({ waitUntil: 'networkidle' });
    await page.click('#nav [data-screen="trend"]');
    await page.waitForTimeout(200);
  };
  const btn = m => page.locator(`#metric [data-metric="${m}"]`);
  const txt = async id => (await page.locator(`#${id}`).textContent()).trim();
  const ok = (cond, good, bad) => cond ? pass(good) : fail(bad);

  for (let i = 60; i >= 0; i--) await putRecord(page, 'daily', { date: isoAgo(i), weight: 80 });
  await go();
  ok(await isHidden(page.locator('#metric')), 'без обмірів перемикача графіка немає', 'перемикач видно без обмірів');

  await putRecord(page, 'weekly', { date: isoAgo(56), waist: 90 });
  await go();
  ok(!(await isHidden(btn('waist'))) && await isHidden(btn('fat')),
    'лише талія: кнопка «талія» є, «жир» немає', 'лише талія: кнопки перемикача не ті');
  await btn('waist').click();
  ok((await page.locator('#chart').textContent()).includes('ще замало обмірів'),
    'один обмір талії — «ще замало обмірів»', 'один обмір талії: немає «ще замало обмірів»');

  // перерва 28 днів, далі щотижня; талія росте: 90 → 92
  for (const [n, waist] of [[28, 91], [21, 91], [14, 92], [7, 92]]) await putRecord(page, 'weekly', { date: isoAgo(n), waist });
  await page.evaluate(async () => (await import('/js/db.js')).setProfile({ height: 180, sex: 'm' }));   // вигадане
  await putRecord(page, 'weekly', { date: isoAgo(7), neck: 38, waist: 92 });
  await go();
  const metrics = ['kg', 'fat', 'waist'];
  const boxes = [];
  for (const m of metrics) boxes.push(await btn(m).boundingBox());
  ok(boxes.every(b => b && b.x >= 0 && b.x + b.width <= 375 && Math.abs(b.y - boxes[0].y) < 1),
    'три кнопки вміщаються в один рядок 375 px', `три кнопки не вміщаються: ${JSON.stringify(boxes)}`);
  /* ціль дотику міряємо тим, що справді ловить дотик, а не рамкою тексту */
  const hits = await page.evaluate(() => [...document.querySelectorAll('#metric button')].map(b => {
    const r = b.getBoundingClientRect();
    const own = (x, y) => document.elementFromPoint(x, y) === b;
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    const run = (dx, dy) => { let n = 0; while (n < 200 && own(cx + dx * n, cy + dy * n)) n += .5; return n; };
    return { w: run(1, 0) + run(-1, 0), h: run(0, 1) + run(0, -1) };
  }));
  ok(hits.length === 3 && hits.every(h => h.w >= 44 && h.h >= 44),
    'ціль дотику кожної кнопки ≥ 44 px', `замала ціль дотику: ${JSON.stringify(hits)}`);

  await btn('waist').click();
  ok(await btn('waist').getAttribute('aria-selected') === 'true' && await btn('kg').getAttribute('aria-selected') === 'false',
    '«талія» позначена обраною', '«талія» не позначена обраною');
  await page.click('#ranges [data-range="0"]');
  const all = await page.locator('#chart .chart__raw--enso').count();
  const gaps = await page.locator('#chart .chart__trend--gap').count();
  ok(all === 5 && gaps === 1, 'усі обміри талії на графіку, довга перерва — одна тріщина', `точок ${all}, тріщин ${gaps}`);
  const [start, now, total, rate] = [await txt('k-start'), await txt('k-now'), await txt('k-total'), await txt('k-rate')];
  ok(start.startsWith('90.0 см · ') && /^9\d\.\d см$/.test(now) && /^\+\d\.\d см$/.test(total) && /^\+\d\.\d см \/ міс$/.test(rate),
    `рядки талії в сантиметрах: ${now}, ${total}, ${rate}`, `рядки талії: «${start}», «${now}», «${total}», «${rate}»`);
  ok(await page.locator('#k-total').getAttribute('class') === 'kv__v' && await page.locator('#k-rate').getAttribute('class') === 'kv__v'
     && await isHidden(page.locator('#rate-note')),
    'ріст талії без кольору й без попередження', 'ріст талії виділено');
  const box = await page.locator('#chart').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const probe = await page.locator('.chart__probe .chart__tick').textContent().catch(() => '');
  ok(/ · 91\.0 см · тренд 9\d\.\d см$/.test(probe), `тап по графіку талії: ${probe}`, `підказка по тапу: «${probe}»`);
  await page.waitForTimeout(1000);                       // лінія домальовується .9 с
  await page.screenshot({ path: join(shots, `${scheme}-trend-waist.png`), fullPage: true });
  await page.click('#ranges [data-range="30"]');
  const month = await page.locator('#chart .chart__raw--enso').count();
  ok(month === 5, '30 днів: чотири обміри у вікні й один, з якого заходить лінія', `30 днів: точок ${month}`);

  await btn('fat').click();
  ok((await txt('k-now')).endsWith('%'), '«жир» поруч із «талією» показує відсоток', '«жир» не показує відсоток');

  // талію стерто всюди, поки обрана «талія»: графік ваги, перемикача немає
  await btn('waist').click();
  await page.evaluate(async () => {
    const db = await import('/js/db.js');
    for (const r of await db.weekly.all()) await db.weekly.put({ ...r, waist: null });
  });
  await page.click('#nav [data-screen="log"]');
  await page.locator('#m-neck').fill('38');
  await page.locator('#m-neck').blur();                // справжній ввід перечитує обміри з бази
  await page.waitForTimeout(300);
  await page.click('#nav [data-screen="trend"]');
  ok(await isHidden(page.locator('#metric')) && (await txt('k-now')).endsWith(' кг')
     && await btn('kg').getAttribute('aria-selected') === 'true',
    'талія зникла — показується вага', `після зникнення талії: «${await txt('k-now')}»`);
  await ctx.close();
}

async function waitForServer(url, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error(`сервер не піднявся: ${url}`);
}

const failures = [];
const fail = msg => { failures.push(msg); console.log(`  ✗ ${msg}`); };
const pass = msg => console.log(`  ✓ ${msg}`);

const port = await freePort();
const server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '--directory', ROOT],
  { stdio: 'ignore' });
const url = `http://localhost:${port}/`;
const shots = mkdtempSync(join(tmpdir(), 'hakari-smoke-'));
let browser;

try {
  await waitForServer(url);
  browser = await chromium.launch();

  for (const scheme of ['light', 'dark']) {
    console.log(`\nтема: ${scheme}`);
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, colorScheme: scheme });
    const page = await ctx.newPage();
    page.on('pageerror', e => fail(`помилка сторінки: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error') fail(`помилка в консолі: ${m.text()}`); });

    await page.goto(url, { waitUntil: 'networkidle' });

    for (const s of SCREENS) {
      await page.click(`#nav [data-screen="${s}"]`);
      await page.waitForTimeout(400);
      const active = await page.locator(`#s-${s}.is-active`).count();
      active ? pass(`екран ${s} відкривається`) : fail(`екран ${s} не став активним`);
      await page.screenshot({ path: join(shots, `${scheme}-${s}.png`), fullPage: true });
    }

    if (scheme === 'light') {
      await page.click('#nav [data-screen="today"]');
      await page.fill('#weight', TEST_WEIGHT);
      await page.click('#save');
      await page.waitForTimeout(500);

      const stored = await page.evaluate(() => new Promise((ok, no) => {
        const req = indexedDB.open('hakari');
        req.onerror = () => no(req.error);
        req.onsuccess = () => {
          const all = req.result.transaction('daily').objectStore('daily').getAll();
          all.onsuccess = () => ok(all.result);
          all.onerror = () => no(all.error);
        };
      }));
      const d = new Date();
      const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const rec = stored.find(r => r.date === today);
      rec && rec.weight === Number(TEST_WEIGHT)
        ? pass('зважування лягло в IndexedDB під сьогоднішньою локальною датою')
        : fail(`запису за ${today} з вагою ${TEST_WEIGHT} немає: ${JSON.stringify(stored)}`);

      const value = await page.inputValue('#weight');
      value === '' ? pass('поле ваги після збереження порожнє') : fail(`у полі ваги лишилось «${value}»`);
      const done = await page.locator('#entry-done').isVisible();
      done ? pass('поруч стоїть «записано»') : fail('«записано» не видно');
      await page.screenshot({ path: join(shots, 'light-today-saved.png'), fullPage: true });
    }
    await ctx.close();

    /* окремий контекст — чиста база, щоб сьогоднішнє зважування не закрило перерву */
    const ctx2 = await browser.newContext({ viewport: { width: 375, height: 812 }, colorScheme: scheme });
    const page2 = await ctx2.newPage();
    page2.on('pageerror', e => fail(`помилка сторінки: ${e.message}`));
    page2.on('console', m => { if (m.type() === 'error') fail(`помилка в консолі: ${m.text()}`); });
    await page2.goto(url, { waitUntil: 'networkidle' });
    await checkReturn(page2, scheme);

    /* у звичайний день (є сьогоднішнє зважування) речення немає */
    await putRecord(page2, 'daily', { date: isoAgo(0), weight: 80 });
    await page2.reload({ waitUntil: 'networkidle' });
    (await isHidden(page2.locator('#okaeri-why')))
      ? pass('у звичайний день речення немає') : fail('у звичайний день речення не сховане');
    (await isHidden(page2.locator('#okaeri-plan')))
      ? pass('у звичайний день плану «якщо-то» немає') : fail('у звичайний день план не схований');
    await ctx2.close();

    await checkMonth(browser, url, scheme);
    await checkBackup(browser, url, scheme);
    await checkFlat(browser, url, scheme);
    await checkPhase(browser, url, scheme);
    await checkPlateau(browser, url, scheme);
    await checkHoldBreak(browser, url, scheme);
    await checkGoal(browser, url, scheme);
    await checkAfterBreak(browser, url, scheme);
    await checkWarmReturn(browser, url, scheme);
    await checkWaistTrend(browser, url, scheme);
  }
} catch (e) {
  fail(`перевірка обірвалась: ${e.message}`);
} finally {
  await browser?.close();
  server.kill();
}

console.log(`\nзнімки: ${shots}`);
if (failures.length) {
  console.log(`\nНЕ ПРОЙШЛО: ${failures.length}`);
  process.exit(1);
}
console.log('\nусе пройшло');
