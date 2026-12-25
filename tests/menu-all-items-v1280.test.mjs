// v1280（UI案122）：メニュー › 全商品・モディファイヤー。index.html の本物の関数を VM で動かす（合成の値だけ・通信なし）。
import test from 'node:test';
import assert0 from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const src = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const block = src.slice(src.indexOf('/* ==== FUNERGY_MP start'), src.indexOf('/* ==== FUNERGY_MP end ==== */'));
const line = n => { const i = src.indexOf('\nfunction ' + n + '('); assert0.ok(i >= 0, n); return src.slice(i + 1, src.indexOf('\n', i + 1)); };
const it = (g, n, u, q, a, o = {}) => ({ k: g ? 'i' : 'o', g, n, u, q, a, d: 0, x: 0, r: 0, vq: 0, d1: '2026-12-01', d2: '2026-12-23', c: 'Bowl', on_menu: true, ...o });
const CUR = { items: [it('b', 'Bowl', 2400, 10, 26000, { x: 2000, d1: '2026-12-09' }), it('b', 'Bowl', 2200, 5, 11000, { d2: '2026-12-08' }), it('m', 'Miso', 0, 30, 0, { c: 'Soup' }), it('beer', 'Beer', 900, 4, 3300, { c: 'Drink', d: 300, r: 900, vq: 2 }), it('w', 'Winter <b>', 900, 1, 900, { on_menu: false }), it(null, 'Open item', 1000, 1, 1000, { c: null })],
  mods: [{ p: 'b', pn: 'Bowl', path: '', k: 'i', g: 'l', n: 'Large', u: 200, q: 6, a: 1200 }, { p: 'b', pn: 'Bowl', path: 'Large', k: 'i', g: 's', n: 'Sauce', u: 100, q: 6, a: 600 }, { p: 'b', pn: 'Bowl', path: '', k: 'i', g: 'n', n: 'No onion', u: 0, q: 3, a: 0 }, { p: 'm', pn: 'Miso', path: '', k: 'i', g: 'l', n: 'Large', u: 200, q: 1, a: 200 }, { p: 'b', pn: 'Bowl', path: 'Gone', k: 'i', g: 'z', n: 'Orphan', u: 0, q: 1, a: 0 }],
  totals: { net: 42200, check_net: 42600, gift: 0, refund: 900 }, days: ['2026-12-01', '2026-12-02'], missing: ['2026-12-15'], diff_days: [{ d: '2026-12-11', items: 100, sales: 112.5 }], sales_net: 438.5, synced_at: '2026-12-24T10:00:00Z' };
