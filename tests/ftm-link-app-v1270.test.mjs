// v1270（UI案118）FTM連携管理の画面（index.html の FUNERGY FTM連携管理のかたまり）を VM で動かす。合成データだけ。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const a = html.indexOf('/* ===== v1270（UI案118）：FTM連携管理'), b = html.indexOf('/* ===== /v1270 FTM連携管理 ===== */');
assert.ok(a > 0 && b > a, 'module markers');
const CODE = html.slice(a, b);

function load(over = {}) {
  const calls = [], toasts = [], renders = [];
  const ctx = {
    curRole: 'gm', curLang: 'ja', curPage: 'hiring', hiringTab: 'ftm', SUPABASE_URL: 'https://x.supabase.co',
    STORES: [{ id: 'F01', name: 'Store One', active: true }, { id: 'F02', name: 'Store Two', active: true }],
    t: (ja, en) => ja, escapeHtml: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]),
    supaHeaders: x => Object.assign({ apikey: 'anon' }, x || {}),
    invInSession: () => ctx._session, _session: { access_token: 'tok' },
    invInLoginModal: () => calls.push('login'), invInKept: () => null, invInKeepWho: () => '',
    showToast: (m, k) => toasts.push([m, k]), renderPage: p => renders.push(p), confirm: () => true,
    setTimeout: (f) => { f(); return 1; }, clearTimeout: () => {}, Date, Promise, JSON, Object, Array, String, Number, Math, RegExp, Error, console,
    fetch: async (url, init) => { calls.push([url, JSON.parse(init.body || '{}')]); const r = ctx._answer(url, init); return { ok: r.status < 300, status: r.status, json: async () => r.body }; },
    _answer: () => ({ status: 200, body: {} }),
    ...over
  };
  vm.createContext(ctx);
  vm.runInContext(CODE + ';this._ftml=_ftml;', ctx);
  return { ctx, calls, toasts, renders };
}
const now = Date.now(), iso = m => new Date(now - m * 60000).toISOString();
function data(fresh = true) {
  return {
    ok: true, role: 'gm', settings: { enabled: true, autoCreate: true, inviteDays: 7, notify: true },
    lastRun: { at: iso(2), ok: fresh, error: fresh ? null : 'ftm_not_ready' },
    link: { fresh, rosterAt: fresh ? iso(2) : null, inviteDays: 7, people: [
      { empId: 'e1', key: 'u1', name: 'Aki Linked', store: 'F01', support: [], empStatus: '在籍', link: fresh ? 'linked' : 'unknown', registeredAt: iso(500), detectedAt: iso(498), masterAt: iso(498), returnedAt: iso(498), linkedAt: iso(490) },
      { empId: 'e2', key: null, name: 'Ben Notinvited', store: 'F02', support: ['F01'], empStatus: '在籍', link: fresh ? 'not_invited' : 'unknown' },
      { empId: 'e3', key: 'u3', name: 'Cai Wait', store: 'F01', support: [], empStatus: '在籍', link: fresh ? 'link_wait' : 'unknown', registeredAt: iso(90), detectedAt: iso(88), masterAt: iso(88), returnedAt: iso(88), attempts: 3, createdEmp: true },
      { empId: 'e4', key: null, name: 'Dee Leave', store: 'F02', support: [], empStatus: '休職', link: fresh ? 'not_invited' : 'unknown' },
      { empId: 'e5', key: null, name: 'Eve Gone', store: 'F02', support: [], empStatus: '退職', link: fresh ? 'not_invited' : 'unknown' },
      { empId: 'e6', key: null, name: 'Same Name', store: 'F01', support: [], empStatus: '在籍', link: fresh ? 'not_invited' : 'unknown' }
    ], ftmOnly: [
      { key: 'u9', name: 'Same Name', store: 'F01', state: 'review', reason: 'same_name_active', registeredAt: iso(40), detectedAt: iso(38) },
      { key: 'invite:i8', name: 'Fay Invite', store: 'F02', state: 'invited', invitedAt: iso(60 * 24 * 9), overdue: true }
    ] },
    requests: { fresh, items: [
      { kind: 'gas', ftmId: 'r1', plusId: null, empId: 'e3', store: 'F01', submittedAt: iso(60), sys: fresh ? 'missing' : 'unknown', steps: null },
      { kind: 'reimburse', ftmId: 'r2', plusId: 'wr:1', empId: 'e1', store: 'F01', submittedAt: iso(600), status: 'checked', steps: { approved: true, checked: true, paid: false }, sys: 'synced', dup: true },
      { kind: 'receipt', ftmId: 'ev1', plusId: 'rc:ev1', empId: 'e1', store: 'F01', submittedAt: iso(600), steps: { drive: true, imported: true }, sys: 'synced', dup: true },
      { kind: 'leave', ftmId: 'l1', plusId: 'bn:l1', empId: 'e1', submittedAt: iso(900), steps: { approved: true, reflected: true }, sys: 'received' }
    ] },
    alerts: [{ key: 'p:e2:not_invited', kind: 'not_invited', store: 'F02' }], notices: [{ at: iso(30), detail: { count: 3 } }]
  };
}
const strip = h => h.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('メールの認証が無いときは認証のボタンだけ（サーバーに聞かない）', () => {
  const { ctx, calls } = load({ _session: null });
  const h = ctx.ftmlHtml();
  assert.match(h, /ftmlSignIn\(\)/);
  assert.equal(calls.filter(c => Array.isArray(c)).length, 0);
});

