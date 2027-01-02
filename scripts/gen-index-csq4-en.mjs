#!/usr/bin/env node
// Career Score 2026 Q4：評価表の文の英語（本人の画面だけ）を index.html に入れる。
//   node scripts/gen-index-csq4-en.mjs          … index.html の印のあいだを作り直す
//   node scripts/gen-index-csq4-en.mjs --check  … 作り直したものと今の index.html が 1 文字も違わないか（違えば 1 で終わる・CI）
//   node scripts/gen-index-csq4-en.mjs --stamp  … 日本語の印（ja）を今の評価表に合わせる（日本語が変わって、英語を見直したあとだけ）
// 英語は careerscore/cs-q4-en-v1.json（ここを直す）。日本語は careerscore/cs-q4-v1.json（Excel から・手で直さない）。
// 評価表・計算・関数 secure-state には触らない（英語は表示だけ・採点と保存は番号と点のまま）。
// 英語が抜けている・日本語が変わったのに英語を見直していない・同じ日本語に 2 つの英語がある、は止める。依存なし（Node だけ）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MASTER = 'careerscore/cs-q4-v1.json';
export const EN = 'careerscore/cs-q4-en-v1.json';
export const HTML = 'index.html';
export const BEGIN = '/* ==== FUNERGY_CSQ4_EN gen begin ==== */';
export const END = '/* ==== FUNERGY_CSQ4_EN gen end ==== */';
const JA = /[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/;

export const stampOf = (...a) => crypto.createHash('sha256').update(JSON.stringify(a)).digest('hex').slice(0, 12);
const read = (root, f) => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));

/* 評価表の中の、画面に出る日本語を 1 つの並びに：{ key, ja:[…], en:[…] }（key は印の名前） */
export function rows(master, en) {
  const out = [];
  const sk = Object.keys(master.scale).sort();
  out.push({ key: 'scale', ja: sk.map((k) => master.scale[k]), en: sk.map((k) => (en.scale || {})[k]) });
  const types = []; Object.values(master.systems.G.weights).forEach((w) => Object.keys(w).forEach((t) => { if (!types.includes(t)) types.push(t); }));
  types.forEach((t) => out.push({ key: 'type:' + t, ja: [t], en: [(en.types || {})[t]] }));
  for (const [s, sys] of Object.entries(master.systems)) {
    const x = (en.systems || {})[s] || {};
    let cats = sys.categories;
    if (!cats) { cats = []; sys.items.forEach((it) => { if (!cats.some((c) => c.key === it.cat)) cats.push({ key: it.cat, name: it.catName, short: it.catName }); }); }
    cats.forEach((c) => { const e = (x.categories || {})[c.key] || {}; out.push({ key: s + ':' + c.key, sys: s, cat: c.key, ja: [c.name, c.short], en: [e.name, e.short] }); });
    sys.items.concat(sys.quality || []).forEach((it) => { const e = (x.items || {})[it.id] || {}; out.push({ key: s + ':' + it.id, sys: s, item: it.id, ja: [it.name, it.desc || '', it.detail || ''], en: [e.name, e.desc, e.detail] }); });
  }
  return out;
}

