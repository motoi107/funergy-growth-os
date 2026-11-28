// v1232（docs/UI105_JA.md の 4・Moto さん 11/27「エリアマネージャーだけ『管轄と所属が違う』が出る」）：所属の確認の AM の判定。
// index.html の本物の FUNERGY_AFF を VM で動かす（合成の店と人だけ・本番には接続しない）。確かめること：
//  1. 管轄（店舗マスターの AM 欄）に閉じた店（active が false）が残っていても数えない（左上で選べる店・応援に足せる店と同じく動いている店だけ）
//  2. 正しい AM（本部所属＋管轄の店を応援に入れた・店舗所属＋管轄が所属か応援）には理由が出ない
//  3. 本当に足りないとき（動いている管轄の店が所属にも応援にも無い）は今までどおり「確認が必要」に出る・足りない店の名前を出す
//  4. AM 以外の人の理由は変わらない・カードの言葉は「管轄の店が応援に無い AM」（前の「管轄と所属が違う」は所属を管轄に合わせる意味に読めた）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
function between(a, b) { const i = src.indexOf(a), j = src.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return src.slice(i, j); }
const AFF = between('/* ==== FUNERGY_AFF（v1195', '/* ==== FUNERGY_AFF end ==== */');
const HQ = between('\nvar EMP_HQ_STORE', '\n/* 店舗のスキルマトリクスに出す人');
const tick = () => new Promise(r => setImmediate(r));
async function settle() { await new Promise(r => setTimeout(r, 5)); for (let i = 0; i < 8; i++) await tick(); }

const STORES = [{ id: 'S1', name: 'Store One', am: 'Amy Area' }, { id: 'S2', name: 'Store Two', am: 'Amy Area' }, { id: 'S3', name: 'Store Three' },
  { id: 'S9', name: 'Closed', active: false }, { id: 'ALL', name: 'all' }, { id: 'OFFICE', name: 'Office' }];
const EMPS0 = () => [
  { id: 'E-GM', name: 'Gina M', role: 'gm', store: 'ALL', title: 'General Manager' },
  { id: 'E-OF', name: 'Ofelia', role: 'office', store: 'ALL', title: 'Accountant' },
  { id: 'E-OC', name: 'Oscar', role: 'office_crew', store: 'S1', title: 'Office Crew' },        // 本部の役割で店に所属＝合わない
  { id: 'E-AM', name: 'Amy Area', role: 'am', store: 'ALL', support: [], title: 'Area Manager' },
  { id: 'E-CH', name: 'Chet', role: 'chef', store: '', title: 'Head Chef' },
  { id: 'E-1', name: 'Kai One', role: 'crew', store: 'S1', support: ['S2'], title: 'Crew' },
  { id: 'E-2', name: 'Lea Two', role: 'crew', store: 'ALL', title: 'Crew' },                    // 店の役割で全店＝おすすめなし
  { id: 'E-3', name: 'Mo <b>Three</b>', role: 'sl', store: 'office', title: 'Store Leader' },   // 本部（小文字）で店の役割＝合わない
  { id: 'E-4', name: 'Nia Four', role: 'g4', store: 'S7', title: 'Store Manager' },             // 店舗マスターに無い店
  { id: 'E-X', name: 'Gone', role: 'crew', store: 'S1', status: '退職' },
  { id: 'E-OS', name: 'Off Switch', role: 'crew', store: 'S1', osDisabled: 'true' },
  { id: '_sys', name: 'System', role: 'crew', store: 'S1' },
];

