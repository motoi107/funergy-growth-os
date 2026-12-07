// v1258（Moto さん 12/6）：ダッシュボードの「今日の売上」を、覚えた値・共有の行ですぐ出し、5 分を過ぎた店だけ裏で Toast に聞く。
// index.html の本物の関数を VM で動かす（合成の行・時計・localStorage・fetch）。通信・本番のデータは使わない。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(process.env.FUNERGY_INDEX || new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function fn(name) {
  let start = source.indexOf('\nfunction ' + name + '(');
  if (start < 0) start = source.indexOf('\nasync function ' + name + '(');
  assert.ok(start >= 0, name);
  return source.slice(start + 1, source.indexOf('\n}', start + 1) + 2);
}
const constant = name => { const m = new RegExp('^var ' + name + ' = [^\\n]+$', 'm').exec(source); assert.ok(m, name); return m[0]; };
const RTS_FNS = ['rtsKey', 'rtsHM', 'rtsStamp', 'rtsSlim', 'rtsLoadLs', 'rtsMem', 'rtsMergeOne', 'rtsSave', 'rtsPut', 'rtsFail', 'rtsCtx', 'rtsStale', 'rtsData',
  'rtsAtHtml', 'rtsHtml', 'rtsDraw', 'rtsBodyHtml', 'rtsReadShared', 'rtsSyncOne', 'rtsRefresh', 'rtsTick', 'rtsHook', 'loadRealtimeSales'];
