/* hakari — контраст кольорів з tokens.css (B-017, ops/PRACTICES.md 2.1)
 *
 * Запуск з кореня репозиторію:   node --test
 *
 * Читає css/tokens.css (світла й темна теми) і css/app.css. Рахує контраст
 * за WCAG 2.x (відносна яскравість sRGB):
 *   - текст — 4.5:1 до кожного фону, на якому він може стояти (--bg і
 *     --surface: розгорнутий рядок журналу й натиснутий перемикач мають
 *     тло --surface);
 *   - лінії графіка й рамки вибраного — 3:1 (WCAG 1.4.11).
 *
 * Сторож: кожен токен, що в app.css стоїть у `color:`, має бути або в
 * TEXT (перевіряється), або в EXEMPT з причиною. Новий колір тексту
 * повз тест не пройде.
 *
 * Без залежностей — тільки node:test і node:fs.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOKENS = readFileSync(join(ROOT, 'css/tokens.css'), 'utf8');
const APP = readFileSync(join(ROOT, 'css/app.css'), 'utf8');

const TEXT_MIN = 4.5;
const LINE_MIN = 3;

/* Токени тексту і фони, на яких вони стоять. */
const TEXT = {
  '--fg':       ['--bg', '--surface'],
  '--fg-dim':   ['--bg', '--surface'],
  '--accent':   ['--bg', '--surface'],
  '--shu':      ['--bg', '--surface'],   // «видалити» в розгорнутому рядку журналу — на --surface
  '--koke':     ['--bg', '--surface'],
  '--kin-text': ['--bg', '--surface'],
  '--bg':       ['--fg'],                // тост: текст кольору паперу на туші
};

/* Лінії, без яких не прочитати графік чи вибір. Золота лінія пропуску
   (--kin) тут свідомо не стоїть: за B-017 тріщини лишаються старим
   золотом, а воно у світлій темі ~2.7:1. Чи темнішати його до 3:1 —
   питання до власника (ops/QUESTIONS.md). */
const LINES = {
  '--ink-line': ['--bg', '--surface'],   // лінія тренду, рамка вибраного перемикача / фото
};

/* Свідомо не перевіряються — з причиною. */
const EXEMPT = {
  '--hairline': 'плейсхолдер «00.0» у полі ваги — привид формату, а не текст; поле підписане',
};

/* ---------- розбір tokens.css ---------- */

/** Правила верхнього рівня й усередині @media: [{ media, selector, body }]. */
function rules(css) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const walk = (src, media) => {
    let i = 0;
    while (i < src.length) {
      const open = src.indexOf('{', i);
      if (open < 0) break;
      const head = src.slice(i, open).trim();
      let depth = 1, j = open + 1;
      while (depth && j < src.length) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}') depth--;
        j++;
      }
      const body = src.slice(open + 1, j - 1);
      if (head.startsWith('@media')) walk(body, head);
      else out.push({ media: media ?? null, selector: head, body });
      i = j;
    }
  };
  walk(css, null);
  return out;
}

const decls = body => Object.fromEntries(
  [...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));

const allRules = rules(TOKENS);
const isRoot = s => s.split(',').some(p => p.trim() === ':root');
const light = Object.assign({}, ...allRules.filter(r => !r.media && isRoot(r.selector)).map(r => decls(r.body)));
const darkAttr = allRules.find(r => r.selector.includes('[data-theme="dark"]'));
const darkMedia = allRules.find(r => r.media?.includes('dark'));
const THEMES = {
  light,
  dark: { ...light, ...decls(darkAttr.body) },
};

/* ---------- колір і контраст ---------- */

function resolve(theme, name, seen = []) {
  const v = theme[name];
  assert.ok(v, `токена ${name} немає в tokens.css`);
  assert.ok(!seen.includes(name), `циклічний var(): ${[...seen, name].join(' → ')}`);
  const ref = v.match(/^var\((--[\w-]+)\)$/);
  return ref ? resolve(theme, ref[1], [...seen, name]) : v;
}

/** '#RRGGBB' | '#RGB' | 'rgba(r, g, b, a)' → [r, g, b, a], канали 0…255. */
export function parseColor(v) {
  let m = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (m) {
    const h = m[1].length === 3 ? [...m[1]].map(c => c + c).join('') : m[1];
    return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)).concat(1);
  }
  m = v.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  throw new Error(`не розібрати колір: ${v}`);
}

/** Напівпрозорий колір поверх непрозорого фону. */
const over = ([r, g, b, a], [R, G, B]) => [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a), 1];

const lum = ([r, g, b]) => {
  const c = [r, g, b].map(x => { x /= 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};

export function contrast(fg, bg) {
  const a = lum(fg), b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function pair(theme, fgName, bgName) {
  const bgPage = parseColor(resolve(theme, '--bg'));
  const bg = over(parseColor(resolve(theme, bgName)), bgPage);
  const fg = over(parseColor(resolve(theme, fgName)), bg);
  return contrast(fg, bg);
}

/* ---------- тести ---------- */

test('формула контрасту: чорне на білому 21:1, однакові кольори 1:1', () => {
  assert.equal(Math.round(contrast([0, 0, 0], [255, 255, 255]) * 100) / 100, 21);
  assert.equal(contrast([120, 120, 120], [120, 120, 120]), 1);
});

test('старе золото як текст у світлій темі не проходить — тест ловить саме його', () => {
  const r = contrast(parseColor('#B08D57'), parseColor('#F4F1EA'));
  assert.ok(r < TEXT_MIN, `старе золото дало ${r.toFixed(2)}`);
});

test('темна тема однакова в @media і в [data-theme="dark"]', () => {
  assert.ok(darkMedia && darkAttr, 'обидва блоки темної теми на місці');
  assert.deepEqual(decls(darkMedia.body), decls(darkAttr.body));
});

for (const [themeName, theme] of Object.entries(THEMES)) {
  for (const [fgName, bgs] of Object.entries(TEXT)) {
    for (const bgName of bgs) {
      test(`${themeName}: текст ${fgName} на ${bgName} ≥ ${TEXT_MIN}:1`, () => {
        const r = pair(theme, fgName, bgName);
        assert.ok(r >= TEXT_MIN, `${r.toFixed(2)}:1`);
      });
    }
  }
  for (const [fgName, bgs] of Object.entries(LINES)) {
    for (const bgName of bgs) {
      test(`${themeName}: лінія ${fgName} на ${bgName} ≥ ${LINE_MIN}:1`, () => {
        const r = pair(theme, fgName, bgName);
        assert.ok(r >= LINE_MIN, `${r.toFixed(2)}:1`);
      });
    }
  }
}

test('кожен колір тексту з app.css перевіряється або виключений з причиною', () => {
  const css = APP.replace(/\/\*[\s\S]*?\*\//g, '');
  const used = new Set([...css.matchAll(/(?:^|[\s;{])color:\s*var\((--[\w-]+)\)/g)].map(m => m[1]));
  const unknown = [...used].filter(t => !(t in TEXT) && !(t in EXEMPT));
  assert.deepEqual(unknown, [], `додай у TEXT або EXEMPT: ${unknown.join(', ')}`);
});

test('золото як текст — тільки через --kin-text', () => {
  const css = APP.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/(?:^|[\s;{])color:\s*var\(--kin\)/.test(css), 'у app.css лишився color: var(--kin)');
});