function app(o = {}) {
  const c = {
    curRole: o.role || 'gm', curRealRole: o.role || 'gm', curStoreLogin: !!o.storeLogin, curUserName: o.user || 'Gina M', curLang: o.lang || 'ja', curPage: o.page || '',
    TOASTS: [], CALLS: [], WRITES: [], RENDERS: [], EMPS: o.emps || EMPS0(), STORES: (o.stores || STORES).map(s => ({ ...s })), LSFAIL: false, SS: o.ss || null, PHONE: !!o.phone,
    Date, JSON, Math, Object, Array, String, Number, Promise, setTimeout, clearTimeout, console,
  };
  vm.createContext(c);
  vm.runInContext(`
    var window = this;
    var MODAL = { html:'', open:false };
    var ELS = {};
    var document = {
      getElementById(id){
        if (id === 'aff-card') { if (!ELS[id]) ELS[id] = { innerHTML:'' }; return ELS[id]; }
        if (!MODAL.open) return null;
        if (id === 'aff-root') { if (!ELS[id]) ELS[id] = { innerHTML:'' }; return ELS[id]; }
        /* 中の部分は、いまの箱の HTML にその id があるときだけある（本物の DOM と同じ）。描き直した部分は ELS に残る */
        if (id === 'aff-list' || id === 'aff-tabs' || id === 'aff-bar') {
          if (!ELS['aff-root'] || ELS['aff-root'].innerHTML.indexOf('id="' + id + '"') < 0) return null;
          if (!ELS[id] || ELS[id].root !== ELS['aff-root'].innerHTML) ELS[id] = { innerHTML:'', root:ELS['aff-root'].innerHTML };
          return ELS[id];
        }
        return null;
      }
    };
    window.matchMedia = function(){ return { matches: PHONE }; };
    function t(ja, en){ return curLang === 'en' ? en : ja; }
    function showToast(m, k){ TOASTS.push([m, k]); }
    function openModal(h){ MODAL.html = h; MODAL.open = true; ELS['aff-root'] = { innerHTML: (h.split('<div id="aff-root">')[1] || '') }; }
    function closeModalDirect(){ MODAL.open = false; }
    function getEmployees(){ return EMPS; }
    function getStoresAll(){ return STORES.map(function(s){ return Object.assign({}, s); }); }
    function amStoresOf(n){ return STORES.filter(function(s){ return s.am === n; }).map(function(s){ return s.id; }); }
    var STORE_STAFF_ROLES = ['gm', 'am', 'g4', 'chef', 'sl', 'g2', 'crew'];
    function isStoreStaff(e) { return STORE_STAFF_ROLES.indexOf(e && e.role) >= 0; }
    function empGradeNum(){ return 0; }
    function lsSet(k, v){ if (LSFAIL) return false; WRITES.push([k, JSON.parse(JSON.stringify(v))]); if (k === 'm_employees') EMPS = JSON.parse(JSON.stringify(v)); return true; }
    function renderPage(p){ RENDERS.push(p); }
    var confirm = function(){ return true; };
    var _ssGen = 0;   /* ssOnLogout が進める世代（本物と同じ名前） */
    async function ssCall(p){ CALLS.push(JSON.parse(JSON.stringify(p))); return SS ? SS(p) : { status:400, error:'unknown_action' }; }
    ${HQ}
    ${AFF}
  `, c);
  return c;
}
const run = (c, code) => vm.runInContext(code, c);
const T = c => run(c, 'FUNERGY_AFF._t');
const E = c => run(c, 'FUNERGY_AFF._t.E()');
const emp = (c, id) => c.EMPS.find(e => e.id === id);
const ROW = (emp_id, aff, store, support, ver) => ({ emp_id, aff, store, support, ver, updated_at: '2026-11-18T10:00:00Z', by_name: 'Gina M' });
const full = (rows, log = []) => p => p.action === 'aff_full' ? { ok: true, j: { affn: 1, rows, log } } : { status: 400, error: 'unknown_action' };
const full2 = rowsOf => p => p.action === 'aff_full' ? { ok: true, j: { affn: 1, rows: rowsOf(), log: [] } } : { status: 400, error: 'unknown_action' };

const STORES2 = [{ id: 'S1', name: 'Store One', am: 'Amy Area' }, { id: 'S2', name: 'Store Two', am: 'Amy Area' }, { id: 'S3', name: 'Store Three', am: 'Bo Store' },
  { id: 'S8', name: 'Old Store', am: 'Amy Area', active: false }, { id: 'S9', name: 'Closed', active: false }, { id: 'ALL', name: 'all' }, { id: 'OFFICE', name: 'Office' }];
