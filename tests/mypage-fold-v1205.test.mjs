// v1205（UI案98・段階 4・Moto さんの答え 6A）：スマホ（1 列）のマイページの 成長・会社から・自分の設定 は見出しだけ（押すと開く・
// 開いたかはこの端末だけが覚える）。本物の関数を index.html から切り出して VM で動かす。v1281：段は 5 つ（「今日やること」は廃止）。
// 合成データだけ。仕様：docs/UNIFIED_UI_V1191_JA.md の 27c。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SRC = fs.readFileSync(process.env.FUNERGY_INDEX || new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const BLK = SRC.slice(SRC.indexOf('/* ===== v1203（UI案98・段階 4'), SRC.indexOf('function renderMypage() {'));
const ESC = SRC.slice(SRC.indexOf('function escapeHtml(s){'), SRC.indexOf('\n', SRC.indexOf('function escapeHtml(s){')));

function fakeLS(init = {}) { const m = new Map(Object.entries(init)); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), _m: m }; }
function blk({ pc = false, ls = fakeLS() } = {}) {
  const els = {}, btns = {};
  const ctx = {
    console, Math, JSON, Object, Array, String, Number, Date, curLang: 'ja', t: (ja, en) => (ctx.curLang === 'en' ? en : ja),
    empSmIsPc: () => pc, uiPcWatch1177: () => {}, localStorage: ls,
    document: {
      getElementById: id => els[id] || null,
      querySelector: sel => { let m = /data-mps="(\d+)"\] \.mp-fold/.exec(sel); if (m) return btns[m[1]] || null; m = /data-mps="(\d+)"/.exec(sel); return m ? (els['sec' + m[1]] || null) : null; },
    },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(ESC + '\n' + BLK, ctx);
  const mk = sec => { const attrs = {}; els['mp-secb-' + sec] = { hidden: true }; btns[sec] = { setAttribute: (k, v) => { attrs[k] = v; }, attrs }; els['sec' + sec] = { scrolled: 0, scrollIntoView() { this.scrolled++; } }; };
  return { ctx, els, btns, ls, mk };
}
const S = (s, o) => '<!--MPS:' + s + ':' + o + '-->', card = n => '<div class="card">' + n + '</div>';
const BODY = '<div class="mypage-header"></div>' + S(2, 10) + card('req') + S(3, 10) + card('work') + S(4, 10) + card('grow') + S(5, 10) + card('co') + S(6, 10) + card('pin');

test('phone: 申請・仕事 stay open; 成長・会社から・自分の設定 are a heading button (aria-expanded, aria-controls) over a hidden body; PC never folds', () => {
  const { ctx } = blk();
  const h = ctx.mpSecLayout(BODY);
  for (const n of [2, 3]) assert.match(h, new RegExp('<section class="mp-sec" data-mps="' + n + '"><h2 class="mp-sech"><span class="mp-secn">'));
  for (const n of [4, 5, 6]) {
    assert.match(h, new RegExp('<section class="mp-sec mp-sec-f" data-mps="' + n + '"><h2 class="mp-sech"><button type="button" class="mp-fold" aria-expanded="false" aria-controls="mp-secb-' + n + '" onclick="mpFoldToggle\\(' + n + '\\)">'));
    assert.match(h, new RegExp('<div class="mp-secb" id="mp-secb-' + n + '" hidden>'));
  }
  assert.match(h, /<div class="mp-secb" id="mp-secb-4" hidden><div class="card">grow<\/div><\/div>/, 'the cards are there (only hidden)');
  const pc = blk({ pc: true }).ctx.mpSecLayout(BODY);
  assert.doesNotMatch(pc, /mp-fold|mp-secb|hidden/);
  // 英語
  ctx.curLang = 'en'; assert.match(ctx.mpSecLayout(BODY), /<span class="mp-secn">③<\/span>Growth<i class="ti ti-chevron-down mp-fold-i"><\/i><\/button>/);
});

test('open / close is kept on this device only (localStorage mp_open_v1205); a section opened before is drawn open', () => {
  const a = blk();
  a.mk(4); a.mk(5);
  a.ctx.mpFoldToggle(4);
  assert.equal(a.els['mp-secb-4'].hidden, false); assert.equal(a.btns[4].attrs['aria-expanded'], 'true');
  assert.deepEqual(JSON.parse(a.ls.getItem('mp_open_v1205')), { 4: 1 });
  assert.match(a.ctx.mpSecLayout(BODY), /aria-expanded="true" aria-controls="mp-secb-4"[\s\S]*<div class="mp-secb" id="mp-secb-4">/, 'drawn open next time');
  a.ctx.mpFoldToggle(4);
  assert.equal(a.els['mp-secb-4'].hidden, true); assert.equal(a.btns[4].attrs['aria-expanded'], 'false');
  assert.deepEqual(JSON.parse(a.ls.getItem('mp_open_v1205')), {});
  // 壊れた値・使えない localStorage でも描ける（閉じたまま）
  const b = blk({ ls: fakeLS({ mp_open_v1205: '{bad' }) });
  assert.match(b.ctx.mpSecLayout(BODY), /id="mp-secb-4" hidden/);
  const c = blk({ ls: { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } } });
  c.mk(6); c.ctx.mpFoldToggle(6); assert.equal(c.els['mp-secb-6'].hidden, false, 'still opens on screen');
  // 同期の仕組み（ls / lsSet）は使わない＝この端末だけ
  assert.doesNotMatch(BLK.slice(BLK.indexOf('var MP_FOLD_KEY'), BLK.indexOf('/* 自分の休暇の記録')), /lsSet\(|\bls\(/);
});
