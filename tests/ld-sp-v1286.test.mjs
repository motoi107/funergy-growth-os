// UI案125（Moto 2026-12-30 19:01 HST「１ A ２ 出す ３ 出す」）: lunch and dinner on the phone's 予実 (a summary, two lines a day, three columns for a day) and on the Q / year /
// all-store screens. The app's own functions run on made-up stores: takeout is taken out of lunch and dinner for the budget, nothing is counted twice, a store without lunch
// has no lunch line, a month without labor records does not lower the labor %, and the PC list keeps its columns.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const H = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'), SW = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const cut = (a, b) => { const i = H.indexOf(a), j = H.indexOf(b, i); assert.ok(i > 0 && j > i, a); return H.slice(i, j); };
const CODE = cut('function ldAgg(storeId, dates){', 'function ldBars(a){') + cut('function ldBars(a){', '/* ランチ・ディナーのまとめ（UI案32-1）。') + cut('function ldDays(yms){', '/* 日次一覧のセルの下に L・D を小さく')
  + cut('function _ldM0(x){', '\n').replace(/^/, '') + '\n';
const plain = h => h.replace(/<[^>]*>/g, '|').replace(/\|[\s|]*/g, '|');

function world({ lang = 'ja', today = '2026-12-04' } = {}) {
  const S = { K: { id: 'K', name: 'Bowl shop', type: 'bowls' }, D: { id: 'D', name: 'Dinner shop', type: 'guest' }, N: { id: 'N', name: 'No budget', type: 'guest' } };
  const day = (l, d, x = {}) => ({ actual: l + d, lunchSales: l, dinnerSales: d, toLunchSales: x.tl || 0, toDinnerSales: x.td || 0, lg: x.lg || 0, dg: x.dg || 0, firstTimeBowlsLunch: x.lf || 0, repeatBowlsLunch: x.lr || 0, firstTimeBowlsDinner: x.df || 0, repeatBowlsDinner: x.dr || 0, firstTimeBowls: (x.lf || 0) + (x.df || 0), repeatBowls: (x.lr || 0) + (x.dr || 0) });
  const DA = {
    K: { '2026-12-01': day(1100, 1900, { tl: 100, td: 200, lg: 40, dg: 60, lf: 30, lr: 10, df: 40, dr: 20 }), '2026-12-02': day(900, 2100, { tl: 0, td: 100, lg: 30, dg: 70, lf: 24, lr: 6, df: 49, dr: 21 }), '2026-12-03': day(0, 2000, { dg: 60, df: 45, dr: 15 }), '2026-12-04': day(800, 0, { lg: 25 }), '2026-11-30': day(1000, 1000, { lg: 40, dg: 40 }) },
    D: { '2026-12-01': day(0, 3000, { dg: 60 }), '2026-12-02': day(40, 2960, { dg: 60 }), '2026-12-03': day(0, 3300, { dg: 66 }) },
    N: { '2026-12-01': day(500, 500, { lg: 20, dg: 20 }) } };
  const BUD = { K: { l: 1000, d: 2000, t: 300 }, D: { l: 0, d: 3200, t: 0 } }, labor = { K: { hL: 10, hD: 20, cL: 200, cD: 400 }, D: { hL: 5, hD: 20, cL: 100, cD: 400 } };
  const c = { console, Math, Number, String, Object, JSON, isFinite, parseInt, Date, setTimeout: () => 0,
    t: (j, e) => lang === 'en' ? e : j, escapeHtml: x => String(x), STORES: Object.values(S), curYm: () => today.slice(0, 7), bizYm: () => today.slice(0, 7), bizToday: () => today, _mdMemo: (n, k, f) => f(),
    daysOfYm: ym => Array.from({ length: ym.endsWith('12') ? 31 : 30 }, (_, i) => ({ date: ym + '-' + String(i + 1).padStart(2, '0'), day: i + 1 })), _daRO: id => DA[id] || {}, salesActualForDay: (s, d, r) => r,
    guestCountType: id => S[id].type, ldGuests: (s, r) => ({ L: r.lg || 0, D: r.dg || 0, T: (r.lg || 0) + (r.dg || 0) }),
    meetingBudgetPlan: (id, ym) => { const b = BUD[id], o = { days: {} }; c.daysOfYm(ym).forEach(d => { o.days[d.date] = b ? { sales: b.l + b.d + b.t, complete: !b.bad, segments: { lunch: { s: b.l }, dinner: { s: b.d }, takeout: { s: b.t } } } : { sales: 0, complete: false, segments: { lunch: { s: 0 }, dinner: { s: 0 }, takeout: { s: 0 } } }; }); return o; },
    tipForDay: (s, d) => { const r = DA[s][d] || {}, l = r.lunchSales || 0, e = r.dinnerSales || 0; return { total: (l + e) * .2, lunchTotal: l * .2, dinnerTotal: e * .2, lunchOff: false }; },
    ldLaborDay: s => labor[s] ? { ...labor[s] } : { hL: 0, hD: 0, cL: 0, cD: 0 }, laborCoreForYm: s => ({ total: labor[s] ? 1800 : 900, sales: 0 }),
    _ldPs: v => (v == null || !isFinite(v)) ? '—' : v.toFixed(1) + '%', _ldPct: (a, b) => (b > 0 && a != null) ? a / b * 100 : null, _ldN1: x => (Math.round(x * 10) / 10).toFixed(1),
    statusFromPct: p => p >= 100 ? 'good' : p >= 90 ? 'warn' : 'danger', budDayMark: k => k ? '<span class="bud-dk ' + k + '">' + k + '</span>' : '', renderPage() {}, _budDayKeepRow() {}, _budDayPick: '', curPage: 'budget' };
  vm.createContext(c); vm.runInContext(CODE, c); return { c, S, DA, BUD, labor };
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.005, a + ' ≠ ' + b);