const EMPS2 = () => [
  { id: 'E-GM', name: 'Gina M', role: 'gm', store: 'OFFICE', title: 'General Manager' },
  { id: 'E-AM', name: 'Amy Area', role: 'am', store: 'OFFICE', support: ['S1', 'S2'], title: 'Area Manager' },   // 本部所属・管轄 S1 S2（＋閉じた S8）
  { id: 'E-AMS', name: 'Bo Store', role: 'am', store: 'S3', support: [], title: 'Area Manager' },               // 店舗所属・管轄 S3＝所属
  { id: 'E-1', name: 'Kai One', role: 'crew', store: 'S1', support: ['S2'], title: 'Crew' },
  { id: 'E-2', name: 'Lea Two', role: 'crew', store: 'ALL', title: 'Crew' },
  { id: 'E-4', name: 'Nia Four', role: 'g4', store: 'S7', title: 'Store Manager' },
];
const ROWS2 = () => [ROW('E-GM', 'hq', '', [], 1), ROW('E-AM', 'hq', '', ['S1', 'S2'], 1), ROW('E-AMS', 'store', 'S3', [], 1), ROW('E-1', 'store', 'S1', ['S2'], 1)];
async function world(patch) {
  const c = app({ emps: EMPS2(), stores: STORES2, ss: full(ROWS2()) });
  if (patch) patch(c);
  await T(c).load(); await settle();
  return c;
}
const R = (c, id) => Array.from(T(c).reasons(emp(c, id)));

test('closed stores left in the store master AM column are not counted as assigned stores', async () => {
  const c = await world();
  assert.deepEqual(R(c, 'E-AM'), [], 'head-office AM with S1 + S2 as support: S8 is closed, so nothing is missing');
  assert.deepEqual(Array.from(T(c).suggest(emp(c, 'E-AM')).support), ['S1', 'S2'], 'the suggestion does not add the closed store either');
  // 店舗所属の AM でも同じ（v1233 から「am」を見るのは本部所属以外だけ）：閉じた S8 が管轄に残っていても出ない
  const c2 = await world(x => { x.STORES.find(s => s.id === 'S8').am = 'Bo Store'; });
  assert.deepEqual(R(c2, 'E-AMS'), [], 'store-affiliated AM: the closed S8 in the AM column is not counted');
  // before the fix, a closed store kept the reason even after the GM set every store that can be chosen
  assert.ok(src.includes("uniq(amStoresOf(e.name)).filter(isActiveStore)"), 'assigned stores are the active ones');
});

test('correct AM settings have no reason; a real gap is still found and the missing stores are named', async () => {
  let c = await world();
  assert.deepEqual(R(c, 'E-AMS'), [], 'store-affiliated AM whose assigned store is the home store');
  // 本当に足りない：本部所属で応援に S2 が無い
  // v1233（D1 A）：本部所属の AM は管轄の店を応援に入れなくてよい → マスターと確かめた所属の違い（diff）だけが残る
  c = await world(x => { x.EMPS.find(e => e.id === 'E-AM').support = ['S1']; });
  assert.deepEqual(R(c, 'E-AM'), ['diff'], 'master support S1 only (the confirmed row still says S1 + S2); no "am" for a head-office AM since v1233');
  // 本当に足りない：店舗所属の AM の管轄に、所属にも応援にも無い動いている店が増えた
  c = await world(x => { x.STORES.find(s => s.id === 'S1').am = 'Bo Store'; });
  assert.deepEqual(R(c, 'E-AMS'), ['am'], 'Bo now also covers S1, which is neither home nor support');
  run(c, "FUNERGY_AFF.h.open()"); await settle();
  run(c, "FUNERGY_AFF.h.tab('need')"); await settle();
  const html = run(c, "document.getElementById('aff-root').innerHTML + (document.getElementById('aff-list')||{}).innerHTML");
  assert.match(html, /管轄の店が所属・応援に無い：Store One/, 'the reason names the missing store');
  assert.doesNotMatch(html, /管轄の店が所属・応援に無い：[^<]*Old Store/, 'closed stores are never named');
});

test('people who are not AMs keep the same reasons; the card wording no longer reads as "move the affiliation to the assigned stores"', async () => {
  const c = await world();
  assert.deepEqual(R(c, 'E-1'), [], 'crew at S1 with S2 support, confirmed');
  assert.deepEqual(R(c, 'E-2'), ['none', 'role', 'all'], 'crew with all stores');
  assert.deepEqual(R(c, 'E-4'), ['none', 'unknown'], 'a store not in the store master');
  assert.deepEqual(R(c, 'E-GM'), [], 'GM at head office');
  assert.ok(src.includes("T('管轄の店が応援に無い AM','AMs whose assigned stores are not in support')"));
  assert.ok(!src.includes("T('管轄と所属が違う AM'"), 'the old card wording is gone');
  const card = run(c, 'FUNERGY_AFF.cardHtml()');
  assert.match(card, /管轄の店が応援に無い AM <b>0<\/b>/);
});