const H = 3600e3;
/* ハワイの 2026-12-06 14:05 から始まる時計（進められる） */
const T0 = Date.UTC(2026, 11, 6, 14 + 10, 5);
function tab(shared, opt = {}) {
  const c = { console, curLang: 'ja', CALLS: [], ROWS: shared.rows, LS: shared.ls, NOW: { v: shared.now.v }, shared, listeners: {}, timers: [], STORE: {}, METRIC: {} };
  c.ROWS = shared.rows;
  vm.createContext(c);
  vm.runInContext(`
    var __S = shared;
    var __RealDate = Date;
    Date = class extends __RealDate { constructor(...a) { if (a.length === 0) super(__S.now.v); else super(...a); } static now() { return __S.now.v; } static parse(s) { return __RealDate.parse(s); } static UTC(...a) { return __RealDate.UTC(...a); } };
    var SUPABASE_URL = 'https://x.supabase.co', SUPABASE_ANON = 'anon';
    var localStorage = { getItem: k => Object.prototype.hasOwnProperty.call(LS, k) ? LS[k] : null,
      setItem: (k, v) => { LS[k] = String(v); (__S.tabs || []).forEach(o => { if (o !== __SELF && k === 'rts_cache_v1') (o.listeners.storage || []).forEach(f => f({ key: k })); }); },
      removeItem: k => { delete LS[k]; } };
    var __SELF = null;
    var window = { addEventListener: (ev, f) => { (listeners[ev] = listeners[ev] || []).push(f); } };
    var document = { visibilityState: 'visible', addEventListener: () => {}, getElementById: id => id === 'rt-sales-body' ? __BODY : null };
    var __BODY = { attrs: {}, innerHTML: '', getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }, setAttribute(k, v) { this.attrs[k] = String(v); } };
    function setInterval(f, ms) { timers.push({ f, ms }); return timers.length; }
    function clearInterval() {}
    function escapeHtml(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'); }
    function ls(k, d) { return Object.prototype.hasOwnProperty.call(STORE, k) ? JSON.parse(JSON.stringify(STORE[k])) : d; }
    function guestCountType(id) { return METRIC[id] || 'guest'; }
    var STORES = [ { id:'A', name:'Store A', color:'#e8590c', toastGuid:'g-a', bizDays:{} }, { id:'B', name:'Store B', color:'#2f6b5e', toastGuid:'g-b', bizDays:{} }, { id:'N', name:'No GUID', color:'#999' } ];
    var __SCOPE = ${JSON.stringify(opt.scope || ['A'])};
    function funergyNowStores() { return STORES.filter(s => __SCOPE.indexOf(s.id) >= 0); }
    /* Toast の取り込み（hyper-worker）：その店・日の行を「今」取り込んだことにする */
    async function syncToastDay(guid, ymd) {
      CALLS.push(['sync', guid, ymd]);
      if (__S.fail && __S.fail[guid]) return { ok: false, _http: 502, error: 'HTTP 502' };
      await new Promise(r => __S.wait.push(r));
      const iso = ymd.slice(0, 4) + '-' + ymd.slice(4, 6) + '-' + ymd.slice(6, 8);
      let r = ROWS.find(x => x.restaurant_guid === guid && x.business_date === iso);
      if (!r) { r = { restaurant_guid: guid, business_date: iso, net_sales: 0 }; ROWS.push(r); }
      if (__S.next && __S.next[guid] != null) r.net_sales = __S.next[guid];
      r.fetched_at = new __RealDate(__S.now.v).toISOString();
      return { ok: true };
    }
    async function fetchToastSales(guid, from, to) { CALLS.push(['read1', guid, from, to]); return ROWS.filter(r => r.restaurant_guid === guid && r.business_date >= from && r.business_date <= to).map(r => Object.assign({}, r)); }
    async function fetch(url) {
      CALLS.push(['shared', decodeURIComponent(url)]);
      if (__S.sharedFail) return { ok: false, json: async () => ({}) };
      const u = decodeURIComponent(url), gs = /in\\.\\(([^)]*)\\)/.exec(u)[1].split(',').map(x => x.replace(/"/g, '')), from = /gte\\.([0-9-]+)/.exec(u)[1], to = /lte\\.([0-9-]+)/.exec(u)[1];
      return { ok: true, json: async () => ROWS.filter(r => gs.indexOf(r.restaurant_guid) >= 0 && r.business_date >= from && r.business_date <= to).map(r => Object.assign({}, r)) };
    }
  ` + ['t', 'fmtUSD2', 'bizNow', 'getStoreClosures', 'dayClosureMode', 'rtDaySummary', 'rtPrevDayOff', 'rtPrevTotal', 'rtPrevCell', 'rtPrevCellHtml', 'rtPrevOnlyGridHtml'].map(fn).join('\n')
    + '\n' + ['RTS_FRESH_MS', 'RTS_TICK_MS', 'RTS_RETRY_MS', 'RTS_LOCK_MS', 'RTS_LS', 'RTS_COLS', '_rts'].map(constant).join('\n')
    + '\n' + RTS_FNS.map(fn).join('\n') + '\n__SELF = this;', c);
  c.self = c;
  vm.runInContext('__SELF = { listeners: listeners };', c);
  (shared.tabs = shared.tabs || []).push(vm.runInContext('__SELF', c));
  return c;
}
function world(rows) { return { rows: rows || [], ls: {}, now: { v: T0 }, wait: [], fail: {}, next: {} }; }
const run = (c, code) => vm.runInContext(code, c);
const flush = async (S, n = 6) => { for (let i = 0; i < n; i++) { await new Promise(r => setImmediate(r)); while (S.wait.length) S.wait.shift()(); } };
const syncs = c => c.CALLS.filter(x => x[0] === 'sync').length;
const shared = c => c.CALLS.filter(x => x[0] === 'shared').length;
const body = c => run(c, '__BODY.innerHTML');
const iso = '2026-12-06';
const row = (guid, net, fetchedMs, date = iso) => ({ restaurant_guid: guid, business_date: date, net_sales: net, guest_count: 50, lunch_sales: net / 2, dinner_sales: net / 2, lunch_guests: 20, dinner_guests: 30, takeout_count: 2, fetched_at: new Date(fetchedMs).toISOString() });
async function open(c, S, withPrev = true) {
  run(c, `__BODY = { attrs: {}, innerHTML: '', getAttribute(k){ return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }, setAttribute(k, v){ this.attrs[k] = String(v); } };`);
  const h = run(c, `rtsBodyHtml(${withPrev})`);
  const sig = /data-rts-sig="([^"]+)"/.exec(h)[1];
  run(c, `__BODY.attrs = ${JSON.stringify(withPrev ? { 'data-prev': '1', 'data-rts-sig': sig.replace(/&quot;/g, '"') } : { 'data-rts-sig': sig })}; __BODY.innerHTML = ${JSON.stringify(h.replace(/^<div[^>]*>/, '').replace(/<\/div>$/, ''))};`);
  const first = body(c);
  const p = run(c, 'loadRealtimeSales()');
  await flush(S); await p; await flush(S);
  return first;
}

test('the time is Hawaii time and the card says when the numbers are from', () => {
  const S = world(); const c = tab(S);
  assert.equal(run(c, `rtsHM(${T0})`), '14:05');
  assert.equal(run(c, `rtsHM(${Date.UTC(2026, 11, 7, 9, 59)})`), '23:59');
});

