// v1255（Moto さん 12/5「Tip管理 ＞ 配分表｜全員の氏名と配分額を確認できるようにする」）：配分表の箱の高さ・ホイール・止める行・表の形。
// 合成の値だけ・本番に接続しない。index.html の関数を VM で動かすか、形を確かめる。実画面は tests/e2e-tip/tip-table-v1255.mjs（Chromium）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const HTML = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const SW = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
function fnSrc(name) {
  const i = HTML.indexOf('function ' + name + '(');
  assert.ok(i >= 0, name + ' がある');
  const j = HTML.indexOf('{', i);
  let depth = 0;
  for (let k = j; k < HTML.length; k++) { const ch = HTML[k]; if (ch === '{') depth++; else if (ch === '}') { depth--; if (depth === 0) return HTML.slice(i, k + 1); } }
  throw new Error('関数の終わりが無い：' + name);
}
const FNS = ['u11TipZoom', 'u11TipStk', 'u11TipShort', 'u11TipFit', 'u11TipWheel', 'u11TipStick'];

/* 画面の代わり：zoom（PC の 1.1）・上のバーの高さ（--stk）・ページのスクロール */
function screen({ innerHeight = 900, zoom = 1, stk = '52px', scrollHeight = 3000, scrollY = 0 } = {}) {
  const scrolled = [];
  const se = { scrollTop: scrollY, scrollHeight };
  const c = { Math, Number, String, Object, Array, parseFloat, isNaN,
    window: { innerHeight, scrollY, pageYOffset: scrollY, scrollBy: (x, y) => scrolled.push(y) },
    document: { body: { currentCSSZoom: zoom }, documentElement: se, scrollingElement: se, getElementById: id => (id === 'app-shell' ? {} : null), querySelector: () => null },
    getComputedStyle: () => ({ getPropertyValue: k => (k === '--stk' ? stk : '') }), scrolled };
  vm.createContext(c);
  vm.runInContext(FNS.map(fnSrc).join('\n'), c);
  return c;
}
const box = (top, bottom, zoom = 1) => ({ currentCSSZoom: zoom, style: {}, scrollTop: 0, getBoundingClientRect: () => ({ top, bottom, height: bottom - top }), addEventListener(type) { this.listeners = (this.listeners || []).concat(type); } });

test('版：ページと SW が同じ（1255 以上）', () => {
  const a = +(HTML.match(/const APP_VERSION = '(\d+)'/) || [])[1], s = +(SW.match(/const SW_BUILD = '(\d+)'/) || [])[1];
  assert.ok(a >= 1255, 'APP_VERSION ' + a);
  assert.equal(a, s);
});

test('縦が短い画面（横向きのスマホ）は 1 日ずつの表・ふつうの PC は期間の表', () => {
  assert.equal(screen({ innerHeight: 390, stk: '100px' }).window && vm.runInContext('u11TipShort()', screen({ innerHeight: 390, stk: '100px' })), true, '844×390：390−100＝290 < 380');
  assert.equal(vm.runInContext('u11TipShort()', screen({ innerHeight: 720, zoom: 1.1 })), false, '1280×720（zoom 1.1）：720/1.1−52 ≒ 602');
  assert.equal(vm.runInContext('u11TipShort()', screen({ innerHeight: 900, zoom: 1.1 })), false);
  assert.equal(vm.runInContext('u11TipShort()', screen({ innerHeight: 470, zoom: 1.1 })), true, '470/1.1−52 ≒ 375');
  /* 描画の分かれ道：スマホ幅 または 縦が短い → 1 日ずつ（_u11TipDayHtml） */
  assert.match(HTML, /var _u11Sp = \(typeof u9Mode === 'function' && typeof u11TipDay === 'function' && \(u9Mode\(\) === 'sp' \|\| \(typeof u11TipShort === 'function' && u11TipShort\(\)\)\)\);/);
  assert.match(HTML, /if \(_u11Sp\) return html \+ _u11TipDayHtml\(\);/);
});

