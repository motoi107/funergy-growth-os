// v1242：KPI設定を会議タブの「達成状況カード」と「KPIの推移」の正にする。Google の口コミもほかの KPI と同じ形
// （月の平均★＝Business Profile の自動、無ければ KPI設定の手入力 gAvg。Places は保存できないので実績に使わない）。Moto さん 11/30。
// 合成データだけ（本番の数は使わない）。
// v1256：Google の実績は k2GoogleAct（KPI設定・カード・表で同じ）に移ったので、その関数も VM に入れる（確かめることは同じ）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(process.env.INDEX || new URL('../index.html', import.meta.url), 'utf8');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
function fnSrc(name) {
  const i = html.indexOf('function ' + name + '(');
  assert.ok(i >= 0, name);
  let d = 0, k = html.indexOf('{', i);
  for (; k < html.length; k++) { if (html[k] === '{') d++; else if (html[k] === '}') { d--; if (!d) break; } }
  return html.slice(i, k + 1);
}
function line(prefix, end = '\n') { const i = html.indexOf(prefix); assert.ok(i >= 0, prefix); return html.slice(i, html.indexOf(end, i) + end.length); }

// 合成の店の数（月ごと）。fc・labor は アプリの速報の率。
function stats(ym) {
  const m = Number(ym.slice(5));
  return { sales: 100000 + m * 1000, budget: 120000, guests: 4000, ppa: 25, opDays: 30, guestBudget: null, ppaBudget: null,
    repeatRate: null, repeatTgt: null, drinkRate: null, drinkTgt: null, fcRate: 31.5, laborRate: 38.2,
    fcBudgetRate: 30, laborBudgetRate: 35, misoRate: null, misoTgt: null, ikuraRate: null, ikuraTgt: null };
}
// v1184：会議の年間の表の行は KPI設定でその月に「使う」の KPI だけ（KPI設定の並び）。on は使う KPI の K2 のキー
const ON_DEFAULT = ['sales', 'guests', 'ppa', 'foodCost', 'laborPct'];
function load({ seed = {}, pub = {}, now = '2026-11-15', on = ON_DEFAULT, onFn = null, gm = () => null, man = () => ({}), tgt = () => null } = {}) {
  const calls = [];
  const store = { pl_public: pub };
  const ctx = {
    console, JSON, Math, Object, Array, String, Number, RegExp, Date,
    t: (ja) => ja, escapeHtml: s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    fmtK: v => '$' + Math.round(v), ls: (k, d) => (k in store ? JSON.parse(JSON.stringify(store[k])) : d),
    guestCountType: () => 'guest', qbCanEdit: () => false, getKgiEdits: () => ({}),
    keyKpiStats: (stores, days) => { const ym = days[0].date.slice(0, 7); calls.push(ym); return stats(ym); },
    daysOfYm: ym => [{ date: ym + '-01' }],
    bizNow: () => new Date(now + 'T12:00:00'),
    k2ExplicitTarget: tgt, grMonthOf: gm, getKpiManual: man, k2Period: ym => ym, _k2Num: v => (v === '' || v == null || !isFinite(Number(v))) ? null : Number(v),
    _plPrevYear: () => null,
    curYm: () => now.slice(0, 7), k2On: (sid, ym, key) => onFn ? onFn(sid, ym, key) : on.includes(key), k2GuestLabel: () => '客数', curLang: 'ja', k2Hpd: v => String(v),
    storeDrinkSales: () => ({ hasCfg: false, total: 0, drink: 0 }), k2HoursDaysM: () => ({ openDays: 0, avg: null }),
  };
  vm.createContext(ctx);
  vm.runInContext([line('var MEET_KPI_DEF', '\n];'), line('var MEETING_KGI_SEED_UNTIL'), line('var K2_DEFS = [', '\n];'), line('var MEET_K2 = {', '};\n'), line('var MEET_K2R = '), line('var MEET_ZERO_OK = {', '};\n'), fnSrc('_meetHasAct'), fnSrc('k2Def'), fnSrc('k2Label'), fnSrc('k2YmLabel'), 'var MEETING_KGI_SEED = ' + JSON.stringify(seed) + ';',
    ...['_ymToOffset', '_meetKpiDef', 'getMeetThreshold', '_meetPtGap', '_meetStatus', '_meetStatColor', '_meetStatTint', '_meetDiffStr',
      '_meetIsConfirmed', '_meetPlProv', '_meetConfirmSrc', '_meetConfirmBadge', '_meetPlKpi', '_meetConfirmState', '_meetApplyPl', 'k2GoogleAct', '_meetYearMatrix'].map(fnSrc)].join('\n'), ctx);
  return Object.assign(ctx, { calls });
}
function rowsOf(h) {
  // 表の各行の最初のセル（KPI 名・目標・実績・速報）と、その行のセル
  // v1256（12/5）：Google の自動の月の「自動」の印は値ではないので外して比べる
  return [...h.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => [...m[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map(c => c[1].replace(/<sup data-meet-auto[^>]*>[\s\S]*?<\/sup>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()));
}
const kpiNames = h => rowsOf(h).map(r => r[0]).filter(x => /目標$/.test(x)).map(x => x.replace(/目標$/, '').trim());
const PUB = { '2026-09': { F06: { sales: 20000, cogs: 6000, payroll: 9000 } }, '2026-10': { F06: { sales: 60000, cogs: 18000, payroll: 21000, prov: 1 } } };


const ON_G = [...ON_DEFAULT, 'reviewScore'];
const yr = (c, sid, sel = '2026-11') => c._meetYearMatrix({ id: sid, name: sid }, 2026, sel);
// 年間の表は「<KPI> 目標」の行のすぐ下に「実績」の行。Google の実績の行を返す（無ければ null）
const gRow = h => { const rs = rowsOf(h), i = rs.findIndex(r => /^Googleレビュー 目標$/.test(r[0])); return i >= 0 ? rs[i + 1] : null; };

test('v1242：会議の店舗カードは Google も KPI設定の行と同じタイルにする（別のカードは出さない）', () => {
  const card = fnSrc('_meetStoreCard'), rev = fnSrc('renderMeetingReview');
  assert.match(card, /var _tiles=rows\.filter\(function\(it\)\{ return !it\.isSales; \}\);/);
  assert.doesNotMatch(card, /it\.key!==['"]google['"]/);
  assert.doesNotMatch(rev, /_meetGoogleCard\(/, 'Google の別のカードを描かない');
  assert.doesNotMatch(rev, /grFetchPlaces|places_get|gr_places/, '会議タブを開いても Places を呼ばない');
  const v = Number((/const APP_VERSION = '(\d+)';/.exec(html) || [])[1]), w = Number((/const SW_BUILD = '(\d+)';/.exec(sw) || [])[1]);
  assert.ok(v >= 1242); assert.equal(v, w);
});

test('v1242：Google は KPI設定で ON の月だけ年間の表に出る（OFF で消え、ON に戻すと前の値がまた出る）', () => {
  const man = (sid, ym) => ({ '2026-08': { gAvg: '4.4' }, '2026-09': { gAvg: '4.6' } }[ym] || {});
  const on = load({ on: ON_G, man });
  const r1 = gRow(yr(on, 'F01')); assert.ok(r1, 'ON で行がある');
  assert.ok(r1.includes('4.4') && r1.includes('4.6'), JSON.stringify(r1));
  const off = load({ on: ON_DEFAULT, man });
  assert.equal(gRow(yr(off, 'F01')), null, 'OFF で行が無い');
  assert.ok(!kpiNames(yr(off, 'F01')).includes('Googleレビュー'));
  const back = load({ on: ON_G, man });                                   // OFF → ON（データは消していない）
  assert.deepEqual(gRow(yr(back, 'F01')), r1);
});

test('v1242：店 A は ON・店 B は OFF なら A だけに出る', () => {
  const c = load({ onFn: (sid, ym, key) => key !== 'reviewScore' || sid === 'F01', man: () => ({ gAvg: '4.5' }) });
  assert.ok(gRow(yr(c, 'F01')));
  assert.equal(gRow(yr(c, 'F02')), null);
});

test('v1242：過去の月はその月の値だけ（今の値を前の月に写さない）・データが無い月は「—」', () => {
  const gm = (sid, ym) => ym === '2026-10' ? { avg: 4.8, n: 12 } : null;   // Business Profile はその月だけ
  const man = (sid, ym) => ym === '2026-09' ? { gAvg: '4.2' } : {};          // 手入力はその月だけ
  const r = gRow(yr(load({ on: ON_G, gm, man }), 'F01'));
  assert.ok(r, 'row');
  const cells = r.slice(1);
  assert.ok(cells.includes('4.8') && cells.includes('4.2'), JSON.stringify(r));
  assert.equal(cells.filter(x => x === '4.8').length, 1, '10 月の値を前の月に写さない');
  assert.ok(cells.some(x => x === '—' || x === '-' || x === ''), 'データの無い月は空');
});

test('v1242：取れなかった月を 0 や 未達 にしない（実績 0 と無いを分ける）', () => {
  const r = gRow(yr(load({ on: ON_G, gm: () => null, man: () => ({}), tgt: (s, y, k) => k === 'reviewScore' ? 4.5 : null }), 'F01'));
  if (r) assert.ok(!r.slice(1).includes('0') && !r.slice(1).includes('0.0'), JSON.stringify(r));
});

test('v1242：向き（売上は高いほど良い・原価率と人件費率は低いほど良い・Google は高いほど良い）', () => {
  const c = load();
  const def = k => c._meetKpiDef(k);
  assert.equal(!!def('sales').lower, false);
  assert.equal(!!def('fc').lower || !!def('foodCost')?.lower, true);
  assert.equal(!!def('google').lower, false);
  assert.match(line('var K2_DEFS = [', '\n];'), /reviewScore/);
});