test('14:05 の値を 14:08 に開く：すぐ金額と「14:05時点」、Toast に 0 回。14:11 に開く：同じ金額がすぐ、更新は 1 回', async () => {
  const S = world([row('g-a', 1245.8, T0), row('g-a', 900, T0, '2026-12-05')]);
  S.now.v = T0 + 3 * 60e3;
  const c = tab(S);
  const first = await open(c, S);
  assert.match(first, /取得中/, 'nothing on this device yet: only the card says 取得中');
  assert.match(body(c), /\$1,245\.80<\/span> <span class="rts-at"[^>]*>14:05時点<\/span>/);
  assert.equal(syncs(c), 0, 'the shared row is 3 minutes old: no Toast');
  assert.equal(shared(c), 1);
  // reopen / back to the dashboard / reload (the cache survives in localStorage): no Toast, no read
  const c2 = tab(S);
  const again = await open(c2, S);
  assert.match(again, /\$1,245\.80<\/span> <span class="rts-at"[^>]*>14:05時点/, 'the first paint already has the amount');
  assert.equal(syncs(c2) + shared(c2), 0, 'nothing is asked within 5 minutes');
  // 14:11
  S.now.v = T0 + 6 * 60e3; S.next['g-a'] = 1301.25;
  const c3 = tab(S);
  const at11 = await open(c3, S);
  assert.match(at11, /\$1,245\.80<\/span> <span class="rts-at"[^>]*>14:05時点/, 'the old amount is on the first paint');
  assert.equal(syncs(c3), 1, 'one update');
  assert.match(body(c3), /\$1,301\.25<\/span> <span class="rts-at"[^>]*>14:11時点/);
});

test('取り込みに失敗：14:05 の金額と時刻を残し「更新できませんでした」。2 分は聞き直さない。値が無ければ「未取得」', async () => {
  const S = world([row('g-a', 1245.8, T0)]);
  const c = tab(S);
  await open(c, S);
  S.now.v = T0 + 6 * 60e3; S.fail['g-a'] = true;
  await open(c, S);
  assert.equal(syncs(c), 1);
  assert.match(body(c), /\$1,245\.80<\/span> <span class="rts-at"[^>]*>14:05時点/);
  assert.match(body(c), /更新できませんでした（前の値）/);
  S.now.v += 60e3; await open(c, S);
  assert.equal(syncs(c), 1, 'no retry within 2 minutes');
  S.now.v += 70e3; S.fail = {}; await open(c, S);
  assert.equal(syncs(c), 2, 'retried after 2 minutes');
  assert.doesNotMatch(body(c), /更新できませんでした/);
  // nothing anywhere and the fetch fails
  const S2 = world([]); S2.fail['g-a'] = true;
  const d = tab(S2);
  await open(d, S2);
  assert.match(body(d), /data-rts-state="none"[^>]*>未取得</);
  assert.doesNotMatch(body(d), /\$0\.00/);
});

test('$0 の行は $0.00 と時刻（未取得・取得中と分ける）。行が無いと分かった日は「本日のデータはまだありません」', async () => {
  const S = world([row('g-a', 0, T0)]);
  const c = tab(S); await open(c, S);
  assert.match(body(c), /\$0\.00<\/span> <span class="rts-at"[^>]*>14:05時点/);
  assert.doesNotMatch(body(c), /未取得|取得中/);
  const S2 = world([]);
  const d = tab(S2); run(d, `rtsPut('g-a', '${iso}', null, ${T0}); rtsSave();`);
  await open(d, S2);
  assert.match(body(d), /本日のデータはまだありません（14:05時点）/);
});

test('同じ店・日の取り込みは 1 つにまとめる（何度描いても）。ほかのタブが取り込み中なら聞かず、そのタブの値で描き直す', async () => {
  const S = world([row('g-a', 100, T0 - 10 * 60e3)]);
  const c = tab(S);
  await open(c, S);
  assert.equal(syncs(c), 1);
  S.now.v += 6 * 60e3;
  const ps = [run(c, 'loadRealtimeSales()'), run(c, 'loadRealtimeSales()'), run(c, 'loadRealtimeSales(false)')];
  await flush(S); await Promise.all(ps); await flush(S);
  assert.equal(syncs(c), 2, 'one more, not three');
  // two tabs that share localStorage
  S.now.v += 6 * 60e3; S.next['g-a'] = 555.55;
  const a = tab(S), b = tab(S);
  const pa = run(a, 'loadRealtimeSales()');
  await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
  const pb = run(b, 'loadRealtimeSales()');
  await flush(S); await pa; await pb; await flush(S);
  assert.equal(syncs(a) + syncs(b), 1, 'only one tab asks Toast');
  assert.match(body(b), /\$555\.55/, 'the other tab redraws from the stored value');
});

