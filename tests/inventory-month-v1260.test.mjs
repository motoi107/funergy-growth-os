// v1260（UI案113・Moto さん 12/7 12:48 HST）：棚卸しの対象月・25日からの入力・GM の前倒し。
// 本物の index.html の棚卸しの関数を VM で動かし、時計（ハワイ時間の日付）を変えて、画面の月と実際の保存先を照らす。合成データだけ。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(process.env.INDEX || new URL('../index.html', import.meta.url), 'utf8');
const A = html.indexOf('\n/* ============================================================\n   v1260（UI案113・Moto さん 12/7 12:48 HST');
const B = html.indexOf('\nfunction showInvHistory(');
assert.ok(A > 0 && B > A, 'the inventory block');
const BLOCK = html.slice(A, B);
function fnSrc(name) {
  let i = html.indexOf('\nfunction ' + name + '(');
  assert.ok(i >= 0, name); i++;
  let d = 0, k = html.indexOf('{', i);
  for (; k < html.length; k++) { if (html[k] === '{') d++; else if (html[k] === '}') { d--; if (!d) break; } }
  return html.slice(i, k + 1);
}
const EXP = ['setInvExpMonth', '_invExpYM', '_invNoPrice', '_invNoPriceSet', '_invItemHeadRow', '_invItemSideCell'].map(fnSrc).join('\n');
const ING = [{ code: 101, name: 'Beef', vendor: 'A', price: 10, qty: 0, unit: 'kg' }, { code: 102, name: 'Eggs', vendor: 'B', price: 3, qty: 0, unit: 'pc' }];