test('箱の高さ：見えている高さ（上のバーと表の下の分を引く・zoom を割り戻す）に合わせる', () => {
  /* 1280×720・zoom 1.1：表の下は 100px（zoom 後 110px）だけ残る */
  const c = screen({ innerHeight: 720, zoom: 1.1, scrollHeight: 1500 });
  const w = box(300, 1390, 1.1);   /* r.bottom＋scrollY＝1390 → 下に 110（zoom 前 100） */
  c.w = w; vm.runInContext('u11TipFit(w)', c);
  assert.equal(w.style.maxHeight, Math.floor(720 / 1.1 - 52 - 100 - 12) + 'px');
  assert.deepEqual(w.listeners, ['wheel'], 'ホイールを 1 回だけつなぐ');
  vm.runInContext('u11TipFit(w)', c);
  assert.deepEqual(w.listeners, ['wheel'], '2 回目はつながない');
  /* 下が長いページでも 160px までしか引かない・小さすぎる画面でも 240px は残す */
  const c2 = screen({ innerHeight: 900, scrollHeight: 9000 }); const w2 = box(100, 600); c2.w = w2; vm.runInContext('u11TipFit(w)', c2);
  assert.equal(w2.style.maxHeight, (900 - 52 - 160 - 12) + 'px');
  const c3 = screen({ innerHeight: 300, scrollHeight: 400 }); const w3 = box(50, 350); c3.w = w3; vm.runInContext('u11TipFit(w)', c3);
  assert.equal(w3.style.maxHeight, '240px');
});

test('ホイール：箱の下がまだ画面の外なら、先にページを動かして箱を画面に入れる（「止まったように見える」を防ぐ）', () => {
  const ev = (w, deltaY, extra = {}) => { const e = { deltaY, deltaX: 0, deltaMode: 0, ctrlKey: false, shiftKey: false, currentTarget: w, prevented: false, preventDefault() { this.prevented = true; }, ...extra }; return e; };
  /* 下向き：箱の下 1100 > 画面 900 → ページを最大 200 だけ動かす */
  let c = screen({ innerHeight: 900, scrollHeight: 3000, scrollY: 0 }); let w = box(200, 1100); c.e = ev(w, 120); vm.runInContext('u11TipWheel(e)', c);
  assert.equal(c.e.prevented, true); assert.deepEqual(c.scrolled, [120]);
  c = screen({ innerHeight: 900, scrollHeight: 3000 }); w = box(200, 950); c.e = ev(w, 120); vm.runInContext('u11TipWheel(e)', c);
  assert.deepEqual(c.scrolled, [50], '箱の下が画面の下にそろうまで');
  /* 下向き：箱が画面に入っていれば何もしない（箱の中が動く） */
  c = screen({ innerHeight: 900, scrollHeight: 3000 }); w = box(200, 880); c.e = ev(w, 120); vm.runInContext('u11TipWheel(e)', c);
  assert.equal(c.e.prevented, false); assert.deepEqual(c.scrolled, []);
  /* 上向き：箱の中がいちばん上で、箱の上がバーの下に隠れているときだけページを戻す */
  c = screen({ innerHeight: 900, scrollHeight: 3000, scrollY: 400 }); w = box(-100, 800); c.e = ev(w, -120); vm.runInContext('u11TipWheel(e)', c);
  assert.equal(c.e.prevented, true); assert.deepEqual(c.scrolled, [-120]);
  c = screen({ innerHeight: 900, scrollHeight: 3000, scrollY: 400 }); w = box(-100, 800); w.scrollTop = 30; c.e = ev(w, -120); vm.runInContext('u11TipWheel(e)', c);
  assert.equal(c.e.prevented, false, '箱の中がまだ上に戻れるときは箱の中');
  /* 横・Shift・ピンチ（ctrl）はさわらない */
  for (const x of [{ deltaX: 200 }, { shiftKey: true }, { ctrlKey: true }]) {
    c = screen({ innerHeight: 900, scrollHeight: 3000 }); w = box(200, 1100); c.e = ev(w, 120, x); vm.runInContext('u11TipWheel(e)', c);
    assert.equal(c.e.prevented, false, JSON.stringify(x));
  }
});