test('「取り直す」（force）は 5 分以内でも 1 回。開いているあいだの見回りは 30 秒ごとで、5 分を過ぎた店だけ', async () => {
  const S = world([row('g-a', 100, T0)]);
  const c = tab(S); await open(c, S);
  const p = run(c, 'loadRealtimeSales(true)'); await flush(S); await p;
  assert.equal(syncs(c), 1);
  assert.equal(run(c, 'timers.length'), 1); assert.equal(run(c, 'timers[0].ms'), 30000);
  S.now.v += 60e3; run(c, 'timers[0].f()'); await flush(S);
  assert.equal(syncs(c), 1, 'fresh: the timer asks nothing');
  S.now.v += 5 * 60e3; S.next['g-a'] = 222;
  const before = body(c);
  run(c, 'timers[0].f()'); await flush(S, 10);
  assert.equal(syncs(c), 2);
  assert.match(before, /\$100\.00/); assert.match(body(c), /\$222\.00/);
  run(c, 'document.visibilityState = "hidden"'); S.now.v += 10 * 60e3; run(c, 'timers[0].f()'); await flush(S);
  assert.equal(syncs(c), 2, 'a hidden tab does not ask');
});

test('日付が変わる・店を切り替える：前の日・前の店の金額は「今日の売上」に出ない', async () => {
  const S = world([row('g-a', 1245.8, T0), row('g-b', 777, T0)]);
  const c = tab(S, { scope: ['A'] });
  await open(c, S);
  assert.match(body(c), /Store A/);
  // the clock passes midnight (Hawaii): the first paint of the new day has no amount from yesterday
  S.now.v = Date.UTC(2026, 11, 7, 10, 0, 30);
  run(c, 'timers[0].f()');
  const midnight = body(c);
  assert.doesNotMatch(midnight, /\$1,245\.80<\/span> <span class="rts-at"/, 'not shown as today');
  assert.match(midnight, /取得中/);
  assert.match(midnight, /前日 \$1,245\.80/, 'it is yesterday now');
  // a result for the old card (other store) does not land in the new card
  S.now.v = T0 + 60e3;
  run(c, '__SCOPE = ["B"]');
  const h = run(c, 'rtsBodyHtml(true)');
  assert.match(h, /Store B/); assert.doesNotMatch(h, /Store A|1,245\.80/);
  const oldCtx = run(c, '(function(){ __SCOPE = ["A"]; var x = rtsCtx(true); __SCOPE = ["B"]; return x; })()');
  run(c, `__BODY.attrs['data-rts-sig'] = ${JSON.stringify(/data-rts-sig="([^"]+)"/.exec(h)[1])}; __BODY.innerHTML = 'B'`);
  assert.equal(c.rtsDraw(oldCtx), false, 'a late result for store A is not drawn into store B\'s card');
  assert.equal(body(c), 'B');
});

test('this device keeps only three days and keeps the newer value when two tabs write', () => {
  const S = world(); const c = tab(S);
  run(c, `rtsPut('g-a', '2026-12-01', null, ${T0}); rtsPut('g-a', '${iso}', ${JSON.stringify(row('g-a', 5, T0))}, ${T0}); rtsSave();`);
  const saved = JSON.parse(S.ls.rts_cache_v1);
  assert.deepEqual(Object.keys(saved), ['g-a|' + iso]);
  const older = { has: true, row: { net_sales: 1 }, at: T0 - 60e3 }, newer = { has: true, row: { net_sales: 2 }, at: T0 };
  assert.equal(c.rtsMergeOne(older, newer).row.net_sales, 2);
  assert.equal(c.rtsMergeOne(newer, older).row.net_sales, 2);
  const failed = c.rtsMergeOne(newer, { has: true, row: { net_sales: 2 }, at: T0, err: 'x', errAt: T0 + 1 });
  assert.equal(failed.err, 'x'); assert.equal(failed.row.net_sales, 2);
});

test('the dashboard card and the store cards render their first paint from the cache (no Toast wait), and 取り直す forces', () => {
  assert.match(fn('mdFunergyNowHtml'), /\+ rtsBodyHtml\(true\) \+ '<\/div>';/);
  assert.match(fn('mdFunergyNowHtml'), /onclick="loadRealtimeSales\(true\)"/);
  assert.equal((source.match(/\$\{rtsBodyHtml\(false\)\}/g) || []).length, 2);
  assert.doesNotMatch(source, /onclick="loadRealtimeSales\(\)"/);
  assert.doesNotMatch(source, /Toastから取得中…<\/div><\/div><\/div>';/);
  assert.match(fn('rtsSyncOne'), /if \(!j \|\| j\._thrown \|\| j\.ok !== true\)/, 'a failed or unknown answer never moves the time');
});