function load(o = {}) {
  const st = { ls: Object.assign({}, o.ls || {}), dev: Object.assign({}, o.dev || {}), writes: [], alerts: [], toasts: [], renders: 0, label: '', today: o.today || '2027-01-01', modal: '', ss: [] };
  const el = { innerHTML: '' };
  const ctx = {
    console, JSON, Math, Object, Array, String, Number, Date, isNaN, parseFloat, parseInt, Promise,
    ls: (k, d) => Object.prototype.hasOwnProperty.call(st.ls, k) ? JSON.parse(JSON.stringify(st.ls[k])) : d,
    lsSet: (k, v) => { st.ls[k] = JSON.parse(JSON.stringify(v)); st.writes.push(k); return true; },
    localStorage: { getItem: k => (k in st.dev ? st.dev[k] : null), setItem: (k, v) => { st.dev[k] = String(v); } },
    _lsStoreGet: k => (k in st.dev ? st.dev[k] : null), _lsWriteVerified: (k, v) => { st.dev[k] = String(v); return true; },
    bizToday: () => st.today, bizNow: () => new Date(st.today + 'T10:00:00'), bizYm: () => st.today.slice(0, 7), curYm: () => st.today.slice(0, 7),
    ymShift: (ym, d) => { const t = Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1 + d; return Math.floor(t / 12) + '-' + String(t % 12 + 1).padStart(2, '0'); },
    curLang: 'ja', t: (ja) => ja, escapeHtml: s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    getIngredients: () => ING, getStoreIngredients: () => [101, 102], STORES: [{ id: 'S1', name: 'Store A' }, { id: 'S2', name: 'Store B' }],
    isTotoyaStore: () => false, showToast: (m) => st.toasts.push(m), renderPage: () => { st.renders++; },
    document: { getElementById: id => (id === 'inv-autosave' ? { set innerHTML(v) { st.label = v; }, get innerHTML() { return st.label; } } : null) },
    curRole: o.role || 'sl', curRealRole: o.role || 'sl', curStoreLogin: !!o.tablet, curStore: 'S1', ROLE_CONFIG: { sl: { name: 'SL' }, gm: { name: 'GM' }, ceo: { name: 'CEO' } },
    nowJP: () => st.today.replace(/-/g, '/') + ' 10:00', todayJP: () => st.today.replace(/-/g, '/'), fmtJP: () => st.today.replace(/-/g, '/'), parseJaDate: () => null,
    setInvHist: (id, h) => { st.ls['inv_hist_' + id] = JSON.parse(JSON.stringify(h)); st.writes.push('inv_hist_' + id); },
    fcKey: (s, ym) => 'fc_monthly_' + s + '_' + ym, getFcMonthly: () => ({}), setFcMonthly: (s, ym, v) => { st.ls['fc_monthly_' + s + '_' + ym] = v; st.writes.push('fc_monthly_' + s + '_' + ym); },
    storeIngredientClass: () => 'food', catClass: () => 'food', CLASSES: [{ id: 'food', name: '食材', color: '#0', icon: 'x' }],
    monthEventSalesYm: () => ({ sales: 0, count: 0 }), monthTransferNetYm: () => ({ inAmt: 0, outAmt: 0, net: 0, inCount: 0, outCount: 0 }), getDailyActuals: () => ({}),
    pageStoreTabs: () => '', soloStoreId: () => 'S1', _hasInvSeed: () => false, kpi: () => '', _lalaLbBanner: () => '',
    alert: m => st.alerts.push(m), confirm: () => true, openInvExportModal: () => {}, openModal: h => { st.modal = h; }, closeModalDirect: () => { st.modal = ''; },
    ssCall: async p => { st.ss.push(p); return o.ss ? o.ss(p) : { legacy: true }; },
    _opMergeDef: () => ({}), _opWriteBack: (k, d, v) => { st.ls[k] = v; st.writes.push('writeback:' + k); return v; },
    window: {}, foodCostOf: () => null, storeCostClassTotals: () => ({}), INV_SEED_LABELS: {}, recipeOwnerKey: () => 'x',
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(BLOCK + '\nvar _invExpMonth = 0;\n' + EXP, ctx);
  return { ctx, st };
}
const run = (c, code) => vm.runInContext(code, c.ctx);

test('the month that opens (Hawaii date): the 1st–24th open last month, the 25th–end open this month', () => {
  const { ctx } = load();
  for (const [d, ym] of [['2027-01-01', '2026-12'], ['2026-12-24', '2026-11'], ['2026-12-25', '2026-12'], ['2026-12-31', '2026-12'], ['2027-01-24', '2026-12'], ['2027-01-25', '2027-01'], ['2027-03-01', '2027-02']])
    assert.equal(ctx.invDefaultYm(d), ym, d);
  const c = load({ today: '2027-01-01' });
  assert.equal(run(c, "invOpenYm('S1')"), '2026-12');
  assert.equal(run(c, '_invYmWhy'), 'default');
});

test('the 25th: December is locked on the 24th (1 day left) and open from 0:00 on the 25th; GM early-open is per store and month', () => {
  const { ctx } = load({ ls: { inv_unlock: { 'S1|2027-01': { on: true, _at: 5, by: 'Gina M', role: 'gm', at: '2027-01-10T20:00:00.000Z' }, 'S2|2027-01': { on: false, _at: 6 } } } });
  const L = ctx.invLockState('S1', '2026-12', '2026-12-24');
  assert.equal(L.locked, true); assert.equal(L.start, '2026-12-25'); assert.equal(L.days, 1);
  assert.equal(ctx.invLockState('S1', '2026-12', '2026-12-25').locked, false);
  assert.equal(ctx.invLockState('S1', '2026-11', '2026-12-24').locked, false, 'last month stays open');
  const j = ctx.invLockState('S1', '2027-01', '2027-01-10');
  assert.equal(j.locked, false); assert.equal(j.by, 'gm'); assert.equal(j.rec.by, 'Gina M');
  assert.equal(ctx.invLockState('S2', '2027-01', '2027-01-10').locked, true, 'Store B January (locked again) stays locked');
  assert.equal(ctx.invLockState('S1', '2027-02', '2027-01-10').locked, true, 'Store A February stays locked');
});

test('Dec 24 → 25: a normal SL cannot save December on the 24th (no write, "not saved"), and can from the 25th', () => {
  const c = load({ today: '2026-12-24' });
  run(c, "_invYmStore='S1'; _invYm='2026-12'");
  run(c, "setInvCount('S1', 101, '4', '2026-12')");
  run(c, "setInvSplit('S1', 101, 'f', '2', '2026-12')");
  run(c, "setInvTop('S1', 'purchase', '500', '2026-12')");
  run(c, "saveInventory('S1', '2026-12')");
  assert.deepEqual(c.st.writes, [], 'nothing written before the 25th');
  assert.match(c.st.label, /保存していません（12月分は入力開始前）/);
  assert.match(c.st.alerts[0], /2026年12月分（当月分）は 12月25日（金） 0:00（ハワイ時間）から入力・確定できます/);
  c.st.today = '2026-12-25';
  run(c, "setInvCount('S1', 101, '4', '2026-12')");
  assert.deepEqual(c.st.writes, ['inv_count_S1_2026-12']);
  assert.equal(c.st.ls['inv_count_S1_2026-12']['101'], 4);
  assert.match(c.st.label, /自動保存 12月分/);
});

test('counted on Dec 31, entered on Jan 1: December opens, saves and finalizes as December (the export starts on this month and ‹ shows December); nothing is made for January', () => {
  const c = load({ today: '2027-01-01' });
  assert.equal(run(c, "invOpenYm('S1')"), '2026-12');
  run(c, "setInvCount('S1', 101, '3', '2026-12')"); run(c, "setInvCount('S1', 102, '10', '2026-12')");
  run(c, "setInvTop('S1', 'purchase', '120', '2026-12')");
  assert.equal(run(c, "getInvCounts('S1', '2026-12')['101']"), 3, 'shown again from December');
  run(c, "saveInventory('S1', '2026-12')");
  const h = c.st.ls.inv_hist_S1;
  assert.equal(h.length, 1); assert.equal(h[0].ym, '2026-12'); assert.equal(h[0].grand, 60); assert.deepEqual(Array.from(h[0].lines, l => l.actual), [3, 10]);
  assert.ok(c.st.ls['fc_monthly_S1_2026-12'], 'Food Cost ending inventory for December');
  assert.ok(!Object.keys(c.st.ls).some(k => /2027-01/.test(k)), 'no January count, cover or draft: ' + Object.keys(c.st.ls).join(','));
  // 棚卸 Excel 出力の初めの月は今のまま（今月・UI案113 の 5＝B）。‹ で 12 月分を出す
  const y = run(c, '_invExpYM()');
  assert.equal(y.y, 2027); assert.equal(y.m, 0, 'the inventory export still opens on this month (5 = B)');
  run(c, 'setInvExpMonth(1)'); assert.equal(run(c, '_invExpYM()').m, 0, 'not past this month');
  run(c, 'setInvExpMonth(-1)'); const y2 = run(c, '_invExpYM()'); assert.equal(y2.y, 2026); assert.equal(y2.m, 11, '‹ goes to December');
});

test('across midnight: a December screen open at 23:59 on Dec 31 keeps saving to December on Jan 1 (no recalculation from the clock)', () => {
  const c = load({ today: '2026-12-31' });
  assert.equal(run(c, "invOpenYm('S1')"), '2026-12');
  run(c, "setInvCount('S1', 101, '2', '2026-12')");
  c.st.today = '2027-01-01';
  run(c, "setInvCount('S1', 102, '7', '2026-12')");   // the input field carries December
  run(c, "setInvCount('S1', 101, '5')");              // an old call without the month: still the screen month (December)
  run(c, "setInvTop('S1', 'sales', '900')");
  assert.deepEqual(Array.from(new Set(c.st.writes)), ['inv_count_S1_2026-12', 'inv_top_S1_2026-12']);
  assert.equal(run(c, 'invYm()'), '2026-12');
  run(c, "saveInventory('S1')");
  assert.equal(c.st.ls.inv_hist_S1[0].ym, '2026-12');
});

test('Jan 10: GM opened Store A January early → its staff can enter January; Store B January and Store A February stay locked; staff cannot open early', async () => {
  const UL = { 'S1|2027-01': { on: true, _at: 5, by: 'Gina M', role: 'gm', at: '2027-01-10T20:00:00.000Z', reason: 'holiday' } };
  const c = load({ today: '2027-01-10', ls: { inv_unlock: UL } });
  run(c, "setInvCount('S1', 101, '1', '2027-01')");
  run(c, "setInvCount('S2', 101, '1', '2027-01')");
  run(c, "setInvCount('S1', 101, '1', '2027-02')");
  assert.deepEqual(c.st.writes, ['inv_count_S1_2027-01']);
  assert.equal(run(c, 'invCanUnlock()'), false, 'an SL cannot open early');
  run(c, "invUnlockAsk('S2', '2027-01')");
  assert.equal(c.st.modal, '', 'no dialog for an SL'); assert.ok(c.st.toasts.length);
  // GM：開く → 関数の答えの値を端末に置く
  const g = load({ role: 'gm', today: '2027-01-10', ss: p => ({ ok: true, j: { ok: true, invul: 1, value: { ...UL, ['S2|2027-01']: { on: true, _at: 9, by: 'Gina M', role: 'gm', at: 'x' } } } }) });
  assert.equal(run(g, 'invCanUnlock()'), true);
  run(g, "invUnlockAsk('S2', '2027-01')");
  assert.match(g.st.modal, /1月分の棚卸しを前倒しで開く/); assert.match(g.st.modal, /Store B/);
  await run(g, "invUnlockDo('S2', '2027-01', true)");
  assert.deepEqual(JSON.parse(JSON.stringify(g.st.ss[0])), { action: 'inv_unlock', store: 'S2', ym: '2027-01', on: true, reason: '' });
  assert.ok(g.st.writes.includes('writeback:inv_unlock')); assert.equal(g.ctx.invLockState('S2', '2027-01').locked, false);
  // 関数が前の版：何も置かない
  const old = load({ role: 'gm', today: '2027-01-10', ss: () => ({ legacy: true }) });
  run(old, "invUnlockAsk('S1', '2027-01')"); await run(old, "invUnlockDo('S1', '2027-01', true)");
  assert.deepEqual(old.st.writes, []); assert.equal(old.ctx.invLockState('S1', '2027-01').locked, true);
  // 店のタブレットは GM の役でもボタンを出さない
  assert.equal(run(load({ role: 'gm', tablet: true }), 'invCanUnlock()'), false);
  assert.equal(run(load({ role: 'ceo' }), 'invCanUnlock()'), false, 'CEO cannot open early (UI案113 の 1＝A・GM だけ)');
  assert.equal(run(load({ role: 'gm' }), 'invCanUnlock()'), true);
});

test('the screen: a locked month shows the month, the start date and no input fields; GM sees the early-open button; an open month carries the month in every input', () => {
  const c = load({ today: '2027-01-10' });
  run(c, "_invYmStore='S1'; _invYm='2027-01'");
  const h = run(c, 'renderInventory()');
  assert.match(h, /data-lock="locked"/); assert.match(h, /2027年1月分/); assert.match(h, /1月25日（月） 0:00（ハワイ時間）から入力できます/); assert.match(h, /あと 15 日/);
  assert.doesNotMatch(h, /setInvCount\(|setInvTop\(|setInvSplit\(/, 'no input fields'); assert.match(h, /id="inv-finalize-btn"[^>]*disabled/);
  assert.match(h, /12月分を開く/); assert.doesNotMatch(h, /前倒しで開く/, 'no early-open button for an SL'); assert.match(h, /GM に前倒しを頼んでください/);
  const g = load({ role: 'gm', today: '2027-01-10' }); run(g, "_invYmStore='S1'; _invYm='2027-01'");
  assert.match(run(g, 'renderInventory()'), /Store A の 1月分を前倒しで開く/);
  const o = load({ today: '2027-01-01' });
  const h2 = run(o, 'renderInventory()');
  assert.match(h2, /data-ym="2026-12"/); assert.match(h2, /前月分（月末の棚卸し）/); assert.match(h2, /12月分として確定/);
  assert.match(h2, /setInvCount\('S1',101,this\.value,'2026-12'\)/); assert.match(h2, /saveInventory\('S1','2026-12'\)/); assert.match(h2, /setInvTop\(\\'S1\\',\\'purchase\\',this\.value,\\'2026-12\\'\)|setInvTop\('S1','purchase',this\.value,'2026-12'\)/);
  const e = load({ today: '2027-01-12', ls: { inv_unlock: { 'S1|2027-01': { on: true, _at: 5, by: 'Gina M', role: 'gm', at: '2027-01-10T20:00:00.000Z', reason: 'holiday' } } } });
  run(e, "_invYmStore='S1'; _invYm='2027-01'");
  const h3 = run(e, 'renderInventory()');
  assert.match(h3, /data-lock="early"/); assert.match(h3, /前倒しで入力できます/); assert.match(h3, /GM Gina M が 1\/10 10:00 に開きました（理由：holiday）/); assert.match(h3, /setInvCount\('S1',101,this\.value,'2027-01'\)/);
  assert.doesNotMatch(h3, /元に戻す/, 'only GM/CEO can lock again');
});

test('drafts: from the 20th this device continues the unfinalized month it was entering (1st–19th: the rule month only, no offers); a finalized one is not resumed; other drafts are offered, not switched to', () => {
  const dev = { fgo_inv_sel_v1: JSON.stringify({ S1: { ym: '2026-12', at: Date.now() } }) };
  const c = load({ today: '2027-01-26', dev, ls: { 'inv_count_S1_2026-12': { '101': 2, _at: { '101': 1 } } } });
  assert.equal(run(c, "invOpenYm('S1')"), '2026-12'); assert.equal(run(c, '_invYmWhy'), 'resume');
  assert.match(run(c, 'renderInventory()'), /この端末で入力していた 12月分（未確定）の続きを開いています。 今入力する月は 1月分です。/);
  const f = load({ today: '2027-01-26', dev, ls: { 'inv_count_S1_2026-12': { '101': 2 }, inv_hist_S1: [{ ym: '2026-12', grand: 20, lines: [] }] } });
  assert.equal(run(f, "invOpenYm('S1')"), '2027-01', 'December was finalized → the rule month');
  const o = load({ today: '2027-01-26', ls: { 'inv_count_S1_2026-12': { '101': 2 } } });
  assert.equal(run(o, "invOpenYm('S1')"), '2027-01', 'another device does not resume');
  assert.match(run(o, 'renderInventory()'), /未確定の下書き：.*12月分（1品目）を続ける/);
  run(o, "invSetYm('2027-02')"); assert.equal(run(o, 'invYm()'), '2027-01', 'cannot open a month after this one');
  // UI案113 の 4（Moto さん 12/7「毎月1〜19日」）：1〜19 日は下書きがあっても別の月を開かない・「続ける」も出さない。20 日からは続きを開く
  const devN = { fgo_inv_sel_v1: JSON.stringify({ S1: { ym: '2026-11', at: Date.now() } }) };
  const drafts = { 'inv_count_S1_2026-11': { '101': 2 }, 'inv_count_S1_2027-01': { '102': 1 }, inv_unlock: { 'S1|2027-01': { on: true, _at: 5, by: 'Gina M', role: 'gm', at: '2027-01-05T20:00:00.000Z' } } };
  for (const [day, ym, why, chips] of [['2027-01-01', '2026-12', 'default', false], ['2027-01-19', '2026-12', 'default', false], ['2027-01-20', '2026-11', 'resume', true], ['2027-01-24', '2026-11', 'resume', true]]) {
    const x = load({ today: day, dev: devN, ls: drafts });
    assert.equal(run(x, "invOpenYm('S1')"), ym, day); assert.equal(run(x, '_invYmWhy'), why, day);
    const hx = run(x, 'renderInventory()');
    assert.equal(/id="inv-drafts"/.test(hx), chips, day + ' chips');
    if (chips) assert.match(hx, /1月分（1品目）を続ける|11月分（1品目）を続ける/);
    run(x, "invSetYm('2026-11')"); assert.equal(run(x, 'invYm()'), '2026-11', day + ': the arrows still open an earlier unfinalized month');
  }
});

test('the price override (Totoya) follows the open month; the confirm text names the month', () => {
  const c = load({ today: '2027-01-01' });
  c.ctx.isTotoyaStore = () => true;
  run(c, "_invYmStore='S1'; _invYm='2026-12'");
  assert.equal(run(c, "invPriceEditable('S1', '2026-12')"), true, 'December is the month entered now');
  assert.equal(run(c, "invPriceEditable('S1', '2026-10')"), false);
  assert.equal(run(c, "invPriceEditable('S1', '2027-01')"), false, 'January is locked');
  run(c, "setInvPrice('S1', 101, '12.5', '2026-12')");
  assert.equal(c.st.ls['inv_price_S1_2026-12']['101'].p, 12.5);
  assert.equal(run(c, "invConfirmMonthText('2026-12')"), '2026年12月分（前月分（月末の棚卸し））');
});

test('wiring: the guarded key, its merge rule, the function flag and version 1260', () => {
  assert.match(html, /var IU_KEYS = \{ inv_unlock:1 \};/);
  assert.match(html, /\|\| ctIsKey\(k\) \|\| iuIsKey\(k\)\); \}/);
  assert.match(html, /inv_unlock:\s+\{ merge: mergeMapByTime, covers: _coversMapByTime \}/);
  assert.match(html, /if\(j\.invul!==1 && payload\.action==='inv_unlock'\) return \{ legacy:true \};/);
  // 1260 以上（あとの版でも同じ動き。v1261 で版だけ上がった）
  const av = (html.match(/const APP_VERSION = '(\d+)'/) || [])[1], sb = (fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8').match(/const SW_BUILD = '(\d+)'/) || [])[1];
  assert.ok(Number(av) >= 1260 && av === sb, av + ' ' + sb);
  assert.doesNotMatch(html, /invMonthOffset\s*[+=]|ymFromOffset\(invMonthOffset\)/, 'no month recalculated from the clock offset');
});

test('a new opening: entering the page or switching store starts again from the rule month (or this device draft); the open screen redraws when the lock changes', () => {
  // ページに入り直すと開き直す（go の 2 つの写しの両方）
  assert.equal(html.split("try { if (page==='inventory' && curPage!=='inventory') { _invYm = null; } } catch(e){}").length - 1, 1, 'go resets the month (one copy from v1281)');
  const c = load({ today: '2027-01-10' });
  run(c, "_invYmStore='S1'; _invYm='2026-11'");
  assert.match(run(c, 'renderInventory()'), /data-store="S1" data-ym="2026-11"/, 'the month the user chose stays while the store is the same');
  run(c, "soloStoreId = function(){ return 'S2'; }");
  const h = run(c, 'renderInventory()');
  assert.match(h, /data-store="S2" data-ym="2026-12" data-lock="open"/, 'another store opens at its rule month');
  // ロックの見張り：開いている月の状態が変わったら描き直す。入力中・確かめの画面のときは待つ
  const band = { lock: 'locked', ym: '2027-01', getAttribute(k) { return k === 'data-store' ? 'S1' : k === 'data-ym' ? this.ym : this.lock; } };
  const w = load({ today: '2027-01-10', ls: { inv_unlock: {} } });
  let active = null, modal = false;
  w.ctx.document = { getElementById: id => id === 'inv-month-band' ? band : id === 'main-content' ? { contains: () => true } : id === 'inv-ul-go' ? (modal ? {} : null) : null, get activeElement() { return active; } };
  run(w, "var curPage='inventory'");
  assert.equal(run(w, 'invLockCheck()'), false, 'still locked → no redraw');
  w.st.ls.inv_unlock = { 'S1|2027-01': { on: true, _at: 9, by: 'Gina M', role: 'gm', at: '2027-01-10T20:00:00.000Z' } };
  modal = true; assert.equal(run(w, 'invLockCheck()'), false, 'waits while the confirm dialog is open'); modal = false;
  active = { tagName: 'INPUT' }; assert.equal(run(w, 'invLockCheck()'), false, 'waits while typing'); active = null;
  assert.equal(run(w, 'invLockCheck()'), true, 'opened early on another device → redraw'); assert.equal(w.st.renders, 1);
  band.lock = 'done'; assert.equal(run(w, 'invLockCheck()'), false, 'a finalized month is not watched');
  band.lock = 'early'; w.st.today = '2027-01-25'; assert.equal(run(w, 'invLockCheck()'), true, 'the 25th → normal open');
  run(w, "curPage='dashboard'"); band.lock = 'locked'; assert.equal(run(w, 'invLockCheck()'), false, 'another page → nothing');
});