/* 止める行：見出しの 2 行（日付・L/D）は止める。①〜④ は箱の高さの 4 割に収まるときだけ。zoom を割り戻して、すき間を作らない */
function table(rowH, zoom, wrapH) {
  const cells = [];
  const mkRow = (i, head) => { const tds = [0, 1, 2].map(k => { const td = { style: k === 0 ? { left: '0', position: 'sticky' } : { left: '' }, classList: { contains: cl => cl === 'u11-tot' && k === 2 } }; cells.push({ row: i, k, td }); return td; });
    return { parentNode: { tagName: head ? 'THEAD' : 'TBODY' }, querySelectorAll: () => tds, getBoundingClientRect: () => ({ top: 100 + rowH.slice(0, i).reduce((a, b) => a + b, 0) * zoom, bottom: 100 + rowH.slice(0, i + 1).reduce((a, b) => a + b, 0) * zoom }) }; };
  const rows = rowH.map((h, i) => mkRow(i, i < 2));
  const attrs = {};
  const wrap = { clientHeight: wrapH, style: {}, currentCSSZoom: zoom, getBoundingClientRect: () => ({ top: 100, bottom: 100 + wrapH * zoom, height: wrapH * zoom }), addEventListener() {} };
  const tb = { currentCSSZoom: zoom, offsetHeight: 1, querySelectorAll: () => rows, closest: () => wrap, setAttribute: (k, v) => { attrs[k] = v; } };
  return { tb, rows, cells, attrs };
}
test('止める行：低い箱は見出しの 2 行だけ・高い箱は ①〜④ も・行の上の位置は zoom を割り戻す', () => {
  for (const [wrapH, want] of [[300, 'head'], [900, 'all']]) {
    const T = table([22.4, 18.2, 30, 30, 30, 30], 1.1, wrapH);
    const c = screen({ innerHeight: 900, zoom: 1.1 }); c.document.querySelector = () => T.tb; vm.runInContext('u11TipStick()', c);
    assert.equal(T.attrs['data-u11stick'], want, '箱 ' + wrapH);
    const top = r => T.cells.find(x => x.row === r && x.k === 1).td.style.top;
    assert.equal(top(0), '0px');
    assert.equal(top(1), (22.4 - 0.5).toFixed(1).replace(/\.0$/, '') + 'px', '2 行目は 1 行目のすぐ下（zoom 前の値・0.5px 重ねる）');
    if (want === 'all') assert.equal(parseFloat(top(5)), 22.4 + 18.2 + 30 * 3 - 0.5);
    else { assert.equal(top(2), '', '①〜④ は止めない'); assert.equal(T.cells.find(x => x.row === 2 && x.k === 0).td.style.position, 'sticky', '名前の列（左）の横の止めは消さない'); assert.equal(T.cells.find(x => x.row === 2 && x.k === 1).td.style.position, '', '日の欄は止めない'); }
    /* 合計の列（右）は横に止める＝見出しの段は 4・本文は 2 */
    assert.equal(T.cells.find(x => x.row === 0 && x.k === 2).td.style.zIndex, '4');
  }
});

test('表の形：名前は折り返す・期間の合計の列は右に止める・各行に名前の印・配分合計の印', () => {
  assert.match(HTML, /\.u11-tipm td\.u11-tnm \{ white-space:normal; overflow-wrap:anywhere; min-width:13em; max-width:18em; \}/);
  assert.match(HTML, /\.u11-tipm \.u11-tot \{ position:sticky; right:0;/);
  assert.match(HTML, /<tr data-u11nm="\$\{escapeHtml\(nm\)\}"><td class="u11-tnm"/);
  assert.match(HTML, /<tr class="u11-sum" style="border-top:2px solid var\(--border\);font-weight:700"><td style="\$\{stick\}">/);
  assert.match(HTML, /h \+= '<tr data-u11nm="' \+ escapeHtml\(nm\) \+ '"><td style="' \+ sk \+ '">'/, '1 日ずつの表も名前の印');
  assert.match(HTML, /h \+= '<tr class="u11-sum" style="border-top:2px solid var\(--border\);font-weight:700"><td style="' \+ sk \+ '">' \+ t\('配分合計'/);
  /* 取得・計算は変えていない：期間の表は今までどおり tipPeriodMatrix の名前を全部回す（件数の上限なし） */
  const src = fnSrc('tipPeriodMatrix');
  assert.doesNotMatch(src, /slice\(|\.length\s*>\s*\d|limit/i);
  assert.match(fnSrc('renderTipPeriodMatrix'), /M\.names\.forEach\(function\(nm\)\{/);
});