const PREV = { items: [it('b', 'Bowl', 2200, 12, 26400), it('m', 'Miso', 0, 31, 0)], mods: [], totals: {}, days: [], missing: [], diff_days: [], sales_net: 0 };
const OK = { ...CUR, missing: [], diff_days: [], sales_net: 426 };
function world(o = {}) {
  const c = { console, Date, Math, JSON, Object, String, Number, encodeURIComponent, t: (a, b) => (o.en ? b : a), escapeHtml: s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'), curPage: 'menu', MN_FETCH_MS: 1000, MN_UNC_NAME: '未分類', SUPABASE_URL: 'https://x.test', SUPABASE_ANON: 'anon', setTimeout, clearTimeout, AbortController, innerWidth: o.w || 1440,
    st: { tab: 'items', store: 'F01', q: '', cat: '', kind: 'all', ...o.s }, _mnCache: {}, mnModel: () => ({ cur: [] }), mnInput: () => ({}), mnItemsHtml: () => '', mnKick: () => { c.oldKick = (c.oldKick || 0) + 1; }, getKpiConfigFor: () => ({ drinkCats: ['drink'] }), reqs: [],
    document: { getElementById: () => null }, fetch: async u => { c.reqs.push(u); if (o.nofn) return { ok: false, status: 404 }; if (o.down) return { ok: false, status: 500 }; return { ok: true, json: async () => (/p_from=2026-12/.test(u) ? CUR : PREV) }; } };
  c.window = c; c.mnState = () => c.st; c.mnJobs = () => ({ r: { from: '2026-12-01', to: '2026-12-23' }, pr: { from: '2026-11-01', to: '2026-11-23' }, jobs: [], stores: o.stores || [{ id: 'F01', name: 'Store A', color: '#123', toastGuid: 'GA' }] });
  vm.createContext(c); vm.runInContext(['mnNorm', 'mnQty', 'mnMd'].map(line).join('\n') + '\n' + block, c); return c;
}
const inp = o => ({ q: '', cat: '', kind: 'all', flt: 'all', free: true, sort: 'q', stores: [{ id: 'F01', name: 'Store A', color: '', cur: { d: CUR }, prev: { d: PREV }, drink: ['Drink'] }], ...o });
const plain = v => (v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v), assert = Object.assign((...a) => assert0(...a), assert0, { deepEqual: (a, b, m) => assert0.deepEqual(plain(a), plain(b), m) });   // values from the VM have other prototypes
const text = h => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('everything sold is listed: free, ended, open items; name and price at the sale stay apart; add-ons are inside sales, never added', () => {
  const M = world().mpModel(inp()); assert.deepEqual(M.list.map(r => [r.name, r.u, r.q]), [['Miso', 0, 30], ['Bowl', 2400, 10], ['Bowl', 2200, 5], ['Beer', 900, 4], ['Open item', 1000, 1], ['Winter <b>', 900, 1]]);
  assert.deepEqual([M.T.q, M.T.a, M.T.x, M.T.d, M.T.r, M.T.vq], [51, 42200, 2000, 300, 900, 2]); assert.equal(M.T.a, CUR.totals.net, 'the same as the total the server has'); assert.deepEqual([M.T.kinds, M.T.moved, M.T.ended, M.T.free], [5, 1, 1, 1]);
  const [miso, now, old] = M.list; assert.ok(old.old && !now.old); assert.equal(now.diff, 3, '10 + 5 now, 12 before: the item as a whole'); assert.equal(old.diff, null); assert.equal(miso.diff, -1); assert.equal(now.nmod, 4);
});

test('filters and order: free, ended, changed, voids, food / drink, words; nothing found is empty, not everything', () => {
  const c = world(), n = o => c.mpModel(inp(o)).list.map(r => r.name + r.u); assert.deepEqual(n({ flt: 'ended' }), ['Winter <b>900']); assert.deepEqual(n({ flt: 'moved' }), ['Bowl2400', 'Bowl2200']); assert.deepEqual(n({ flt: 'void' }), ['Beer900']); assert.deepEqual(n({ kind: 'drink' }), ['Beer900']); assert.ok(!n({ kind: 'food' }).includes('Beer900'));
  assert.ok(!n({ free: false }).includes('Miso0')); assert.deepEqual(n({ q: 'ＢＯＷＬ' }).slice(0, 2), ['Bowl2400', 'Bowl2200']); assert.deepEqual(n({ q: 'zzz' }), []); assert.equal(n({ sort: 'a' })[0], 'Bowl2400'); assert.equal(n({ sort: 'up' })[0], 'Beer900'); assert.deepEqual(n({ cat: '未分類' }), ['Open item1000']);
});

test('modifiers: the times chosen by item and place, also free and nested ones; one modifier on two items is one line', () => {
  const M = world().mpModel(inp()); assert.deepEqual(M.mods.map(m => [m.name, m.u, m.q, m.a, Object.keys(m.on).length]), [['Large', 200, 7, 1400, 2], ['Sauce', 100, 6, 600, 1], ['No onion', 0, 3, 0, 1], ['Orphan', 0, 1, 0, 1]]); assert.ok(M.mods[1].nest);
  const c = world(); c._mp.c[c.mpKey('GA', { from: '2026-12-01', to: '2026-12-23' })] = { d: CUR }; const tr = c.mpModTree(M.list[1], M); assert.deepEqual([...tr].map(x => [x.dep, x.m.n, x.m.q]), [[0, 'Large', 6], [1, 'Sauce', 6], [0, 'No onion', 3], [1, 'Orphan', 1]], 'nested under its parent; one whose parent is missing is still there');
});

