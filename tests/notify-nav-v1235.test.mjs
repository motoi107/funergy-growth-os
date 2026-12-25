// v1235（UI案105 ⑥⑦・Moto さん 11/28「６ これで進めて」「７ これで進めて」）：上のナビの数と通知センター。
// index.html の本物の関数を VM で動かす（通信なし・合成の知らせだけ）。確かめること：
//  1. 数：ベル＝未読の知らせ（中間レビュー・そのほか）＋未読のある会話の数。見られなくなった返信・一覧から消したものは数えない。ロック中のチャットは 1
//  2. ナビ：知らせは行き先のタブに 1 回だけ（中間レビュー → mid_review、チャット・そのほか → tasks、tasks が無ければ notifications、Crew のチャットはチャットのページ）
//  3. 通知センター：未読・既読・会社からのメッセージの欄、絞り込み、チャットの行は送った人・会話名・件数（本文なし）、ロック中は「新着メッセージがあります」だけ。開いただけでは既読にしない
//  4. 中間レビュー：返信の知らせを押しても既読にしない（返信が画面に出たとき）。店・月・提出版・返信へ。見られないときは「見られなくなりました」
//  5. 届いたときの小さな知らせ：チャットは送った人・会話名（本文なし）、ロック中・店舗ログインは「新着メッセージがあります」だけ
//  6. buildNav：上のナビはアイコンの右上の丸（数）、2 段目は四角い数、「すべてのメニュー」の点
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i + 1); assert.ok(i > 0 && j > i, a); return src.slice(i, j); };
const NC = cut('/* ===== v1235（UI案105 ⑦⑧', '/* ===== Realtime（即時）');
const NAV = cut('\nfunction _navBadgeHtml(', '\n/* ===== v1235（UI案105 ⑥）・v1236');
const FNAV = (() => { const i = src.indexOf('/* ===== v1235（UI案105 ⑥）・v1236'), j = src.indexOf('})(window, document);', i); assert.ok(i > 0 && j > i); return src.slice(i, j + 21); })();
const NTUI = (() => { const i = src.indexOf('\nfunction ntUiRefresh('); assert.ok(i > 0); return src.slice(i, src.indexOf('\n}\n', i) + 3); })();   // v1152 の通知の道の中（関数で読む人・REST の人の両方が呼ぶ）
const J = v => JSON.parse(JSON.stringify(v ?? null));

function el(id) { return { id, innerHTML: '', style: {}, textContent: '', classList: { add() {}, remove() {} }, contains: () => false }; }
function harness({ notes = [], chat = null, me = 'Server Lead', storeLogin = false } = {}) {
  const els = { 'notif-panel': el('notif-panel'), 'notif-badge': el('notif-badge'), 'topbar-notif': el('topbar-notif'), 'nav-bar': el('nav-bar') };
  const store = new Map(), toasts = [], pages = [], reads = [];
  const c = {
    console, JSON, Date, Math, Array, Object, String, Number, RegExp,
    curUserName: me, curRole: 'g3', curStoreLogin: storeLogin, curPage: 'dashboard',
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
    document: { getElementById: id => els[id] || null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {}, body: {}, createElement: () => el('x') },
    window: { getComputedStyle: () => ({ zoom: '1' }) },
    setTimeout: () => 0, clearTimeout() {},
    t: ja => ja, escapeHtml: s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
    notifIcon: () => ({ icon: 'ti-bell', col: '#555' }), navChildAllowed: () => true,
    myNotifs: () => c._notes.filter(n => n.toUser === c.curUserName || !n.toUser), getNotifs: () => c._notes,
    markNotifRead: id => { reads.push(id); const n = c._notes.find(x => x.id === id); if (n && n.readBy.indexOf(c.curUserName) < 0) n.readBy.push(c.curUserName); },
    markAllNotifRead() {}, myUnreadCount: () => 0, showToast: (m, k) => toasts.push([k, m]), go: p => pages.push(p),
    chatUnreadThreads: () => c._chat, mrArr: x => (Array.isArray(x) ? x : []), _mr: {},
    rbApplyNotifFocus() {}, invQbApplyNotifFocus() {},
    _notes: notes, _chat: chat,
  };
  vm.createContext(c);
  vm.runInContext(NC + NTUI, c);
  const told = [];
  c.ncToast = o => told.push({ title: o.title, sub: o.sub, av: o.av });
  return { c, els, store, toasts, pages, reads, told };
}
const N = (id, o = {}) => ({ id, title: 't-' + id, text: 'x', toUser: 'Server Lead', at: '2026-11-27T20:00:00.000Z', readBy: [], ackBy: [], ...o });
const MR = (id, reply, o = {}) => N(id, { type: 'mr_reply', title: 'AM が返信しました：人件費率', text: 'ToriTon ・ 2026年10月', by: 'Yuki', page: 'mid_review',
  mr: { env: 'live', store_id: 'F01', ym: '2026-10', target: 'cur:labor', reply_id: reply, sub_no: 2, kind: 'reply', role: 'am' }, ...o });