test('the budget is compared dine-in to dine-in, takeout apart, through yesterday, and the parts add up', () => {
  const { c } = world(), r = c.ldBudCmp('K', c.ldDays(['2026-12']));
  assert.equal(r.n, 3); near(r.L.a, 1000 + 900); near(r.D.a, 1700 + 2000 + 2000); near(r.TO.a, 400); near(r.T.a, 8000); near(r.L.a + r.D.a + r.TO.a, r.T.a); near(r.L.b + r.D.b + r.TO.b, r.T.b); near(r.T.b, 9900);
  assert.deepEqual([...r.dL], ['2026-12-01', '2026-12-02']); assert.equal(r.dD.length, 3);
});

test('a store without lunch: no lunch line, a stray lunch sale stays in the day; a store with lunch keeps the line on a day without it', () => {
  const { c } = world(); assert.deepEqual({ ...c.ldHas('K', '2026-12') }, { L: true, D: true }); assert.deepEqual({ ...c.ldHas('D', '2026-12') }, { L: false, D: true });
  const x = { tf: { total: 600, lunchTotal: 8, dinnerTotal: 592 }, lw: 100, dw: 400, lh: 5, dh: 20, h: 25, cost: 700, lf: 0, lr: 0, df: 40, dr: 20, first: 40, rep: 20 };
  const p = c.ldDayParts('D', '2026-12-02', x); assert.equal(p.showL, false); assert.equal(p.D.sales, 3000); assert.equal(p.D.cost, 700); assert.equal(p.D.h, 25); assert.equal(p.mix, 40);
  const k = c.ldDayParts('K', '2026-12-03', x); assert.equal(k.showL, true); assert.equal(k.D.cost, 700, 'one part only: the whole day of labor');
  const h = plain(c.budDaySp({ day: 3, dow: '木', bud: 3300, act: 2000, hasAct: true, rate: 61 }, k, { kind: 'miss', rr: true })); assert.match(h, /ランチ\|なし/); assert.match(h, /ディナー\|\$2,000\|60\|\$33\.3\|33%/); assert.doesNotMatch(h, /miss/, 'the percentage already says it');
  const both = c.ldDayParts('K', '2026-12-01', { tf: c.tipForDay('K', '2026-12-01'), lw: 200, dw: 400, lh: 10, dh: 20, h: 30, cost: 900, lf: 30, lr: 10, df: 40, dr: 20, first: 70, rep: 30 });
  near(both.L.cost + both.D.cost, 900); const g = plain(c.budDaySp({ day: 1, dow: '火', bud: 3300, act: 3000, hasAct: true, rate: 91 }, both, { kind: 'watch', rr: true }));
  assert.match(g, /ランチ\|\$1,100\|40\|\$27\.5\|25%\|20%\|27%/); assert.match(g, /ディナー\|\$1,900\|60\|\$31\.7\|33%\|20%\|32%/); assert.match(g, /予算 \$3,300\|91%/);
});