test('Toast check: missing days, different days and the gap are said; only a full match is “matches”', () => {
  const c = world(), k = c.mpKey('GA', { from: '2026-12-01', to: '2026-12-23' }); c._mp.c[k] = { d: CUR }; let x = text(c.mpBodyHtml(c.st, c.mnJobs())); assert.match(x, /Toast と合っていない店があります Store A（未取込 1 日・差 \$12\.50）/); assert.match(x, /未取込 1 日 （12\/15）[^]*合わない 1 日 （12\/11 −\$12\.50）/); assert.match(x, /\$438\.50 \$422\.00 \$4\.00 \$12\.50/);
  c._mp.c[k] = { d: { ...OK, missing: ['2026-12-15'] } }; assert.match(text(c.mpBodyHtml(c.st, c.mnJobs())), /合っていない店があります Store A（未取込 1 日）/, 'a missing day alone is not a match');
  c._mp.c[k] = { d: OK }; x = text(c.mpBodyHtml(c.st, c.mnJobs())); assert.match(x, /Toast の売上と一致 1 店・全部の日/); assert.match(x, /2 日とも一致/);
  const h = c.mpBodyHtml(c.st, c.mnJobs()); assert.ok(h.includes('Winter &lt;b&gt;') && !h.includes('Winter <b>')); assert.match(text(h), /売れた商品 51 5 種類（無料 1）/);
});

test('loading: this period first, then the one before; a store that fails is named and left out; the function is not there yet → the earlier list', async () => {
  const c = world({ stores: [{ id: 'F01', name: 'Store A', toastGuid: 'GA' }, { id: 'F02', name: 'Store B', toastGuid: 'GB' }] }); assert.match(text(c.mpBodyHtml(c.st, c.mnJobs())), /読み込んでいます\s?（0 \/ 2）/); c.mpKick(); c.mpKick(); await new Promise(r => setTimeout(r, 20));
  assert.equal(c.reqs.length, 4, 'one request a store and period, never twice'); assert.match(c.reqs[0], /rpc\/menu_pmix\?p_guid=ga&p_from=2026-12-01&p_to=2026-12-23$/); assert.match(c.reqs[1], /p_guid=gb&p_from=2026-12-01/);
  const k2 = c.mpKey('GB', c.mnJobs().r); c._mp.c[k2] = { err: 'HTTP 500' }; assert.match(text(c.mpBodyHtml(c.st, c.mnJobs())), /読み込めなかった店があります：Store B/); assert.doesNotMatch(text(c.mpBodyHtml(c.st, c.mnJobs())), /Toast の売上と一致/);
  const n = world({ nofn: true }); n.mpKick(); await new Promise(r => setTimeout(r, 20)); assert.equal(n._mp.nofn, true); assert.equal(n.oldKick, 1, 'the earlier list is loaded instead'); assert.equal(Object.keys(n._mp.c).length, 0, 'not kept as an empty result');
  assert.match(src, /if \(\(s\.tab === 'items' \|\| s\.tab === 'mods'\) && !_mp\.nofn\) return note \+ mpBodyHtml\(s, J\);/);
});

test('phone and English', () => { const c = world({ w: 390, en: true }); c._mp.c[c.mpKey('GA', c.mnJobs().r)] = { d: OK }; const h = c.mpBodyHtml(c.st, c.mnJobs()); assert.match(h, /class="mp-row/); assert.doesNotMatch(h, /mp-t"/); assert.match(text(h), /Matches Toast sales/); assert.doesNotMatch(text(h), /[ぁ-んァ-ヶ一-龠]/); });