const CHAT = (o = {}) => ({ locked: false, total: 5, mention: 1, list: [
  { id: 'th-dm', kind: 'dm', title: 'Yuki', unread: 2, mention: 0, at: '2026-11-27T21:00:00Z', from: 'Yuki' },
  { id: 'th-gr', kind: 'group', title: 'ToriTon 厨房', unread: 3, mention: 1, at: '2026-11-27T22:00:00Z', from: 'Ken' }], ...o });

test('counts: the bell is unread notices plus conversations with unread; a lost reply and removed rows are not counted; locked chat is 1', () => {
  const H = harness({ notes: [MR('m1', 'r1'), MR('m2', 'r2'), MR('m3', 'r3'), N('o1'), N('o2', { readBy: ['Server Lead'] }), N('h1'), N('x', { toUser: 'Someone' })], chat: CHAT() });
  H.store.set('nc_lost_Server Lead', JSON.stringify(['m3']));
  H.store.set('nc_hidden_Server Lead', JSON.stringify(['h1']));
  assert.deepEqual(J(H.c.ncCounts()), { mr: 2, other: 1, chat: 2, total: 5 });
  H.c._chat = CHAT({ locked: true, list: [] });
  assert.deepEqual(J(H.c.ncCounts()), { mr: 2, other: 1, chat: 1, total: 4 }, 'locked: one, whatever the number of conversations');
  H.c._chat = CHAT({ locked: true, total: 0, list: [] });
  assert.equal(H.c.ncCounts().chat, 0);
  H.c._chat = null;
  assert.equal(H.c.ncCounts().chat, 0, 'no chat (store login, not started)');
  H.c.renderNotifBell();
  assert.equal(H.els['notif-badge'].textContent, '3');
});

test('the nav: each notice is counted once on the tab it opens', () => {
  const H = harness({ notes: [MR('m1', 'r1'), N('o1'), N('o2')], chat: CHAT() });
  const mgr = [{ id: 'g_pl', children: ['budget', 'mid_review'] }, { id: 'g_wc', children: ['tasks', 'lala'] }];
  assert.deepEqual(J(H.c.ncNavParts(mgr).byPage), { mid_review: 1, tasks: 4 });
  const noTasks = [{ id: 'a', children: ['mid_review'] }, { id: 'b', children: ['notifications'] }];
  assert.deepEqual(J(H.c.ncNavParts(noTasks).byPage), { mid_review: 1, notifications: 2 }, 'chat has no tab here (the chat button shows it)');
  const crew = [{ id: 'g_mypage', children: ['mypage'] }, { id: 'g_chat', children: ['chat'] }];
  assert.deepEqual(J(H.c.ncNavParts(crew).byPage), {}, 'Crew: chat is counted by the chat page itself (navBadgeCount)');
  const both = [{ id: 'w', children: ['tasks'] }, { id: 'c', children: ['chat'] }];
  assert.equal(H.c.ncNavParts(both).byPage.tasks, 2, 'with a chat page the chat count is not added to tasks too');
});