test('店のスタッフ・AM には中身を出さない（入社履歴へ案内）', () => {
  for (const r of ['am', 'sl', 'crew', 'chef']) {
    const { ctx, calls } = load({ curRole: r });
    assert.match(strip(ctx.ftmlHtml()), /CEO・GM・経理・事務Crew が開けます/);
    assert.equal(calls.length, 0);
  }
});

test('読み込み：ftm_link_view を認証の鍵で呼ぶ・名簿を取れないあいだは「確認不能」で未連携と数えない', async () => {
  const { ctx, calls } = load({ _answer: () => ({ status: 200, body: data(false) }) });
  ctx.ftmlHtml(); await new Promise(r => setImmediate(r));
  assert.equal(calls[0][0], 'https://x.supabase.co/rest/v1/rpc/ftm_link_view');
  const h = strip(ctx.ftmlHtml());
  assert.match(h, /確認不能 ：FTM の名簿をまだ取れていません/);
  assert.match(h, /FTM 側の準備待ち/);
  assert.match(h, /未連携（確認不能）/);
  assert.doesNotMatch(h, /Ben Notinvited/);          // 未招待は出さない（確認不能のあいだ）
  assert.match(h, /Same Name/);                     // 要確認は出す
  assert.match(h, /「＋未着」は数えていません/);
});

test('全体：件数・対応が要る人（休職・退職は除く・要確認が先）・店ごと・知らせの経路', async () => {
  const { ctx } = load({ _answer: () => ({ status: 200, body: data(true) }) });
  ctx.ftmlHtml(); await new Promise(r => setImmediate(r));
  const raw = ctx.ftmlHtml(), h = strip(raw);
  assert.match(h, /5 在籍・休職/);               // 退職を除く
  assert.match(h, /1 連携完了/);
  assert.match(h, /未連携：未招待 3・登録待ち 0・途中 1・解除 0/);
  const order = ['Same Name FTM', 'Cai Wait', 'Fay Invite', 'Ben Notinvited'].map(n => h.indexOf(n));
  assert.ok(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])), order.join(','));
  assert.doesNotMatch(h.split('店ごとの連携')[0], /Dee Leave|Eve Gone/);
  assert.match(h, /経路：Funergy＋ の通知（宛先 GM）/);
  assert.match(h, /ガソリン代 · ＋未着 1/);
});

