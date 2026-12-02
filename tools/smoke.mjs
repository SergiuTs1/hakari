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

function freePort() {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
    s.on('error', fail);
  });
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