test('the notification center: sections, filters, chat rows without text, locked rows say nothing about who; opening reads nothing', () => {
  const H = harness({ notes: [MR('m1', 'r1'), N('o1', { title: '休暇の申請' }), N('o2', { title: '承認されました', readBy: ['Server Lead'] }), MR('m3', 'r3')], chat: CHAT() });
  H.store.set('nc_lost_Server Lead', JSON.stringify(['m3']));
  H.c.renderNotifPanel();
  let h = H.els['notif-panel'].innerHTML;
  assert.match(h, /<b class="nc-ttl">通知<\/b>/);
  for (const s of ['すべて', '中間レビュー', 'チャット', 'そのほか']) assert.match(h, new RegExp('class="nc-sg[^"]*"[^>]*>' + s));
  assert.match(h, /nc-sg on"[^>]*>すべて<span class="nv-cnt">4</, 'all: 1 mid-review + 1 other + 2 conversations');
  assert.match(h, /<div class="nc-sec">未読<\/div>/); assert.match(h, /<div class="nc-sec">既読<\/div>/);
  assert.ok(h.indexOf('AM が返信しました：人件費率') < h.indexOf('<div class="nc-sec">既読'), 'the reply is unread');
  assert.match(h, /nc-kind nc-k-mr">中間レビュー<\/span>ToriTon ・ 2026年10月/);
  assert.match(h, /この返信は見られなくなりました/); assert.match(h, /一覧から消す/);
  assert.match(h, /Yuki[\s\S]*新しいメッセージ 2 件/); assert.match(h, /ToriTon 厨房<span class="nc-at">@あなた<\/span>/); assert.match(h, /最後：Ken ・ 3 件/);
  assert.ok(h.indexOf('ToriTon 厨房') < h.indexOf('>Yuki<'), 'newest conversation first');
  assert.ok(h.indexOf('>Yuki<') < h.indexOf('人件費率'), 'notices and conversations in one list, newest first');
  assert.match(h, /開いただけでは既読にしません/);
  assert.deepEqual(H.reads, [], 'opening the list reads nothing');
  H.c.ncSetFlt('mr'); h = H.els['notif-panel'].innerHTML;
  assert.doesNotMatch(h, /ToriTon 厨房|休暇の申請/); assert.match(h, /人件費率/);
  H.c.ncSetFlt('chat'); h = H.els['notif-panel'].innerHTML;
  assert.doesNotMatch(h, /人件費率|休暇の申請/); assert.match(h, /ToriTon 厨房/);
  H.c.ncSetFlt('other'); h = H.els['notif-panel'].innerHTML;
  assert.doesNotMatch(h, /人件費率|ToriTon 厨房/); assert.match(h, /休暇の申請/);
  H.c.ncSetFlt('nope'); assert.equal(vm.runInContext('_ncFlt', H.c), 'other');
  // locked chat: one row, no names
  H.c.ncSetFlt('all'); H.c._chat = CHAT({ locked: true, list: [] }); H.c.renderNotifPanel(); h = H.els['notif-panel'].innerHTML;
  assert.match(h, /新着メッセージがあります/); assert.doesNotMatch(h, /ToriTon 厨房|Yuki<|Ken/);
  // nothing at all
  const E = harness({ notes: [], chat: null }); E.c.renderNotifPanel();
  assert.match(E.els['notif-panel'].innerHTML, /通知はありません/);
});

test('a mid-review notice opens the store, month, submission and reply without reading it; a reply on screen is read; one you cannot see is lost', () => {
  const H = harness({ notes: [MR('m1', 'r1'), MR('m2', 'r2')], chat: null });
  H.c.ncOpen('m1');
  assert.deepEqual(H.reads, [], 'not read by opening');
  assert.deepEqual(H.pages, ['mid_review']);
  const m = J(vm.runInContext('_mr', H.c));
  assert.deepEqual([m.env, m.ym, m.view, m.subNo, m.ntFocus], ['live', '2026-10', { id: 'F01' }, 2, { reply: 'r1', store: 'F01', ym: '2026-10', ids: ['m1'] }]);
  H.c.onNotifClick('m2');
  assert.deepEqual(H.reads, [], 'the old click path does not read it either');
  // the store page: one bar for the two unread replies there; reading one keeps it marked new while on the page
  const R = { store: { store_id: 'F01' }, ym: '2026-10', replies: [{ id: 'r1' }, { id: 'r2' }, { id: 'r9' }] };
  assert.match(H.c.ncMrBarHtml(R), /新しい返信 2 件[\s\S]*次の新しい返信へ ↓/);
  H.c.ncMarkMrRead('r1');
  assert.deepEqual(H.reads, ['m1']);
  assert.equal(H.c.ncMrIsNew('r1'), true, 'still marked new on this page');
  assert.equal(H.c.ncMrIsNew('r9'), false);
  assert.equal(H.c.ncCounts().mr, 1);
  // another store / month: nothing
  assert.equal(H.c.ncMrBarHtml({ store: { store_id: 'F02' }, ym: '2026-10', replies: [{ id: 'r2' }] }), '');
  // a bad target is not opened
  const B = harness({ notes: [MR('b1', 'r1', { mr: { store_id: 'F01;x', ym: '2026-10', reply_id: 'r1' } })] });
  B.c.ncOpen('b1'); assert.deepEqual(B.pages, []);
  // access gone: marked lost and read, the count drops, a warning says so
  const L = harness({ notes: [MR('l1', 'r1')] });
  L.c.mrCanSee = () => false;
  L.c.ncOpen('l1');
  assert.deepEqual([L.pages, L.reads, L.c.ncCounts().mr], [[], ['l1'], 0]);
  assert.match(L.toasts.at(-1)[1], /見られなくなりました/);
});

test('arrivals: a chat notice names the sender and the conversation (never the text); locked or a store login says only that there is something', () => {
  const H = harness({ chat: CHAT() });
  H.c.ncChatArrived({ id: 'th-dm', kind: 'dm', title: 'Yuki', from: 'Yuki', mention: false }, false);
  H.c.ncChatArrived({ id: 'th-gr', kind: 'group', title: 'ToriTon 厨房', from: 'Ken', mention: true }, false);
  H.c.ncChatArrived({ id: 'th-gr', kind: 'group', title: 'ToriTon 厨房', from: 'Ken' }, true);
  assert.deepEqual(H.told.map(x => [x.title, x.sub]), [['Yuki から新しいメッセージ', 'DM'], ['Ken（ToriTon 厨房）に新しいメッセージ', 'グループ ・ @あなた'], ['新着メッセージがあります', '']]);
  const S = harness({ chat: CHAT(), storeLogin: true });
  S.c.ncChatArrived({ id: 'th-dm', kind: 'dm', title: 'Yuki', from: 'Yuki' }, false);
  assert.deepEqual(S.told.map(x => x.title), ['新着メッセージがあります']);
  // a new mid-review reply while signed in: the small notice with the title; other notices keep the old toast
  const M = harness({ notes: [N('o0')] });
  const before = M.c.ncUnreadIds();
  M.c._notes.push(MR('m9', 'r9'));
  M.c.ntUiRefresh(true, before);
  assert.deepEqual(M.told.map(x => [x.title, x.sub, x.av]), [['AM が返信しました：人件費率', 'ToriTon ・ 2026年10月', 'AM']]);
  const before2 = M.c.ncUnreadIds(); M.c._notes.push(N('o9'));
  M.c.ntUiRefresh(true, before2);
  assert.deepEqual(M.toasts.at(-1), ['info', '新しい通知があります']);
});

test('buildNav: the top nav shows a round count on the icon, the second row a square count, and the menu button a dot', () => {
  const nav = el('nav-bar'), sub = el('subnav-bar');
  const groups = [{ id: 'g_pl', label: '予実', icon: 'ti-chart-bar', children: ['budget', 'mid_review'] }, { id: 'g_wc', label: 'ワークセンター', icon: 'ti-layout-kanban', children: ['tasks'] },
    { id: 'g_my', label: 'マイページ', icon: 'ti-user', children: ['mypage'] }];
  const c = {
    console, curGroup: 'g_pl', curPage: 'mid_review', window: {},
    document: { getElementById: id => ({ 'nav-bar': nav, 'subnav-bar': sub })[id] || null },
    groupsForRole: () => groups, groupOfPage: () => groups[0], navChildAllowed: () => true, navLabelEn: s => s, t: ja => ja,
    navItemById: id => ({ id, label: { budget: '予算', mid_review: '中間レビュー', tasks: 'ワークセンター', mypage: 'マイページ' }[id], icon: 'ti-x' }),
    navBadgeCount: pid => (pid === 'tasks' ? 1 : 0),
    ncNavParts: () => ({ byPage: { mid_review: 3, tasks: 2 }, counts: {} }),
  };
  vm.createContext(c); vm.runInContext(NAV, c);
  c.buildNav();
  const h = nav.innerHTML;
  assert.match(h, /class="nav-btn nv-all"[\s\S]*?<b class="nv-bub"/, 'the menu button has a dot');
  assert.match(h, /class="nav-btn active" data-g="g_pl"[^>]*><span class="nv-ico nv-hb"><i class="ti ti-chart-bar"><\/i><b class="nv-bub" aria-label="未読 3">3<\/b><\/span>予実/);
  assert.match(h, /data-g="g_wc"[^>]*><span class="nv-ico nv-hb"><i class="ti ti-layout-kanban"><\/i><b class="nv-bub" aria-label="未読 3">3<\/b>/, 'a one-page tab: its own count (1) + notices (2)');
  assert.match(h, /data-g="g_my"[^>]*><span class="nv-ico"><i class="ti ti-user"><\/i><\/span>マイページ/, 'no count, no bubble');
  assert.doesNotMatch(h, /nv-more|その他/, 'v1236：「その他」は無い（大タブはいつも全部）');
  assert.match(sub.innerHTML, /subnav-chip active" onclick="go\('mid_review'\)"><i class="ti ti-x"><\/i>中間レビュー<span class="nv-cnt">3<\/span>/);
  assert.match(sub.innerHTML, /go\('budget'\)"><i class="ti ti-x"><\/i>予算<\/button>/);
  assert.equal(c._navBubHtml(120), '<b class="nv-bub" aria-label="未読 120">99+</b>');
  // without the notification module the nav still builds (counts from navBadgeCount only)
  delete c.ncNavParts; c.buildNav();
  assert.doesNotMatch(nav.innerHTML, /data-g="g_pl"[^>]*><span class="nv-ico"><i class="ti ti-chart-bar"><\/i><b/);
});

test('static: the panel is a drawer, logout clears it, login checks once, the bell no longer marks read on open, no push or email', () => {
  assert.match(src, /<div id="notif-panel" class="nc-drawer" role="dialog" aria-label="通知" style="display:none"><\/div>/);
  assert.equal((src.match(/if\(typeof ncOnLogout==='function'\) ncOnLogout\(\);/g) || []).length, 1, 'logout (one copy from v1281)');
  assert.match(src, /ncAfterLogin\(\)/);
  assert.doesNotMatch(NC, /Notification\.requestPermission|pushManager|showNotification|sendEmail|mailto:/);
  const panel = cut('\nfunction toggleNotifPanel(', '\nfunction notifOutside(');
  assert.doesNotMatch(panel, /markNotifRead|markAllNotifRead/, 'opening the bell reads nothing');
});

// v1236（11/28「N1 P2・N2 PB・N3 今まで通りが理想」）：大タブは隠さない。入らないときだけ順に詰め、右側は入るかぎり今のまま
test('v1236 fit: nothing is hidden; it squeezes one step at a time only while the bar does not fit; the phone keeps the bar as it is', () => {
  const SAVE = { 'nv-c1': 100, 'nv-c2': 120, 'nv-c3': 45, 'nv-c4': 60, 'nv-c5': 50 };
  function run(width, isPc = true) {
    const cls = new Set(), navCls = new Set();
    const classList = set => ({ add: c => set.add(c), remove: c => set.delete(c), contains: c => set.has(c) });
    const btns = [1, 2, 3].map(i => ({ hidden: i === 3, className: 'nav-btn', getAttribute: () => 'g' + i }));
    const right = { cls: 'topbar-right' };
    const bar = { classList: classList(cls), parentNode: null, scrollWidth: 1000, clientWidth: 1000, querySelector: q => (q === '.topbar-right' ? right : null),
      insertBefore(el) { el.parentNode = bar; } };
    const shell = { insertBefore(el) { el.parentNode = shell; } }; bar.parentNode = shell;
    const nav = { parentNode: shell, classList: classList(navCls), querySelectorAll: () => btns, clientWidth: width,
      get scrollWidth() { let w = 900; for (const c of cls) w -= SAVE[c] || 0; return w; } };
    const c = { console, setTimeout: () => 0, clearTimeout() {}, t: ja => ja, escapeHtml: s => s,
      document: { getElementById: id => (id === 'nav-bar' ? nav : null), querySelector: q => (q === '#app-shell > .topbar' ? bar : null), querySelectorAll: () => [], createElement: () => ({}), body: {} },
      window: null };
    c.window = { matchMedia: () => ({ matches: isPc, addEventListener() {} }), addEventListener() {} };
    vm.createContext(c); vm.runInContext(FNAV, c);
    const N = c.window.FUNERGY_NAV;
    N.place();
    const lv = N.fit();
    return { lv, cls: [...cls].sort(), scroll: navCls.has('nv-scroll'), hidden: btns.filter(b => b.hidden).length, inBar: nav.parentNode === bar, api: Object.keys(N).sort() };
  }
  const wide = run(1000);
  assert.deepEqual([wide.lv, wide.cls, wide.scroll, wide.hidden, wide.inBar], [0, [], false, 0, true], 'fits: the right side stays as it is (no class)');
  assert.deepEqual(run(850).cls, ['nv-c1'], 'first the tabs get tighter');
  assert.deepEqual(run(700).cls, ['nv-c1', 'nv-c2'], 'then save / sync / check become marks');
  assert.deepEqual(run(580).lv, 4);
  const narrow = run(500);
  assert.deepEqual([narrow.lv, narrow.cls.length, narrow.scroll, narrow.hidden], [6, 5, true, 0], 'last: the tab row scrolls; still nothing hidden');
  const phone = run(390, false);
  assert.deepEqual([phone.lv, phone.cls, phone.inBar], [0, [], false], 'phone / tablet: the tabs stay in their own row under the bar');
  assert.deepEqual(wide.api, ['after', 'closeSheet', 'fit', 'menuBtn', 'place', 'sheet'], 'no "more" menu any more');
});

test('v1236 static: one 52px bar on PC (tabs as icon over name), the phone row is pinned under the bar, and what stops on the page stops under --stk', () => {
  assert.match(src, /\.topbar > \.nav-bar \.nav-btn \{ flex-direction:column; justify-content:center; gap:3px; font-size:11\.5px;/);
  // v1280（UI案122 の 5 A）：スマホ・タブレットの上のナビは 1 段。タブの段は出さず「メニュー」から
  assert.match(src, /@media \(max-width:1023px\) \{\n  #app-shell \{ --stk:108px; \}\n  #app-shell > \.nav-bar \{ display:none; \}/); assert.match(src, /\.nv-menu \{ display:none; \}/);
  assert.match(src, /#app-shell \{ --stk:52px; \}/);
  // v1280（UI案122）：下に店と期間の帯が 1 段（PC 46px・スマホ 56px）。止まる位置はその下
  assert.match(src, /#app-shell \{ --stk:98px; \}\n#app-shell\.sw-off \{ --stk:52px; \}/); assert.match(src, /  #app-shell \{ --stk:108px; \}/);
  for (const re of [/\.ac-nav\{position:sticky;top:var\(--stk, 52px\);/, /table\[data-stickh\] > thead > tr > th \{ position:sticky; top:var\(--stk, 52px\);/, /\.nc-mrbar \{ position:sticky; top:calc\(var\(--stk, 52px\) \+ 8px\);/,
    /\.bud-day-side\{[^}]*top:calc\(var\(--stk, 52px\) \+ 12px\)\}/, /scroll-margin-top:calc\(var\(--stk, 52px\) \+ 18px\)/])
    assert.match(src, re);
  assert.equal((src.match(/position:sticky;top:var\(--stk, 52px\);z-index:30;/g) || []).length, 1, 'the meeting header (v1279: the older one nobody called is gone)');
  assert.doesNotMatch(src, /FUNERGY_NAV\.more|class="nav-btn nv-more"|\.nv-pop \{/);
  assert.match(src, /\.topbar > \.nav-bar \{ flex:1 1 auto; min-width:0; height:52px;/, 'the bar stays 52px');
  assert.match(src, /<div class="topbar-logo">F<span class="tl-rest">unergy<\/span><span>\+<\/span><\/div>/, 'the logo reads Funergy+ as before; F+ only when squeezed');
  assert.doesNotMatch(src.slice(src.indexOf('/* ===== v1236'), src.indexOf('/* ===== v1235（UI案105 ⑦）')), /font-size:0/, 'no font-size:0 (a minimum font size in the browser can keep the text)');
});