test('通知から開く：未解決の知らせの分に絞る・外せる', async () => {
  const { ctx } = load({ _answer: () => ({ status: 200, body: data(true) }), hiringTab: 'main' });
  ctx.ftmlApplyNotifFocus({ page: 'hiring', ftmTab: 'alert' });
  assert.equal(ctx.hiringTab, 'ftm');
  ctx.ftmlHtml(); await new Promise(r => setImmediate(r));
  const h = strip(ctx.ftmlHtml());
  assert.match(h, /通知から開きました/);
  assert.match(h, /対応が要る人（1）/);
  assert.match(h, /Ben Notinvited/);
  ctx.ftmlSet('alertOnly', false);
  assert.match(strip(ctx.ftmlHtml()), /対応が要る人（5）/);
});

test('従業員：4 段階の時刻（ハワイ時間・記録なしは —）と 4 種の申請・要確認を決めるのは CEO・GM だけ', async () => {
  for (const role of ['gm', 'office']) {
    const { ctx } = load({ curRole: role, _answer: (u) => ({ status: 200, body: /history/.test(u) ? [] : data(true) }) });
    ctx.ftmlHtml(); await new Promise(r => setImmediate(r));
    ctx.ftmlPick('f:u9'); await new Promise(r => setImmediate(r));
    const raw = ctx.ftmlHtml(), h = strip(raw);
    assert.match(h, /① FTM で本人登録/); assert.match(h, /③ マスター登録 —/);
    assert.match(h, /同じ名前の社員がいる/);
    assert.equal(/ftmlResolve\('u9','link'\)/.test(raw), role === 'gm', role);
    if (role === 'gm') assert.match(raw, /★ Same Name · Store One · e6/);
    ctx.ftmlPick('e:e1'); await new Promise(r => setImmediate(r));
    const h2 = strip(ctx.ftmlHtml());
    assert.match(h2, /FTM が同じ ID を保存/);
    assert.match(h2, /申請 ✓ → 上長承認 ✓ → 経理確認 ✓ → 支払 …/);   // 支払の記録が無ければ支払済みにしない
    assert.match(h2, /同じ証憑が立替とレシートに/);
    assert.doesNotMatch(h2, /\$|amount/i);
  }
});

test('決める：確かめてから ftm_link_resolve・選ばないと送らない', async () => {
  const { ctx, calls, toasts } = load({ _answer: (u) => ({ status: 200, body: /resolve/.test(u) ? { status: 'id_issued' } : data(true) }) });
  ctx.document = { getElementById: id => id === 'ftml-pick' ? { value: ctx._pick } : null };
  ctx._pick = '';
  await ctx.ftmlResolve('u9', 'link');
  assert.equal(calls.filter(c => Array.isArray(c) && /resolve/.test(c[0])).length, 0);
  assert.match(toasts.at(-1)[0], /社員を選んでください/);
  ctx._pick = 'e6';
  await ctx.ftmlResolve('u9', 'link');
  const c = calls.find(x => Array.isArray(x) && /resolve/.test(x[0]));
  assert.deepEqual(c[1], { p_key: 'u9', p_action: 'link', p_emp: 'e6' });
});

test('サーバーのエラーを分かる言葉に（権限・SQL がまだ・401 は認証し直し）', async () => {
  const cases = [[{ status: 400, body: { message: 'ftm_link_forbidden' } }, 'ftm_link_forbidden'], [{ status: 404, body: { code: 'PGRST202', message: 'x' } }, 'not_installed'], [{ status: 401, body: {} }, 'signin']];
  for (const [ans, code] of cases) {
    const { ctx } = load({ _answer: () => ans });
    await assert.rejects(ctx.ftmlRpc('ftm_link_view', {}), e => e.code === code);
  }
});

test('申請タブ：種別・システム間で絞る・ログアウトで内容を消す', async () => {
  const { ctx } = load({ _answer: () => ({ status: 200, body: data(true) }) });
  ctx.ftmlHtml(); await new Promise(r => setImmediate(r));
  ctx._ftml.fKind = 'gas'; ctx._ftml.fSys = 'missing'; ctx.ftmlSet('sub', 'req');
  const h = strip(ctx.ftmlHtml());
  assert.match(h, /ガソリン代 12\/\d+ [\d:]+ Cai Wait Store One FTMで提出済み・＋未着/); assert.doesNotMatch(h, /経理確認|Aki Linked/);
  ctx.ftmlReset();
  assert.equal(ctx._ftml.data, null);
});
