// v1241：#229・#233 の点検の直し（合成データだけ）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

function reviewBlock() {
  const a = html.indexOf('/* v1219 review demo start');
  const b = html.indexOf('/* v1219 review demo end */');
  assert.ok(a >= 0 && b > a);
  return html.slice(a, b);
}
function names(list) { const o = { length: list.length, contains: (s) => list.includes(s) }; list.forEach((n, i) => { o[i] = n; }); return o; }

function fakeIdb(opts) {
  const events = [];
  const stores = { funergy_os_kv: ['kv'], funergy_pending_images: ['files'], funergy_bulk_invoices: ['batch', 'items'], 'funergy-dl': ['keys'] };
  return {
    events,
    open(name) {
      events.push('open:' + name);
      const req = {};
      queueMicrotask(() => {
        if (opts.failOpen === name) { req.onerror && req.onerror(); return; }
        req.result = {
          objectStoreNames: names(stores[name] || []),
          close() { events.push('close:' + name); },
          transaction() {
            if (opts.throwTx === name) throw new Error('tx');
            const tx = {
              aborted: false,
              abort() { tx.aborted = true; events.push('abort:' + name); },
              objectStore(s) { return { clear() { events.push('clear:' + name + '/' + s); return {}; } }; },
            };
            const delay = opts.slow === name ? 5 : 0;
            setTimeout(() => {
              if (tx.aborted) { tx.onabort && tx.onabort(); return; }
              if (opts.failTx === name) { tx.onerror && tx.onerror(); return; }
              events.push('done:' + name); tx.oncomplete && tx.oncomplete();
            }, delay);
            return tx;
          },
        };
        req.onsuccess && req.onsuccess();
      });
      return req;
    },
    deleteDatabase(name) {
      events.push('delete:' + name);
      const req = {};
      queueMicrotask(() => { req.onsuccess && req.onsuccess(); });
      return req;
    },
  };
}

function world(idb) {
  const store = new Map();
  const ctx = {
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), key: (i) => [...store.keys()][i] || null, get length() { return store.size; } },
    sessionStorage: { clear() {} },
    document: { readyState: 'loading', addEventListener() {}, getElementById() { return { textContent: '', style: {} }; } },
    setTimeout, location: { reload() { ctx.reloaded = true; } },
    showToast() {}, t: (ja) => ja, confirm: () => true, indexedDB: idb, reloaded: false,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(reviewBlock() + '\nthis.fgReviewSwitch=fgReviewSwitch; this.fgReviewWipe=fgReviewWipe; this.FG_REVIEW_DBS=FG_REVIEW_DBS;', ctx);
  ctx.fgReviewHold = () => Promise.resolve(''); // 送っていない保存は無い（この試験は消し方だけを見る）
  ctx.store = store;
  return ctx;
}

test('#229：1 つでも開けない・空にできない DB があれば、どの DB も消さない', async () => {
  for (const opts of [{ failOpen: 'funergy_bulk_invoices' }, { failTx: 'funergy-dl' }, { throwTx: 'funergy_pending_images' }]) {
    const idb = fakeIdb(opts);
    const w = world(idb);
    assert.equal(await w.fgReviewSwitch(true), false, JSON.stringify(opts));
    assert.equal(idb.events.filter(e => e.startsWith('delete:')).length, 0, JSON.stringify(opts));
    assert.equal(w.store.has('fg_env'), false);
    assert.equal(w.reloaded, false);
    assert.ok(idb.events.some(e => e.startsWith('open:')), '消し方まで進んでいる');
  }
  // 開けない DB があれば、どの DB の中も空にしない
  const idb = fakeIdb({ failOpen: 'funergy-dl' });
  await world(idb).fgReviewWipe();
  assert.equal(idb.events.filter(e => e.startsWith('clear:')).length, 0);
});

test('#229：1 つが失敗したら、まだ終わっていない書き込みは取り消す', async () => {
  const idb = fakeIdb({ failTx: 'funergy_os_kv', slow: 'funergy_bulk_invoices' });
  assert.equal(await world(idb).fgReviewWipe(), false);
  assert.ok(idb.events.includes('abort:funergy_bulk_invoices'));
  assert.ok(!idb.events.includes('done:funergy_bulk_invoices'));
});

test('#229：全部空にできたときだけ、全部を消してから切り替える', async () => {
  const idb = fakeIdb({});
  const w = world(idb);
  assert.equal(await w.fgReviewSwitch(true), true);
  const ev = idb.events;
  const lastDone = Math.max(...w.FG_REVIEW_DBS.map(n => ev.indexOf('done:' + n)));
  const firstDelete = Math.min(...w.FG_REVIEW_DBS.map(n => ev.indexOf('delete:' + n)));
  assert.ok(lastDone >= 0 && firstDelete > lastDone);
  assert.equal(w.store.get('fg_env'), 'review');
  assert.equal(w.reloaded, true);
});

function bandFn() {
  const a = html.indexOf('function budPeriodBand(){');
  const b = html.indexOf('\n}\n', a);
  return html.slice(a, b + 2);
}
function band(tab, vars) {
  const ctx = Object.assign({
    budgetTab: tab, dailyMonthOffset: 0, _qbY: null, _qbQ: null, _apY: null,
    bizNow: () => new Date(2026, 10, 29), t: (ja) => ja, escapeHtml: (s) => s, budTabStoreLabel: () => '全店',
  }, vars || {});
  ctx._qEnsure = function () { if (ctx._qbY == null) { ctx._qbY = 2026; ctx._qbQ = 4; } };
  ctx._apEnsureY = function () { if (ctx._apY == null) ctx._apY = 2026; return ctx._apY; };
  vm.createContext(ctx);
  // 関数の中の自由な名前を ctx から読むように with で包む
  vm.runInContext('with(this){' + bandFn() + '; this.out = budPeriodBand(); }', ctx);
  return ctx.out;
}

test('#233：帯は、四半期・年間のタブではそのタブで選んだ期間を出す', () => {
  assert.match(band('daily'), /2026年 › Q4 › 11月/);
  assert.match(band('quarter', { _qbY: 2027, _qbQ: 2 }), /2027年 › Q2 </);
  assert.doesNotMatch(band('quarter', { _qbY: 2027, _qbQ: 2 }), /月/);
  assert.match(band('quarter'), /2026年 › Q4 </);
  assert.match(band('annual', { _apY: 2025 }), /2025年 </);
  assert.doesNotMatch(band('annual', { _apY: 2025 }), /Q\d/);
});

test('#233 の P3：全店合算の判定は、このカードの isCur で終わった月かを決める', () => {
  assert.match(html, /budStatusMark\(_aKind, !isCur\)/);
  assert.doesNotMatch(html, /budStatusMark\(_aKind, _aOff<0\)/);
});

test('版は 1241 以上で、ページと SW が同じ', () => {
  const v = html.match(/const APP_VERSION = '(\d+)'/)[1];
  assert.ok(Number(v) >= 1241);
  assert.equal(sw.match(/const SW_BUILD = '(\d+)'/)[1], v);
});