test('the summary: three columns, the shortfall by part, one column for a dinner-only store, English says the same', () => {
  const { c, S } = world(), h = plain(c.ldMonthTop(S.K, c.daysOfYm('2026-12')));
  assert.match(h, /ランチとディナー\|前日まで 3日/); assert.match(h, /売上\|\$2,000\|1日 \$1,000\|\$6,000\|1日 \$2,000\|\$8,000/); assert.match(h, /予算比\|63\.3%\|−\$1,100\|95\.0%\|−\$300\|80\.8%\|−\$1,900/); assert.match(h, /丼数\|70\|/);
  assert.match(h, /テイクアウトは \|44\.4%\|（−\$500）/); assert.match(h, /リピート率\|22\.9%\|29\.5%\|/); near(c.ldGather([S.K], ['2026-12']).T.laborRate, 1800 / 8000 * 100);
  const d = c.ldMonthTop(S.D, c.daysOfYm('2026-12')); assert.match(d, /<h3>ディナー<\/h3>/); assert.doesNotMatch(d, /<table class="ldk-t/); assert.match(plain(d), /\$9,300\|.*96\.9%.*ランチの時間の売上 \$40 を含みます/);
  const en = world({ lang: 'en' }), e = plain(en.c.ldMonthTop(en.S.K, en.c.daysOfYm('2026-12'))); assert.match(e, /Lunch & dinner/); assert.match(e, /63\.3%\|−\$1,100/); assert.doesNotMatch(e, /[ぁ-んァ-ヶ一-龠]/);
});

test('all stores: days are calendar days, a store without a budget is out of the comparison, a store without labor records out of the labor %', () => {
  const { c, S } = world(), M = c.ldGather([S.K, S.D, S.N], ['2026-12']); assert.equal(M.T.nd, 3); near(M.T.sales, 18300); near(M.T.c.a, 17300); near(M.T.c.b, 19500); assert.deepEqual([...M.noBud], ['No budget']);
  assert.equal(M.labMiss.map(x => x.s).join(), 'N'); near(M.T.laborRate, 3600 / 17300 * 100); near(M.L.sales + M.D.sales, M.T.sales);
  const h = plain(c.ldPeriodTop([S.K, S.D, S.N], ['2026-12'], {})); assert.match(h, /店ごと/); assert.match(h, /Dinner shop\|なし\|\$9,260\|/); assert.match(h, /予算の無い店（No budget）は予算比に入れていません/); assert.match(h, /勤怠の記録がそろっていない No budget の月は、人件費率に入れていません/); assert.match(h, /Totoya は丼数/);
});

test('a budget without the split: the day only; several months; months to come and before the budget are left out', () => {
  const w = world(); w.BUD.K.bad = true; const M = w.c.ldGather([w.S.K], ['2026-12']); assert.equal(M.L.c.b, 0); near(M.T.c.b, 9900); assert.match(plain(w.c.ldTopCard(M, {})), /内訳が無い月（1 か月）/);
  const v = world(), q = v.c.ldGather([v.S.K], ['2026-11', '2026-12', '2027-01'], { cmpFrom: '2026-12' }); assert.deepEqual([...q.yms], ['2026-11', '2026-12']); assert.deepEqual([...q.cyms], ['2026-12']); near(q.T.sales, 10000); near(q.T.c.a, 8000);
  assert.match(plain(v.c.ldPeriodTop([v.S.K], ['2026-11', '2026-12'], { cmpFrom: '2026-12', wait: 2 })), /11〜12月（前日まで）.*予算比は予算のある 12月 だけ。.*ほかの 2 か月は読み込み中/);
});

test('one day on the phone: lunch, dinner and the day side by side; today is not judged', () => {
  const { c } = world(), x = { storeId: 'K', date: '2026-12-01', bud: 3300, act: 3000, rate: 91, cumRate: 91, guestLabel: '丼数', rr: true, ld: c.ldDayParts('K', '2026-12-01', { tf: c.tipForDay('K', '2026-12-01'), lw: 200, dw: 400, lh: 10, dh: 20, h: 30, cost: 900, lf: 30, lr: 10, df: 40, dr: 20, first: 70, rep: 30 }) };
  const h = plain(c.budDayLd(x)); assert.match(h, /売上\|\$1,100\|TO \$100\|\$1,900\|TO \$200\|\$3,000\|TO \$300/); assert.match(h, /予算比\|100\.0%\|予算 \$1,000\|85\.0%\|予算 \$2,000\|90\.9%\|予算 \$3,300/); assert.match(h, /労働時間\|10\.0h\|1hで \$110\|20\.0h/); assert.match(h, /累計達成率 91%/);
  const y = plain(c.budDayLd({ ...x, date: '2026-12-04', act: 800, rate: 24, today: true, ld: c.ldDayParts('K', '2026-12-04', { tf: null, lw: 1, dw: 0, lh: 9, dh: 0, h: 9, cost: 90, lf: 0, lr: 0, df: 0, dr: 0, first: 0, rep: 0, today: true }) })); assert.match(y, /予算比\|—\|予算 \$1,000/); assert.doesNotMatch(y, /24/);
  c.budDayStep('2026-12-04', 1); assert.equal(c._budDayPick, '', 'not past today'); c.budDayStep('2026-12-01', -1); assert.equal(c._budDayPick, '', 'not into another month'); c.budDayStep('2026-12-01', 1); assert.equal(c._budDayPick, '2026-12-02');
});

test('where it is shown: the phone list and card only up to 767px, the PC list keeps every column, Q / year / all stores have the card, reading only', () => {
  const css = H.slice(H.indexOf('/* v1286（UI案125）：ランチとディナー'), H.indexOf('/* スマホ：押す所は縦 44px 以上（表の中の小さいボタンは 40px） */')), ph = css.slice(css.indexOf('/* スマホ：日次一覧は 1 日 1 枠'));
  assert.match(css, /\.ldk-sp, \.bd-sp, \.sp-cols, \.bud-dd-nav, \.bud-dd-top, \.bud-dd-t, \.bud-dd-n \{ display:none; \}/); assert.match(ph, /@media \(max-width:767px\)[\s\S]*td\.bd-sp \{ display:block;/); assert.match(ph, /\.bud-ld-box, \.bud-dl-sum \{ display:none; \}/);
  for (const k of ["t('L売上','L Sales')", "t('D売上','D Sales')", 'class="bud-ld bd-l"', 'ldSummaryCard(scopeStores[0], days)']) assert.ok(H.includes(k), k);
  for (const k of ["{id:'ld-all'}", "{id:'ld-q', kick:", "{id:'ld-year', wait:_ldW, kick:", 'html += ldMonthTop(scopeStores[0], days);']) assert.equal(H.split(k).length, 2, k);
  const mine = cut('function ldDays(yms){', '/* 日次一覧のセルの下に L・D を小さく'); assert.doesNotMatch(mine, /lsSet|setDailyActuals|saveBudgets|supa(Push|Save)|fetch\(/);
  const v = H.match(/const APP_VERSION = '(\d+)'/)[1]; assert.ok(+v >= 1286); assert.equal(SW.match(/const SW_BUILD = '(\d+)'/)[1], v);
});