export function problems(master, en) {
  const bad = [], seen = new Map(), known = new Set();
  if (en.basedOn !== master.version) bad.push('basedOn ' + en.basedOn + ' != ' + master.version);
  for (const r of rows(master, en)) {
    if (!r.key.startsWith('type:')) { known.add(r.key); if ((en.ja || {})[r.key] !== stampOf(...r.ja)) bad.push(r.key + ': the Japanese changed after the English was written (or no stamp); check the English, then run --stamp'); }
    r.ja.forEach((ja, i) => {
      const e = r.en[i];
      if (!ja) { if (e) bad.push(r.key + ': English without Japanese'); return; }
      if (typeof e !== 'string' || !e.trim()) { bad.push(r.key + ': no English for 「' + ja.slice(0, 30) + '」'); return; }
      if (JA.test(e)) bad.push(r.key + ': Japanese left in the English');
      if (ja.split('\n').length !== e.split('\n').length) bad.push(r.key + ': the number of lines differs');
      if (seen.has(ja) && seen.get(ja) !== e) bad.push(r.key + ': the same Japanese has two English texts');
      seen.set(ja, e);
    });
  }
  Object.keys(en.ja || {}).forEach((k) => { if (!known.has(k)) bad.push(k + ': a stamp for something the form does not have'); });
  for (const [s, x] of Object.entries(en.systems || {})) for (const [n, k] of [['categories', 'cat'], ['items', 'item']]) Object.keys(x[n] || {}).forEach((id) => { if (!known.has(s + ':' + id)) bad.push(s + ' ' + k + ' ' + id + ': not in the form'); });
  return bad;
}

/* 画面に入れる形：同じ日本語の英語は 1 回だけ（2 回目からは 0＝前に出た英語を使う。全部 0 の項目は入れない） */
export function compact(master, en) {
  const seen = new Set(), o = { version: en.version, basedOn: en.basedOn, scale: en.scale, types: en.types, systems: {} };
  for (const r of rows(master, en)) {
    const a = r.ja.map((ja, i) => { if (!ja || seen.has(ja)) return 0; seen.add(ja); return r.en[i]; });
    if (!r.sys) continue;
    while (a.length && a[a.length - 1] === 0) a.pop();
    const x = o.systems[r.sys] || (o.systems[r.sys] = { cats: {}, items: {} });
    if (a.length) x[r.cat ? 'cats' : 'items'][r.cat || r.item] = a;
  }
  return o;
}

export function block(root = ROOT) {
  const master = read(root, MASTER), en = read(root, EN), bad = problems(master, en);
  if (bad.length) throw new Error(EN + ':\n  ' + bad.slice(0, 20).join('\n  ') + (bad.length > 20 ? '\n  … ' + bad.length : ''));
  return BEGIN + '\n'
    + '// 自動で作った部分。手で直さない（' + EN + ' を直して `node scripts/gen-index-csq4-en.mjs` を流す）。評価表の文の英語（本人の画面だけ）。0＝前に出た同じ日本語の英語\n'
    + 'window.FUNERGY_CSQ4_EN = ' + JSON.stringify(compact(master, en)).replace(/<\//g, '<\\/') + ';\n'
    + END;
}

export function gen(root = ROOT) {
  const html = fs.readFileSync(path.join(root, HTML), 'utf8');
  const a = html.indexOf(BEGIN), b = html.indexOf(END);
  if (a < 0 || b < a || html.indexOf(BEGIN, a + 1) >= 0 || html.indexOf(END, b + 1) >= 0) throw new Error(HTML + ': the CSQ4_EN markers must appear once each, in order');
  return html.slice(0, a) + block(root) + html.slice(b + END.length);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = path.join(ROOT, HTML);
  if (process.argv.includes('--stamp')) {
    const en = read(ROOT, EN); en.ja = {};
    rows(read(ROOT, MASTER), en).forEach((r) => { if (!r.key.startsWith('type:')) en.ja[r.key] = stampOf(...r.ja); });
    fs.writeFileSync(path.join(ROOT, EN), JSON.stringify(en, null, 1) + '\n');
    console.log('stamped ' + Object.keys(en.ja).length + ' entries in ' + EN);
  } else if (process.argv.includes('--check')) {
    if (fs.readFileSync(file, 'utf8') !== gen()) { console.error(HTML + ': the CSQ4_EN block is out of date: run node scripts/gen-index-csq4-en.mjs'); process.exit(1); }
    console.log(HTML + ': the CSQ4_EN block is up to date');
  } else {
    fs.writeFileSync(file, gen());
    console.log('wrote the CSQ4_EN block in ' + HTML + ' (' + block().length + ' chars)');
  }
}
