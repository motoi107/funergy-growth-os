// v1280（UI案122 の 6 A）：経理レビュー › QuickBooks（送信状況）。index.html の本物の関数を VM で動かす（合成の値だけ・通信なし）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const src = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const block = src.slice(src.indexOf('/* ==== FUNERGY_ACQ start'), src.indexOf('/* ==== FUNERGY_ACQ end ==== */'));
const fn = n => { const i = src.indexOf('\nfunction ' + n + '('); assert.ok(i >= 0, n); return src.slice(i + 1, src.indexOf('\n}', i + 1) + 2); };
const row = (i, kind, doc, o = {}) => ({ file_id: 'f' + i, source: 'drive', store_id: 'F01', current_name: 'orig' + i + '.pdf', kind, drive_created_at: '2026-12-02T09:30:00Z', original_url: 'https://drive.google.com/file/d/x/view', doc, ...o });
const BOARD = (on = true) => ({ on, total: 10, by_source: { drive: { sent: 4, waiting: 1, duplicate: 2, rejected: 1, retrying: 1, total: 9 }, ftm: { sent: 1, total: 1 } }, ack: {}, ack_by: { drive: { ok: 1, refused: 1, unknown: 2 }, ftm: { ok: 0, refused: 0, unknown: 1 } },
  rows: [row(1, 'waiting', { vendor: 'Vendor <i>A</i>', no: 'A-1', cents: 1234 }), row(2, 'duplicate', { vendor: 'B', no: 'B-2', cents: 500 }), row(3, 'duplicate', null), row(4, 'rejected', { vendor: 'C', no: '', cents: null }), row(5, 'retrying', { vendor: 'D', no: 'D', cents: 1 })] });
function world(o = {}) {
  const calls = [], c = { console, Date, JSON, Math, Object, String, Number, RegExp, calls, t: a => a, escapeHtml: s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'), curStore: o.store || 'ALL', curPage: 'acct_center', _acCat: 'review', _acSub: 'qb', innerWidth: o.w || 1440, curYm: () => '2026-12',
    _invIn: { loaded: {}, error: '' }, invInGate: () => o.gate || '', invInLoadingCard: () => '<loading>', invInStoreHtml: s => '<s>' + s + '</s>', invInMoney: v => '$' + (v / 100).toFixed(2), renderPage: p => calls.push(['render', p]), showToast: (m, k) => calls.push(['toast', m, k]), confirm: m => { calls.push(['confirm', m]); return o.yes !== false; }, acOpenSub() {},
    invInAPI: async p => { calls.push(['api', p]); if (p.action === 'qb_board') { if (o.old) { const e = new Error('x'); e.code = 'bad_action'; throw e; } if (o.fail) throw new Error('down'); return BOARD(o.on !== false); } if (p.action === 'qb_status') return { counts: { 'invoice-intake': { sent: 5, pending: 1, error: 2 }, external: { sent: 7, unknown: 1 } } }; return { ok: true, queued: o.queued !== false, why: 'duplicate' }; },
    invInLoad(k, f) { if (c._invIn.loaded[k]) return; c._invIn.loaded[k] = 'loading'; c.pend = f().then(() => { c._invIn.loaded[k] = 1; }, e => { c._invIn.loaded[k] = 'err'; c._invIn.error = e.message; }); } };
  c.window = c; c.FUNERGY_SW = { on: () => true, months: () => o.months || ['2026-12'] }; vm.createContext(c); vm.runInContext(block, c);
  return { c, calls, html: async () => { c.acqBody(); await c.pend; return c.acqBody(); } };
}
const text = h => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('it is the first screen of 経理レビュー; the to-check list is next to it as before', () => {
  assert.match(src, /label:'QuickBooks・経理レビュー'[^\n]*subs:\[\n\s*\{ id:'qb',[^\n]*fn:'acqBody' \}[^\n]*\n\s*\{ id:'all',/); assert.match(fn('acSetCat'), /if\(id==='review'\)\{ _acSub = 'qb';/);
});

test('period and store of the bar go to the server (Hawaii days, whole months); a quarter is three months', async () => {
  const a = world({ store: 'F01' }); await a.html(); assert.deepEqual({ ...a.calls[0][1] }, { action: 'qb_board', from: '2026-12-01', to: '2026-12-31', store_id: 'F01' });
  const q = world({ months: ['2027-01', '2027-02', '2027-03'] }); await q.html(); assert.deepEqual({ ...q.calls[0][1] }, { action: 'qb_board', from: '2027-01-01', to: '2027-03-31', store_id: null }); assert.equal(world({ months: ['2028-02'] }).c.acqScope().to, '2028-02-29');
});

test('the numbers: mailed / to be sent / failed / not sent with a reason / refused; confirmed and unconfirmed are apart; sources add up to the total', async () => {
  const w = world(), A = w.c.acqSum(BOARD()); assert.deepEqual([A.sent, A.wait, A.bad, A.unk, A.held, A.total, A.ok, A.refused, A.noAck], [5, 1, 1, 0, 3, 10, 1, 1, 3]);
  A.src.forEach(r => assert.equal(r.sent + r.wait + r.bad + r.unk + r.held, r.total, r.id)); const x = text(await w.html());
  assert.match(x, /自動で送信中/); assert.match(x, /メール送信済み 5 届いた 10 件のうち/); assert.match(x, /QuickBooks が断った 1 受け取り 1・未確認 3/); assert.match(x, /まだ送っていないもの 5/);
});

test('the list: text is text; “send” only for what a person may decide, one at a time after a confirmation', async () => {
  const w = world(), h = await w.html(); assert.ok(h.includes('Vendor &lt;i&gt;A&lt;/i&gt;') && !h.includes('<i>A</i>')); assert.match(h, /12\/01/, 'the Hawaii day (12/02 09:30 UTC is 12/01 23:30)');
  assert.deepEqual([...h.matchAll(/data-id="(f\d)"/g)].map(m => m[1]), ['f2', 'f3', 'f4'], 'what goes by itself has no button');
  w.c.acqSet('why', 'rejected'); assert.deepEqual([...w.c.acqBody().matchAll(/data-id="(f\d)"/g)].map(m => m[1]), ['f4']); w.c.acqSet('why', '');
  w.c.acqSend('f2'); assert.match(w.calls.find(x => x[0] === 'confirm')[1], /取り消せません[^]*B B-2 \$5\.00[^]*同じ請求書がもう届いている/); assert.equal(w.c._acq.busy, 'f2'); w.c.acqSend('f3'); await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(w.calls.filter(x => x[0] === 'api' && x[1].action === 'qb_pick').map(x => ({ ...x[1] })), [{ action: 'qb_pick', file_id: 'f2' }]); assert.equal(w.c._acq.busy, '');
  const no = world({ yes: false }); await no.html(); no.c.acqSend('f2'); assert.equal(no.calls.filter(x => x[0] === 'api').length, 1, 'cancelled: nothing is sent');
  const ref = world({ queued: false }); await ref.html(); ref.c.acqSend('f2'); await new Promise(r => setTimeout(r, 5)); assert.match(ref.calls.find(x => x[0] === 'toast')[1], /送れませんでした/);
});

test('the switch is off: says so, shows what is held, no send button', async () => {
  const h = await world({ on: false }).html(), x = text(h); assert.match(x, /全件の自動転送は OFF/); assert.match(x, /止まっている 1 要確認・読み取り待ち/); assert.doesNotMatch(h, /acqSend/);
});

test('an older server: the totals it has, and no made-up zeros; a failure is a failure, with a retry', async () => {
  const x = text(await world({ old: true }).html()); assert.match(x, /メール送信済み 12/); assert.match(x, /送れなかった 2/); assert.match(x, /結果不明 1/); assert.match(x, /サーバーを入れたあとに出ます/); assert.doesNotMatch(x, /入口ごと 入口|断った/);
  const h = await world({ fail: true }).html(); assert.match(h, /送信の状況を読めませんでした/); assert.match(h, /acqRefresh/); assert.doesNotMatch(h, /acq-tile/);
  assert.equal(await world({ gate: '<gate>' }).c.acqBody(), '<gate>', 'mail sign-in first, as the other intake screens');
});

test('phone: cards, and the same words; stores of the other accounting lists follow the bar', async () => {
  const h = await world({ w: 390 }).html(); assert.match(h, /class="acq-row"/); assert.doesNotMatch(h, /acq-list/);
  assert.match(fn('pageStoresFollow'), /invInStoreFollow\(\)/); assert.match(fn('invInStoreFollow'), /\['list','listqb','review','recon','reconqb'\]/); assert.match(src, /bs !== invInBarStore\(\)\) return;/);
});
