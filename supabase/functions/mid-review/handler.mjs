// mid-review: the 中間レビュー API, v2 (段階 4・UI案44 B案). Spec: docs/MID_REVIEW_V2_JA.md.
// Two ways in, decided here and nowhere else: the PIN sign-in's mark checked by deps.verifyPin (via 'pin', the only way
// the app uses since v1122) or a Supabase Auth sign-in (via 'email'). The database (mr_members, mr_can) decides the role, the stores and every permission.
// The browser's own idea of its role, its sign-in or its actor is never used. Store publication and notices stay off.

const ROLES = ['ceo', 'gm', 'am', 'chef', 'staff'];

export function postgrestDb({ fetch, url, key }) {
  const h = { apikey: key, authorization: 'Bearer ' + key, 'content-type': 'application/json' };
  return {
    async rpc(name, p) {
      if (!/^mr_[a-z0-9_]+$/.test(name)) throw new Error('bad_rpc');
      const r = await fetch(`${url}/rest/v1/rpc/${name}`, { method: 'POST', headers: h, body: JSON.stringify({ p: p ?? {} }) });
      const t = await r.text();
      // (long enough for the list of missing items after 'incomplete')
      if (!r.ok) { let m = t; try { m = JSON.parse(t).message || t; } catch { /* keep text */ } const e = new Error(String(m).slice(0, 4000)); e.status = r.status; throw e; }
      return t ? JSON.parse(t) : null;
    },
  };
}

// Error text that may reach logs: no tokens or keys.
const safeErr = e => String((e && (e.code || e.message)) || e || 'error').replace(/(key|token|secret|bearer)[^\s]*/gi, '$1:***').slice(0, 200);

// ---------------------------------------------------------------- shapes (the screen sends the same; the SQL checks again)
const bad = () => { const e = new Error('bad_value'); e.code = 'bad_value'; return e; };
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const TX = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, n) : '');
// Text is never cut quietly: too long is refused (the screen stops at the same lengths).
const TS = (v, n) => { const x = TX(v, 100000); if (x.length > n) throw bad(); return x; };
// A real calendar date (11-31 and 02-30 are not), or '' when empty. Anything else is refused.
const isDate = v => {
  if (typeof v !== 'string' || !/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number), x = new Date(Date.UTC(y, m - 1, d));
  return x.getUTCFullYear() === y && x.getUTCMonth() === m - 1 && x.getUTCDate() === d;
};
const DTS = v => { if (v == null || v === '') return ''; if (!isDate(v)) throw bad(); return v; };
const ID = v => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v) ? v : null);
const FKEY = /^[a-z][a-z0-9_]{0,23}$/;
const RID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUM = v => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e10 ? v : null);
const EVAL = v => (Number.isInteger(v) && v >= 1 && v <= 5 ? v : null);

export const KPI_PREV = ['sales', 'guests', 'ppa', 'repeat', 'labor', 'fc'];
export const KPI_CUR = ['sales', 'guests', 'ppa', 'repeat', 'labor'];
export const FOCUS_STATUS = ['ok', 'late', 'done', 'help'];
export const FOCUS_FIELDS = ['status', 'done', 'remaining', 'next', 'owner'];
export const SEVERITY = ['low', 'watch', 'high'];
export const JUDGE = ['ok', 'warn', 'miss', 'unset', 'missing'];
export const LIMITS = { comment: 400, improve: 400, measure: 400, cause: 400, inv_check: 400, owner: 60, done: 400, remaining: 400, next: 400,
  what: 200, ask: 400, proposal: 400, text: 1000, issues: 10, focus: 12 };
export const KINDS = ['reply', 'note', 'done'];
export const DECISIONS = ['as_proposed', 'modify', 'followup', 'escalate', 'consult', 'no_action'];

// 本文 v2 (spec §3). Every KPI key is always there; cur.fc is never kept; issues only with consult 'yes'.
export function normBody(b) {
  b = obj(b);
  const L = LIMITS;
  const out = { v: 2, prev: {}, cur: {}, focus: {}, consult: b.consult === 'yes' || b.consult === 'none' ? b.consult : '', issues: [] };
  for (const k of KPI_PREV) { const x = obj(obj(b.prev)[k]); out.prev[k] = { eval: EVAL(x.eval), comment: TS(x.comment, L.comment), improve: TS(x.improve, L.improve) }; }
  for (const k of KPI_CUR) {
    const x = obj(obj(b.cur)[k]);
    out.cur[k] = { eval: EVAL(x.eval), comment: TS(x.comment, L.comment), measure: TS(x.measure, L.measure), cause: TS(x.cause, L.cause),
      investigating: x.investigating === true, inv_check: TS(x.inv_check, L.inv_check), owner: TS(x.owner, L.owner), due: DTS(x.due) };
  }
  const fe = Object.entries(obj(b.focus));
  if (fe.length > L.focus) throw bad();
  for (const [k, v] of fe) {
    if (!FKEY.test(k)) throw bad();
    const x = obj(v);
    out.focus[k] = { status: FOCUS_STATUS.includes(x.status) ? x.status : '', done: TS(x.done, L.done), remaining: TS(x.remaining, L.remaining),
      next: TS(x.next, L.next), owner: TS(x.owner, L.owner) };
  }
  if (out.consult === 'yes') {
    const list = Array.isArray(b.issues) ? b.issues : [];
    if (list.length > L.issues) throw bad();
    const seen = new Set();
    for (const x0 of list) {
      const x = obj(x0), id = ID(x.id);
      if (!id || seen.has(id)) throw bad();
      seen.add(id);
      out.issues.push({ id, what: TS(x.what, L.what), ask: TS(x.ask, L.ask), proposal: TS(x.proposal, L.proposal), ask_by: DTS(x.ask_by),
        severity: SEVERITY.includes(x.severity) ? x.severity : '' });
    }
  }
  return out;
}

// The numbers seen when submitting (snapshot v2, spec §3).
export function normSnap(sn) {
  sn = obj(sn);
  const row = v => { v = obj(v); return { act: NUM(v.act), tgt: NUM(v.tgt), unit: TX(v.unit, 8), judge: JUDGE.includes(v.judge) ? v.judge : 'missing' }; };
  const p0 = obj(sn.prev), c0 = obj(sn.cur), f0 = obj(sn.focus);
  const prevRows = {}, curRows = {};
  for (const k of KPI_PREV) prevRows[k] = row(obj(p0.rows)[k]);
  for (const k of KPI_CUR) curRows[k] = row(obj(c0.rows)[k]);
  const fr = c0.fc_ref && typeof c0.fc_ref === 'object' ? { act: NUM(c0.fc_ref.act), tgt: NUM(c0.fc_ref.tgt), unit: TX(c0.fc_ref.unit, 8), judge: JUDGE.includes(c0.fc_ref.judge) ? c0.fc_ref.judge : 'missing' } : null;
  const keys = [];
  for (const k of Array.isArray(f0.keys) ? f0.keys : []) { if (typeof k !== 'string' || !FKEY.test(k)) throw bad(); if (!keys.includes(k)) keys.push(k); }
  if (keys.length > LIMITS.focus) throw bad();
  const frows = {};
  for (const k of keys) {
    const x = obj(obj(f0.rows)[k]);
    frows[k] = { label: TX(x.label, 60), mode: x.mode === 'auto' ? 'auto' : 'manual', now: NUM(x.now), prev: NUM(x.prev), unit: TX(x.unit, 8), lower: x.lower === true };
  }
  const th = {};
  for (const k of KPI_PREV) { const x = obj(obj(sn.thresholds)[k]); if (NUM(x.green) != null || NUM(x.yellow) != null) th[k] = { green: NUM(x.green), yellow: NUM(x.yellow) }; }
  const y = Number.isInteger(f0.y) && f0.y >= 2000 && f0.y <= 2099 ? f0.y : null, q = Number.isInteger(f0.q) && f0.q >= 1 && f0.q <= 4 ? f0.q : null;
  return { v: 2, period: { from: isDate(obj(sn.period).from) ? sn.period.from : '', to: isDate(obj(sn.period).to) ? sn.period.to : '' }, updated: TX(sn.updated, 40),
    prev: { ym: /^20\d{2}-(0[1-9]|1[0-2])$/.test(p0.ym || '') ? p0.ym : '', state: ['final', 'prov', 'none'].includes(p0.state) ? p0.state : 'none',
      at: isDate(p0.at) ? p0.at : '', rows: prevRows },
    cur: { rows: curRows, fc_ref: fr }, focus: { y, q, keys, rows: frows }, thresholds: th };
}

// What is still missing before a submission (spec §4). The SQL function mr_missing_v2 is the same rule; the screen uses this.
const blank = v => v == null || !String(v).trim();
export function missingV2(b, sn) {
  b = obj(b); sn = obj(sn);
  const out = []; let holds = 0;
  const prev = obj(sn.prev), final = prev.state === 'final';
  for (const k of KPI_PREV) {
    const j = obj(obj(prev.rows)[k]).judge, x = obj(obj(b.prev)[k]);
    if (final && ['ok', 'warn', 'miss'].includes(j)) {
      if (EVAL(x.eval) == null) out.push(`prev:${k}:eval`);
      if (blank(x.comment)) out.push(`prev:${k}:comment`);
    } else holds++;
  }
  for (const k of KPI_CUR) {
    if (obj(obj(obj(sn.cur).rows)[k]).judge !== 'miss') continue;
    const x = obj(obj(b.cur)[k]);
    if (EVAL(x.eval) == null) out.push(`cur:${k}:eval`);
    if (blank(x.measure)) out.push(`cur:${k}:measure`);
  }
  for (const k of Array.isArray(obj(sn.focus).keys) ? sn.focus.keys : []) {
    if (typeof k !== 'string') continue;
    const x = obj(obj(b.focus)[k]);
    if (!FOCUS_STATUS.includes(x.status)) out.push(`focus:${k}:status`);
    for (const f of ['done', 'remaining', 'next', 'owner']) if (blank(x[f])) out.push(`focus:${k}:${f}`);
  }
  const issues = Array.isArray(b.issues) ? b.issues : [];
  if (!['yes', 'none'].includes(b.consult) || (b.consult === 'yes' && !issues.length)) out.push('consult');
  else if (b.consult === 'yes') for (const x0 of issues) {
    const x = obj(x0), id = x.id == null ? '?' : String(typeof x.id === 'object' ? JSON.stringify(x.id) : x.id);
    if (blank(x.what)) out.push(`issue:${id}:what`);
    if (blank(x.ask)) out.push(`issue:${id}:ask`);
  }
  return { missing: out, holds };
}

// ---------------------------------------------------------------- demo (a fictional company; nothing here is a real person or store)
const dd = (ym, d) => `${ym}-${String(d).padStart(2, '0')}`;
function prevYm(ym) { const [y, m] = ym.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; }
// The meeting tab's default thresholds (the screen uses the company's saved ones; the demo is made with the defaults).
export const DEMO_THRESHOLDS = { sales: { green: 100, yellow: 95 }, guests: { green: 100, yellow: 95 }, ppa: { green: 100, yellow: 95 },
  repeat: { green: 100, yellow: 90 }, labor: { green: 100, yellow: 108 }, fc: { green: 100, yellow: 108 } };
const LOWER = { fc: true, labor: true };
export function demoJudge(key, act, tgt) {
  if (!(typeof tgt === 'number' && tgt > 0)) return 'unset';
  if (!(typeof act === 'number' && act > 0)) return 'missing';
  const r = act / tgt * 100, y = DEMO_THRESHOLDS[key] ? DEMO_THRESHOLDS[key].yellow : 95;
  return LOWER[key] ? (r <= 100 ? 'ok' : r <= y ? 'warn' : 'miss') : (r >= 100 ? 'ok' : r >= y ? 'warn' : 'miss');
}
// A demo store's numbers as the screen would snapshot them (the server checks act / tgt, last month's state and the keys).
export function demoSnapshot(ym, demo) {
  const D = d => dd(ym, d);
  const judged = rows => Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, { ...v, judge: demoJudge(k, v.act, v.tgt) }]));
  return { v: 2, period: { from: D(1), to: D(17) }, updated: demo.updated,
    prev: { ym: demo.prev.ym, state: demo.prev.state, at: demo.prev.at || '', rows: judged(demo.prev.rows) },
    cur: { rows: judged(demo.cur.rows), fc_ref: demo.cur.fc_ref ? { ...demo.cur.fc_ref, judge: demoJudge('fc', demo.cur.fc_ref.act, demo.cur.fc_ref.tgt) } : null },
    focus: { y: demo.focus.y, q: demo.focus.q, keys: demo.focus.keys, rows: demo.focus.rows }, thresholds: DEMO_THRESHOLDS };
}
const FOCUS_DEF = { newcust: ['新規客獲得', 'auto', '', false], repeat: ['リピート強化', 'auto', '%', false], ppa: ['客単価UP', 'auto', '$', false],
  dinner: ['ディナー強化', 'auto', '$', false], lunch: ['ランチ強化', 'auto', '$', false], takeout: ['テイクアウト強化', 'auto', '$', false],
  foodcost: ['原価改善', 'auto', '%', true], labor: ['人件費最適化', 'auto', '%', true], menu: ['メニュー・商品力', 'manual', '', false],
  cs: ['接客・CS向上', 'manual', '', false], staff: ['スタッフ育成', 'manual', '', false], review: ['レビュー・口コミ', 'manual', '', false] };
export function demoData(ym) {
  const D = d => dd(ym, d), P = prevYm(ym), [yy, mm] = ym.split('-').map(Number), Q = Math.ceil(mm / 3);
  const k = (act, tgt, unit = '') => ({ act, tgt, unit });
  const focus = (keys, vals) => ({ y: yy, q: Q, keys, rows: Object.fromEntries(keys.map(key => {
    const [label, mode, unit, lower] = FOCUS_DEF[key], v = vals[key] || [];
    return [key, { label, mode, now: mode === 'auto' ? (v[0] ?? null) : null, prev: mode === 'auto' ? (v[1] ?? null) : null, unit, lower }];
  })) });
  const prevBlock = (state, rows) => ({ ym: P, state, ...(state === 'final' ? { at: D(9) } : {}), rows });
  const upd = `${D(18)}T15:40:00Z`;
  const stores = [
    { store_id: 'D1', name: '港町（デモ）', am_name: 'AM 佐藤（デモ）', sort: 1, input_emp: 'DEMO-1', demo: { updated: upd, input_name: '店長 田中（デモ）',
      prev: prevBlock('final', { sales: k(141200, 145000, '$'), guests: k(5620, 5700), ppa: k(25.12, 25.44, '$'), repeat: k(31.2, 30.0, '%'), labor: k(26.4, 26.0, '%'), fc: k(32.1, 30.5, '%') }),
      cur: { rows: { sales: k(80800, 82400, '$'), guests: k(3230, 3280), ppa: k(25.02, 25.12, '$'), repeat: k(31.0, 30.0, '%'), labor: k(25.8, 26.0, '%') }, fc_ref: k(33.2, 30.5, '%') },
      focus: focus(['repeat', 'foodcost', 'cs'], { repeat: [31.0, 29.4], foodcost: [33.2, 32.1] }) } },
    { store_id: 'D2', name: '丘の上（デモ）', am_name: 'AM 佐藤（デモ）', sort: 2, input_emp: 'DEMO-2', demo: { updated: upd, input_name: '店長 Park（デモ）',
      prev: prevBlock('final', { sales: k(132000, 128000, '$'), guests: k(5300, 5200), ppa: k(24.91, 24.62, '$'), repeat: k(30.4, 30.0, '%'), labor: k(25.2, 25.5, '%'), fc: k(29.8, 30.0, '%') }),
      cur: { rows: { sales: k(61200, 58500, '$'), guests: k(2450, 2400), ppa: k(24.98, 24.38, '$'), repeat: k(30.6, 30.0, '%'), labor: k(25.1, 25.5, '%') }, fc_ref: k(29.4, 30.0, '%') },
      focus: focus(['dinner', 'staff'], { dinner: [38200, 36100] }) } },
    { store_id: 'D3', name: '駅前（デモ）', am_name: 'AM 佐藤（デモ）', sort: 3, input_emp: 'DEMO-3', demo: { updated: upd, input_name: '店長 鈴木（デモ）',
      prev: prevBlock('prov', { sales: k(51200, 56000, '$'), guests: k(2050, 2280), ppa: k(24.98, 24.56, '$'), repeat: k(28.0, 30.0, '%'), labor: k(29.5, 27.0, '%'), fc: k(31.0, 31.0, '%') }),
      cur: { rows: { sales: k(49800, 56400, '$'), guests: k(1990, 2300), ppa: k(25.03, 24.52, '$'), repeat: k(28.5, 30.0, '%'), labor: k(30.4, 27.0, '%') }, fc_ref: k(31.2, 31.0, '%') },
      focus: focus(['lunch', 'staff', 'labor'], { lunch: [18200, 19900], labor: [30.4, 29.5] }) } },
    { store_id: 'D4', name: '海岸（デモ）', am_name: 'AM Lee（デモ）', sort: 4, input_emp: 'DEMO-4', demo: { updated: upd, input_name: '店長 Kim（デモ）',
      prev: prevBlock('final', { sales: k(152000, 150000, '$'), guests: k(5640, 5600), ppa: k(26.95, 26.79, '$'), repeat: k(30.1, 30.0, '%'), labor: k(26.0, null, '%'), fc: k(30.2, 30.5, '%') }),
      cur: { rows: { sales: k(70300, 72000, '$'), guests: k(2610, 2870), ppa: k(26.93, 25.09, '$'), repeat: k(30.2, 30.0, '%'), labor: k(26.8, null, '%') }, fc_ref: k(30.1, 30.5, '%') },
      focus: focus(['takeout', 'review'], { takeout: [9800, 8200] }) } },
    { store_id: 'D5', name: '公園通り（デモ）', am_name: 'AM Lee（デモ）', sort: 5, input_emp: 'DEMO-5', demo: { updated: upd, input_name: 'Operation Leader 原田（デモ・G3）',
      prev: prevBlock('final', { sales: k(118000, 124000, '$'), guests: k(4720, 4900), ppa: k(25.0, 25.3, '$'), repeat: k(29.0, 30.0, '%'), labor: k(27.9, 27.5, '%'), fc: k(31.2, 31.0, '%') }),
      cur: { rows: { sales: k(null, 64100, '$'), guests: k(null, 2560), ppa: k(25.2, 25.0, '$'), repeat: k(29.5, 30.0, '%'), labor: k(28.6, 27.5, '%') }, fc_ref: k(30.9, 31.0, '%') },
      focus: focus(['newcust', 'menu'], { newcust: [610, 640] }) } },
    { store_id: 'D6', name: '川沿い（デモ）', am_name: null, sort: 6, input_emp: 'DEMO-6', demo: { updated: upd, input_name: '店長 Nguyen（デモ）',
      prev: prevBlock('final', { sales: k(98000, 100000, '$'), guests: k(3980, 4000), ppa: k(24.62, 25.0, '$'), repeat: k(30.5, 30.0, '%'), labor: k(26.2, 26.5, '%'), fc: k(31.5, 30.5, '%') }),
      cur: { rows: { sales: k(66500, 65600, '$'), guests: k(2700, 2650), ppa: k(24.63, 24.75, '$'), repeat: k(26.0, 30.0, '%'), labor: k(26.2, 26.5, '%') }, fc_ref: k(31.5, 30.5, '%') },
      focus: focus(['ppa', 'cs'], { ppa: [24.63, 24.62] }) } },
  ];
  const S = Object.fromEntries(stores.map(s => [s.store_id, s.demo]));
  const pv = (ev, comment, improve = '') => ({ eval: ev, comment, improve });
  const cv = (ev, comment, measure = '', extra = {}) => ({ eval: ev, comment, measure, cause: '', investigating: false, inv_check: '', owner: '', due: '', ...extra });
  const emptyPrev = () => Object.fromEntries(KPI_PREV.map(x => [x, pv(null, '')]));
  const emptyCur = () => Object.fromEntries(KPI_CUR.map(x => [x, cv(null, '')]));
  const fo = (status, done, remaining, next, owner) => ({ status, done, remaining, next, owner });
  // D1: submitted, with replies from a Head Chef, the AM, the GM and the CEO, and the input person's note on the same item.
  const b1 = { v: 2, prev: { sales: pv(3, '雨の週末が 2 回あり、9 月後半の客数が落ちた。', '雨の日のテイクアウト告知を前日に出す。'), guests: pv(3, '売上と同じ（雨の週末）。'),
      ppa: pv(4, 'セットの比率が少し下がった。'), repeat: pv(5, 'スタンプカードの 2 回目が増えた。'), labor: pv(4, '新人研修の時間が入った。'),
      fc: pv(2, '9/25 からの米の値上げと、刺身の廃棄。', '盛り付けの計量と廃棄の記録を毎日。') },
    cur: { ...emptyCur(), sales: cv(3, '雨の 3 日（10/6〜10/8）で客数が落ちた。週末は予算どおり。'), guests: cv(3, '売上と同じ（雨の 3 日）。'),
      ppa: cv(4, ''), repeat: cv(5, ''), labor: cv(4, '') },
    focus: { repeat: fo('ok', 'スタンプカードを全員に渡している。', '2 回目の来店の案内。', 'レシートに次回の案内を入れる（10/20）', '田中'),
      foodcost: fo('late', '盛り付けの計量を始めた。', '米の業者の見直し。', '本部と業者を比べる（相談 1）', '小林'),
      cs: fo('done', 'Google レビューに 48 時間以内に返信（10/1 から全件）。', 'なし', '続ける', '森') },
    consult: 'yes', issues: [{ id: 'i1', what: '米の仕入単価が 9/25 から約 12% 上がった（業者の値上げ）', ask: '本部で米の業者を比べてほしい', proposal: '2 社の見積りを取る', ask_by: D(24), severity: 'watch' }] };
  // D2: all fine, 確認完了.
  const b2 = { v: 2, prev: { sales: pv(5, '予算を上回った。'), guests: pv(5, '予算を上回った。'), ppa: pv(5, 'セットが伸びた。'), repeat: pv(4, '目標どおり。'),
      labor: pv(5, 'シフトどおり。'), fc: pv(4, '目標どおり。') }, cur: emptyCur(),
    focus: { dinner: fo('ok', '平日ディナーのセットを出した。', '週末の告知。', 'SNS で週末の告知（毎週木曜）', 'Park'),
      staff: fo('ok', '新人 1 名のレジ研修 3 回。', 'あと 2 回。', 'ひとりでレジ締め（10/20）', 'Park') }, consult: 'none', issues: [] };
  // D3: last month not final (評価保留 6), three 未達 this month, a focus item that needs help, two questions.
  const b3 = { v: 2, prev: emptyPrev(),
    cur: { ...emptyCur(), sales: cv(2, '夜の人手が足りず、21 時以降の席を止めた日が 4 日。', '夜のシフトを埋める（応援を頼む）'), guests: cv(2, '売上と同じ。', 'ランチのチラシを駅で配る'),
      labor: cv(2, '応援と残業が増えた。', '求人を出す（相談 2）', { cause: '夜のリーダーが 9 月末で辞めた', investigating: true, inv_check: '残業の内訳（1 週間）', owner: '鈴木', due: D(24) }) },
    focus: { lunch: fo('late', '平日ランチの呼び込みを始めた。', '夜に人を回していて続かない。', 'チラシを駅で配る（10/24）', '鈴木'),
      staff: fo('help', '面接 1 件。', '夜のリーダー候補がいない。', '港町から週 2 回の応援がほしい（相談 1）', '鈴木'),
      labor: fo('late', '残業の記録を毎日。', '応援の時間が多い。', '求人（相談 2）', '鈴木') },
    consult: 'yes', issues: [{ id: 'i1', what: '夜の人手：港町から週 2 回の応援がほしい', ask: '11 月まで港町から週 2 回の応援を出してほしい', proposal: '火・金の夜に 1 名', ask_by: D(19), severity: 'high' },
      { id: 'i2', what: '求人広告の追加費用（月 $600）', ask: '追加の求人広告費 月 $600 を 2 か月出してよいか', proposal: '応募が増えなければ止める', ask_by: D(22), severity: 'high' }] };
  // D4: a KPI without a target (last month 評価保留 1; this month 目標未設定), one 未達 this month.
  const b4 = { v: 2, prev: { sales: pv(4, '予算を少し上回った。'), guests: pv(4, '予算どおり。'), ppa: pv(4, '予算どおり。'), repeat: pv(4, '目標どおり。'), labor: pv(null, ''), fc: pv(4, '目標どおり。') },
    cur: { ...emptyCur(), guests: cv(2, '店の前の工事（10/5〜）で歩く人が減った。テイクアウトは増えている。', 'テイクアウトの案内を店の前に出す（10/16）'),
      labor: cv(null, '人件費の目標が未設定（本部に確認中）。') },
    focus: { takeout: fo('ok', '事前注文の案内を始めた。', '週 20 件まであと 4 件。', '店の前に案内板（10/21）', 'Kim'),
      review: fo('ok', '口コミへの返信を毎日。', 'なし', '続ける', '中村') }, consult: 'none', issues: [] };
  // D5: sales not synced yet (未取得), a late focus item, a question; nobody has replied (返信期限を過ぎている).
  const b5 = { v: 2, prev: { sales: pv(3, '9 月の後半に雨が多かった。'), guests: pv(3, '売上と同じ。'), ppa: pv(4, '目標どおり。'), repeat: pv(3, '少し下がった。'),
      labor: pv(2, '夜のリーダーがいない日に 2 人で締めている。', '夜のリーダーを決める'), fc: pv(4, '目標どおり。') },
    cur: { ...emptyCur(), labor: cv(2, '夜のリーダー不在で締めが長い。', '') },
    focus: { newcust: fo('late', 'チラシを 300 枚配った。', '新規客が目標に届かない。', '駅前で配る回数を増やす（10/25）', 'Garcia'),
      menu: fo('ok', '秋の限定メニューを出した。', 'ドリンクとのセット。', 'セットのメニュー表（10/22）', '原田') },
    consult: 'yes', issues: [{ id: 'i1', what: '夜のリーダーを誰にするか', ask: '候補 2 人のどちらにするか一緒に決めたい', proposal: '', ask_by: D(21), severity: 'high' }] };
  // D6: a draft with items still missing (相談の有無が未選択、重点が空、当月の未達に対策なし). Its submit date has passed.
  const b6 = { v: 2, prev: { ...emptyPrev(), sales: pv(4, '少し届かなかった。') }, cur: { ...emptyCur(), repeat: cv(3, 'リピートが下がった。', '') },
    focus: { ppa: fo('ok', 'ドリンクの提案を始めた。', '', '', 'Nguyen') }, consult: '', issues: [] };
  const sub = (no, at, by, body, store) => ({ no, at, by, body, snapshot: demoSnapshot(ym, S[store]) });
  const rp = (target, author_role, author_name, text, at, extra = {}) => ({ kind: 'reply', target, author_role, author_name, text, at, sub_no: 1, ...extra });
  const reviews = [
    { store_id: 'D1', ym, status: 'submitted', version: 3, submitted_no: 1, submitted_at: `${D(15)}T07:12:00Z`, deadlines: { submit: D(15), reply: D(20) },
      updated_at: `${D(15)}T07:12:00Z`, updated_by: '店長 田中（デモ）', body: b1, submissions: [sub(1, `${D(15)}T07:12:00Z`, '店長 田中（デモ）', b1, 'D1')],
      replies: [
        rp('issue:i1', 'chef', 'Head Chef 岡（デモ）', '米の炊き方で量を少し減らせる。盛り付けの計量と合わせて試してほしい。', `${D(16)}T01:00:00Z`),
        rp('issue:i1', 'am', 'AM 佐藤（デモ）', '業者の見積りは本部で取る。店は計量を続けて、10/25 に結果を教えて。', `${D(16)}T03:00:00Z`, { decision: 'modify', due: D(25) }),
        { kind: 'note', target: 'issue:i1', author_role: 'staff', author_name: '店長 田中（デモ）', text: '計量を 10/16 から始めました。1 杯あたり 8 g 減っています。', at: `${D(16)}T22:00:00Z`, sub_no: 1 },
        rp('issue:i1', 'gm', 'GM 山本（デモ）', '2 社の見積りを 10/22 までに出す。', `${D(17)}T02:00:00Z`, { decision: 'as_proposed', due: D(22) }),
        rp('prev:fc', 'ceo', 'CEO（デモ）', '廃棄の記録は良い。来月も続けて。', `${D(17)}T04:00:00Z`),
        rp('cur:sales', 'am', 'AM 佐藤（デモ）', '雨の日の告知、前日の夕方に出すと効く。', `${D(17)}T05:00:00Z`),
        { kind: 'done', target: 'focus:cs', author_role: 'staff', author_name: '店長 田中（デモ）', text: '全件 48 時間以内の返信、10 月も続けています。', at: `${D(17)}T20:00:00Z`, sub_no: 1 }] },
    { store_id: 'D2', ym, status: 'confirmed', version: 2, submitted_no: 1, submitted_at: `${D(13)}T22:00:00Z`, confirmed_at: `${D(16)}T20:00:00Z`, confirmed_by: 'AM 佐藤（デモ）',
      deadlines: {}, updated_at: `${D(16)}T20:00:00Z`, updated_by: 'AM 佐藤（デモ）', body: b2, submissions: [sub(1, `${D(13)}T22:00:00Z`, '店長 Park（デモ）', b2, 'D2')],
      replies: [rp('review', 'am', 'AM 佐藤（デモ）', '全項目が目標どおり。このまま続けてください。', `${D(16)}T19:50:00Z`, { decision: 'no_action' })] },
    { store_id: 'D3', ym, status: 'submitted', version: 2, submitted_no: 1, submitted_at: `${D(15)}T22:30:00Z`, deadlines: { submit: D(15), reply: D(17) },
      updated_at: `${D(15)}T22:30:00Z`, updated_by: '店長 鈴木（デモ）', body: b3, submissions: [sub(1, `${D(15)}T22:30:00Z`, '店長 鈴木（デモ）', b3, 'D3')],
      replies: [
        rp('issue:i1', 'am', 'AM 佐藤（デモ）', '港町と話す。GM に上げます。', `${D(17)}T01:00:00Z`, { decision: 'escalate' }),
        rp('issue:i2', 'am', 'AM 佐藤（デモ）', '予算にない費用なので CEO の判断。', `${D(17)}T01:05:00Z`, { decision: 'escalate', due: D(22) }),
        rp('issue:i2', 'ceo', 'CEO（デモ）', '2 か月だけ出す。応募の数を毎週教えて。', `${D(17)}T20:00:00Z`, { decision: 'as_proposed', due: D(31) })] },
    { store_id: 'D4', ym, status: 'submitted', version: 2, submitted_no: 1, submitted_at: `${D(16)}T03:00:00Z`, deadlines: {},
      updated_at: `${D(16)}T03:00:00Z`, updated_by: '店長 Kim（デモ）', body: b4, submissions: [sub(1, `${D(16)}T03:00:00Z`, '店長 Kim（デモ）', b4, 'D4')],
      replies: [rp('cur:guests', 'am', 'AM Lee（デモ）', '工事はいつまでか分かる？ テイクアウトの割合も教えて。', `${D(16)}T19:00:00Z`, { decision: 'followup', due: D(19) })] },
    { store_id: 'D5', ym, status: 'submitted', version: 2, submitted_no: 1, submitted_at: `${D(15)}T05:00:00Z`, deadlines: { reply: D(17) },
      updated_at: `${D(15)}T05:00:00Z`, updated_by: 'Operation Leader 原田（デモ・G3）', body: b5,
      submissions: [sub(1, `${D(15)}T05:00:00Z`, 'Operation Leader 原田（デモ・G3）', b5, 'D5')], replies: [] },
    { store_id: 'D6', ym, status: 'draft', version: 1, submitted_no: 0, deadlines: { submit: D(15) },
      updated_at: `${D(13)}T02:00:00Z`, updated_by: '店長 Nguyen（デモ）', body: b6 },
  ];
  return { stores, reviews };
}

// ---------------------------------------------------------------- v1273 Head Chef Dashboard・Head Chef レビュー（docs/HEAD_CHEF_V1273_JA.md）
// The same shapes the screen sends; the SQL (mr_hc_*) checks again. Too long is refused, never cut.
export const HC_DECISIONS = ['change', 'check', 'keep'];
export const HC_SCORE_KEYS = ['cost', 'purchase', 'recipe', 'loss', 'quality', 'dev', 'review'];
export const HC_RULE_TYPES = ['diff', 'amount', 'ratio', 'count', 'none'];
// The conversions each item can use (its source number has one shape: a gap, an amount, met ÷ checked or a count).
// The screen offers only these and the SQL (mr_hc_score_ok) refuses the rest, so a setting never makes the total NaN.
export const HC_RULES = { cost: ['diff', 'none'], purchase: ['amount', 'none'], recipe: ['ratio', 'none'], loss: ['none'], quality: ['ratio', 'none'], dev: ['count', 'none'], review: ['count', 'none'] };
const SID = /^[A-Za-z0-9_-]{1,24}$/;
const HV = v => { if (!(Number.isInteger(v) && v >= 0 && v <= 999999999)) throw bad(); return v; };
const HN = (v, lo, hi) => { if (v === undefined || v === null || v === '') return null; if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw bad(); return v; };
const HB = v => (v === true ? true : v === false ? false : null);
const ARR = (v, n) => { if (v === undefined || v === null) return []; if (!Array.isArray(v) || v.length > n) throw bad(); return v; };
const blankRow = o => Object.values(o).every(x => x === '' || x === null);
// The optional sections of a patrol record (folded on the screen). Empty rows are dropped.
const HC_EXTRA = {
  recipe: x => ({ dish: TS(x.dish, 60), std: TS(x.std, 40), measured: TS(x.measured, 60), ok: HB(x.ok) }),
  quality: x => ({ item: TS(x.item, 60), std: TS(x.std, 120), ok: HB(x.ok), note: TS(x.note, 200) }),
  process: x => ({ person: TS(x.person, 60), process: TS(x.process, 60), day: DTS(x.day) }),
  purchase: x => ({ item: TS(x.item, 60), vendor: TS(x.vendor, 60), spec: TS(x.spec, 60), unit: TS(x.unit, 20), before: HN(x.before, 0, 1e7), after: HN(x.after, 0, 1e7),
    realized: HN(x.realized, -1e7, 1e7), expected: HN(x.expected, -1e7, 1e7), note: TS(x.note, 200) }),
  loss: x => ({ what: TS(x.what, 120), amount: HN(x.amount, 0, 1e7), cause: TS(x.cause, 120), note: TS(x.note, 200) }),
  proposal: x => ({ what: TS(x.what, 120), kind: ['price', 'recipe', 'quality'].includes(x.kind) ? x.kind : '', hc: ['ok', 'change', 'no'].includes(x.hc) ? x.hc : '', note: TS(x.note, 200) }),
};
export function normHcExtra(x) {
  x = obj(x);
  const out = {};
  for (const k of Object.keys(HC_EXTRA)) {
    const rows = ARR(x[k], 20).map(r => HC_EXTRA[k](obj(r))).filter(r => !blankRow(r));
    if (rows.length) out[k] = rows;
  }
  const notes = TS(x.notes, 1000);
  if (notes.trim()) out.notes = notes;
  return out;
}
export function normHcPatrol(b) {
  b = obj(b);
  const decision = HC_DECISIONS.includes(b.decision) ? b.decision : null;
  if (!decision || typeof b.store_id !== 'string' || !SID.test(b.store_id) || !isDate(b.day)) throw bad();
  const out = { store_id: b.store_id, day: b.day, decision, summary: TS(b.summary, 120), facts: TS(b.facts, 1000), done: TS(b.done, 1000),
    next_date: DTS(b.next_date), next_what: TS(b.next_what, 400), next_how: TS(b.next_how, 400),
    follow: ARR(b.follow, 10).map(f => { f = obj(f); if (typeof f.of !== 'string' || !RID.test(f.of) || !['improved', 'continue'].includes(f.state)) throw bad();
      return { of: f.of.toLowerCase(), state: f.state, result: TS(f.result, 400), next_date: f.state === 'continue' ? DTS(f.next_date) : '' }; }),
    extra: normHcExtra(b.extra) };
  // a certification (工程の独り立ち) is dated on or before the patrol that records it, and not more than 400 days before (the SQL checks the same)
  for (const r of out.extra.process || []) if (r.day && (r.day > out.day || Date.parse(out.day) - Date.parse(r.day) > 400 * 86400000)) throw bad();
  if (b.id != null) { if (typeof b.id !== 'string' || !RID.test(b.id)) throw bad(); out.id = b.id.toLowerCase(); out.expect_version = HV(b.expect_version); }
  else { if (typeof b.client_id !== 'string' || !RID.test(b.client_id)) throw bad(); out.client_id = b.client_id.toLowerCase(); }
  return out;
}
// v1275 やること（docs/HEAD_CHEF_V1275_JA.md）：足す（client_id・店・何を・ひとこと・いつ確かめる・今日から／あとで）か、
// 状態を変える（id・読んだ版。start・done・drop・reopen、result は結果とひとこと）。書けるのは chef だけ（SQL の mr_hc_action が確かめる）。
export const HC_ACTION_KINDS = ['measure', 'recipe', 'vendor', 'prep', 'teach', 'other'];
export const HC_ACTION_OPS = ['add', 'start', 'done', 'drop', 'reopen', 'result'];
export function normHcAction(b) {
  b = obj(b);
  const op = HC_ACTION_OPS.includes(b.op) ? b.op : null;
  if (!op) throw bad();
  if (op === 'add') {
    if (typeof b.client_id !== 'string' || !RID.test(b.client_id) || typeof b.store_id !== 'string' || !SID.test(b.store_id)
      || !HC_ACTION_KINDS.includes(b.kind) || !['now', 'later'].includes(b.start) || !isDate(b.due)) throw bad();
    return { op, client_id: b.client_id.toLowerCase(), store_id: b.store_id, kind: b.kind, note: TS(b.note, 120), due: b.due, start: b.start };
  }
  if (typeof b.id !== 'string' || !RID.test(b.id)) throw bad();
  const out = { op, id: b.id.toLowerCase(), expect_version: HV(b.expect_version) };
  if (op === 'result') { if (!['better', 'same'].includes(b.result)) throw bad(); out.result = b.result; out.result_note = TS(b.result_note, 200); }
  return out;
}
// 本文（作業中）：全体の所見・相談・店ごとの補足・来月に向けて
export function normHcBody(b) {
  b = obj(b);
  const stores = {};
  const st = obj(b.stores), keys = Object.keys(st);
  if (keys.length > 40) throw bad();
  for (const k of keys) { if (!SID.test(k)) throw bad(); const note = TS(obj(st[k]).note, 600); if (note.trim()) stores[k] = { note }; }
  return { v: 1, summary: TS(b.summary, 1000), consult: b.consult === 'yes' || b.consult === 'none' ? b.consult : '', consult_text: TS(b.consult_text, 1000), next: TS(b.next, 1000), stores };
}
// What is still missing before a submission (the SQL mr_hc_missing is the same rule; the screen uses this).
export function hcMissing(b) {
  b = obj(b);
  const blank = v => typeof v !== 'string' || !/[^\s　]/.test(v);
  const out = [];
  if (blank(b.summary)) out.push('summary');
  if (b.consult !== 'yes' && b.consult !== 'none') out.push('consult');
  if (b.consult === 'yes' && blank(b.consult_text)) out.push('consult:text');
  return out;
}
// The numbers the screen made (the app's own sums). Only the shape and the size are checked; the SQL adds the records.
// The total score and every item's points are numbers (an item that cannot be computed is null with its state, never NaN or text).
const FIN = v => typeof v === 'number' && Number.isFinite(v);
export function normHcSnap(s, ym) {
  s = obj(s);
  if (s.v !== 1 || s.ym !== ym || !['flash', 'final'].includes(s.mode)) throw bad();
  const keep = ['v', 'ym', 'at', 'mode', 'partial', 'period', 'company', 'stores', 'counts', 'score', 'split', 'stage'];
  const out = {};
  for (const k of keep) if (s[k] !== undefined) out[k] = s[k];
  if (!out.period || typeof out.period !== 'object' || !out.company || typeof out.company !== 'object' || Array.isArray(out.company)
    || !Array.isArray(out.stores) || out.stores.length > 40 || !out.score || typeof out.score !== 'object') throw bad();
  const sc = out.score;
  if (!FIN(sc.total) || !FIN(sc.max) || (sc.open !== undefined && !FIN(sc.open)) || (sc.rows !== undefined && !Array.isArray(sc.rows))) throw bad();
  for (const r of sc.rows || []) if (!r || typeof r !== 'object' || (r.pts !== null && r.pts !== undefined && !FIN(r.pts))) throw bad();
  for (const k of ['act', 'tgt', 'diff', 'act_t', 'prev', 'prev_diff']) if (out.company[k] !== undefined && out.company[k] !== null && !FIN(out.company[k])) throw bad();
  const txt = JSON.stringify(out);
  if (txt.length > 60000) throw bad();
  return JSON.parse(txt);
}
export function normHcScore(v) {
  v = obj(v);
  const items = {}, it = obj(v.items);
  for (const k of Object.keys(it)) {
    if (!HC_SCORE_KEYS.includes(k)) throw bad();
    const x = obj(it[k]), r = obj(x.rule);
    if (!Number.isInteger(x.alloc) || x.alloc < 0 || x.alloc > 100 || !HC_RULE_TYPES.includes(r.type) || !HC_RULES[k].includes(r.type)) throw bad();
    items[k] = { alloc: x.alloc, rule: { type: r.type, full: HN(r.full, -1e7, 1e7), zero: HN(r.zero, -1e7, 1e7) } };
  }
  return { items, confirmed: v.confirmed === true, note: TS(v.note, 400) };
}
export function normHcSplit(v) {
  const st = obj(obj(v).stores), keys = Object.keys(st), stores = {};
  if (keys.length > 40) throw bad();
  for (const k of keys) {
    if (!SID.test(k)) throw bad();
    const x = obj(st[k]), food = HN(x.food, 0, 100), bev = HN(x.bev, 0, 100);
    if (food !== null || bev !== null) stores[k] = { food, bev };
  }
  return { stores };
}

// ---------------------------------------------------------------- the handler
export function createHandler(deps) {
  const env = deps.env;
  const fetch = deps.fetch || globalThis.fetch.bind(globalThis);
  const url = env('SUPABASE_URL'), service = env('SUPABASE_SERVICE_ROLE_KEY'), anon = env('SUPABASE_ANON_KEY');
  const db = deps.db || postgrestDb({ fetch, url, key: service });
  // The PIN sign-in's mark is checked by this function (the same key and form as auth-pin). None: PIN is refused.
  const verifyPin = typeof deps.verifyPin === 'function' ? deps.verifyPin : null;
  const origins = [...new Set(['https://funergy-plus.com', 'capacitor://localhost', ...String(env('MR_ALLOWED_ORIGINS') || '').split(',').map(s => s.trim()).filter(Boolean)])];
  const timeout = () => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined);

  // Who is calling and how they signed in. The body's pin_session is the PIN sign-in; without one, an Auth bearer (not the
  // anon key) is the email sign-in. Never the body's own via / actor.
  // v1122 (10/30): the app signs in by PIN only and always sends its anon key as the bearer. A PIN mark in the body
  // decides the way in whatever the Authorization header holds (the anon key the app has and this function's setting
  // need not be the same string). A function without the PIN check says so ('pin_check_missing': the deploy, not the person).
  // A refusal returns { deny } with a reason code for the log (no token, key or name).
  async function actorOf(req, body) {
    const tok = body.pin_session;
    if (tok !== undefined && tok !== null) {
      if (!verifyPin) { const e = new Error('pin_check_missing'); e.code = 'pin_check_missing'; throw e; }
      if (typeof tok !== 'string' || !tok || tok.length > 4000) return { deny: 'pin_shape' };
      let who = null;
      try { who = await verifyPin(tok); } catch { return { deny: 'pin_check_error' }; }
      if (!who || typeof who !== 'object') return { deny: 'pin_mark' };
      const emp_id = typeof who.emp_id === 'string' && who.emp_id && who.emp_id.length <= 64 ? who.emp_id : null;
      const name = typeof who.name === 'string' && who.name.trim() && who.name.length <= 80 ? who.name : null;
      if (!emp_id && !name) return { deny: 'pin_who' };
      const r = await db.rpc('mr_pin_actor', { emp_id, name });
      return r && typeof r.user_id === 'string' ? { actor: r.user_id, via: 'pin' } : { deny: 'pin_actor' };
    }
    const auth = req.headers.get('authorization') || '';
    if (auth.startsWith('Bearer ') && auth !== 'Bearer ' + anon) {
      if (auth.length > 4000) return { deny: 'email_shape' };
      const r = await fetch(url + '/auth/v1/user', { headers: { apikey: anon, authorization: auth }, signal: timeout() });
      if (!r.ok) return { deny: 'email_user' };
      const u = await r.json();
      return u && typeof u.id === 'string' ? { actor: u.id, via: 'email' } : { deny: 'email_user' };
    }
    return { deny: 'none' };
  }

  const str = (v, n) => (v === null || v === undefined ? null : String(v).slice(0, n));
  const NO = v => (Number.isInteger(v) && v >= 0 && v < 1e6 ? v : null);
  // The version a settings screen read (v1073). Required: a screen from before v1073 sends none, and saving without it could
  // put back what someone else saved after that screen read → 'gone' (update the app). Anything else that is not a whole
  // number is refused. The SQL compares it with the version now (another version → conflict, nothing written).
  const VER = v => {
    if (v === undefined || v === null) { const e = new Error('gone'); e.code = 'gone'; throw e; }
    if (!(Number.isInteger(v) && v >= 0 && v <= 999999999)) throw bad();
    return v;
  };
  const where = b => ({ env: str(b.env, 8), ym: str(b.ym, 8), store_id: str(b.store_id, 30) });
  // An employee id from the settings screen (null: none). Anything that is not a short string is refused.
  const EMP = v => { if (v == null || v === '') return null; if (typeof v !== 'string' || v.length > 64 || /[\u0000-\u001f]/.test(v)) throw bad(); return v; };
  // v1122: a list of input people (the screen from v1122 sends it; an older screen sends input_emp only and the key is left out)
  const EMPS = v => { if (v === undefined) return undefined; if (v === null) return null; if (!Array.isArray(v)) throw bad(); return v.slice(0, 11).map(x => { const e = EMP(x); if (!e) throw bad(); return e; }); };
  const rpc = (name, who, p) => db.rpc(name, { actor: who.actor, via: who.via, ...p });
  const ACTIONS = {
    whoami: (w, b) => rpc('mr_whoami', w, { ym: str(b.ym, 8) }),
    list: (w, b) => rpc('mr_list', w, { env: str(b.env, 8), ym: str(b.ym, 8) }),
    get: (w, b) => rpc('mr_get', w, where(b)),
    save: (w, b) => rpc('mr_save', w, { ...where(b), expect_version: NO(b.expect_version), body: normBody(b.body) }),
    submit: (w, b) => rpc('mr_submit', w, { ...where(b), expect_version: NO(b.expect_version), snapshot: normSnap(b.snapshot) }),
    post: (w, b) => {
      const kind = KINDS.includes(b.kind) ? b.kind : null;
      if (!kind || typeof b.text !== 'string' || typeof b.client_id !== 'string' || !RID.test(b.client_id)) throw bad();
      const decision = b.decision == null || b.decision === '' ? null : DECISIONS.includes(b.decision) ? b.decision : (() => { throw bad(); })();
      return rpc('mr_post', w, { ...where(b), kind, target: typeof b.target === 'string' ? b.target.slice(0, 60) : null, text: TS(b.text, LIMITS.text),
        decision: kind === 'reply' ? decision : null, due: kind === 'reply' ? DTS(b.due) : '', client_id: b.client_id.toLowerCase(),
        sub_no: b.sub_no == null ? null : NO(b.sub_no) ?? (() => { throw bad(); })() });
    },
    confirm: (w, b) => rpc('mr_confirm', w, { ...where(b), expect_no: NO(b.expect_no) }),
    unconfirm: (w, b) => rpc('mr_unconfirm', w, where(b)),
    deadline_save: (w, b) => rpc('mr_deadline_save', w, { ...where(b), deadlines: { submit: DTS(obj(b.deadlines).submit), reply: DTS(obj(b.deadlines).reply) } }),
    settings_save: (w, b) => rpc('mr_settings_save', w, { key: str(b.key, 20), value: obj(b.value), expect_version: VER(b.expect_version) }),
    members_list: w => rpc('mr_members_list', w, {}),
    stores_save: (w, b) => rpc('mr_stores_save', w, { stores: Array.isArray(b.stores) ? b.stores.slice(0, 61).map(s => ({
      store_id: str(s && s.store_id, 30), name: str(s && s.name, 80), am_user: s && s.am_user ? str(s.am_user, 40) : null,
      sort: Number.isInteger(s && s.sort) && s.sort >= 0 && s.sort <= 9999 ? s.sort : 0, active: !(s && s.active === false), expect_version: VER(s && s.expect_version) })) : null }),
    access_get: (w, b) => rpc('mr_access_get', w, { ym: str(b.ym, 8) }),
    access_save: (w, b) => {
      if (!Array.isArray(b.stores)) throw bad();
      return rpc('mr_access_save', w, { stores: b.stores.slice(0, 61).map(s => {
        s = obj(s);
        if (s.viewer_emps != null && !Array.isArray(s.viewer_emps)) throw bad();
        return { store_id: str(s.store_id, 30), input_emp: EMP(s.input_emp), input_emps: EMPS(s.input_emps), viewer_emps: (s.viewer_emps || []).slice(0, 21).map(v => { const e = EMP(v); if (!e) throw bad(); return e; }),
          expect_version: VER(s.expect_version) };
      }) });
    },
    month_input_save: (w, b) => rpc('mr_month_input_save', w, { store_id: str(b.store_id, 30), ym: str(b.ym, 8), input_emp: EMP(b.input_emp), input_emps: EMPS(b.input_emps),
      expect_version: b.expect_version === undefined ? undefined : VER(b.expect_version) }),   // v1122: the month's people on the version read (Codex on PR #114); none: the SQL says update_app
    chef_save: (w, b) => rpc('mr_chef_save', w, { emp_id: EMP(b.emp_id), on: b.on === true }),
    // v1273 Head Chef Dashboard・Head Chef レビュー（SQL 20270108090000）
    // the month whose set the screen counts from (its records, the decisions at its end, open items, certifications dated in it); none = this month
    hc_data: (w, b) => rpc('mr_hc_data', w, { ym: b.ym == null || b.ym === '' ? null : (typeof b.ym === 'string' && /^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(b.ym) ? b.ym : (() => { throw bad(); })()) }),
    hc_patrol_save: (w, b) => rpc('mr_hc_patrol_save', w, normHcPatrol(b.patrol)),
    hc_action: (w, b) => rpc('mr_hc_action', w, normHcAction(b)),   // v1275 やること
    hc_patrol_delete: (w, b) => { if (typeof b.id !== 'string' || !RID.test(b.id)) throw bad(); return rpc('mr_hc_patrol_delete', w, { id: b.id.toLowerCase(), expect_version: HV(b.expect_version) }); },
    hc_settings_save: (w, b) => {
      const key = b.key === 'score' || b.key === 'split' ? b.key : (() => { const e = new Error('bad_key'); e.code = 'bad_key'; throw e; })();
      return rpc('mr_hc_settings_save', w, { key, value: key === 'score' ? normHcScore(b.value) : normHcSplit(b.value), expect_version: HV(b.expect_version) });
    },
    hc_review_list: (w, b) => rpc('mr_hc_review_list', w, { ym: str(b.ym, 8) }),
    hc_review_get: (w, b) => rpc('mr_hc_review_get', w, { ym: str(b.ym, 8), author: b.author == null ? null : (typeof b.author === 'string' && RID.test(b.author) ? b.author.toLowerCase() : (() => { throw bad(); })()) }),
    hc_review_save: (w, b) => rpc('mr_hc_review_save', w, { ym: str(b.ym, 8), expect_version: HV(b.expect_version), body: normHcBody(b.body) }),
    // stamp: the patrol records and settings the screen made the numbers from (hc_data's stamp); the SQL refuses a changed one (stale_data)
    hc_review_submit: (w, b) => { const ym = str(b.ym, 8); if (typeof b.stamp !== 'string' || !/^[0-9a-f]{32}$/.test(b.stamp)) throw bad();
      return rpc('mr_hc_review_submit', w, { ym, expect_version: HV(b.expect_version), stamp: b.stamp, snapshot: normHcSnap(b.snapshot, ym) }); },
    hc_post: (w, b) => {
      const kind = KINDS.includes(b.kind) ? b.kind : null;
      if (!kind || typeof b.author !== 'string' || !RID.test(b.author) || typeof b.client_id !== 'string' || !RID.test(b.client_id) || typeof b.text !== 'string'
        || typeof b.target !== 'string' || !/^(review|company|score|consult|store:[A-Za-z0-9_-]{1,24})$/.test(b.target)) throw bad();
      const decision = kind === 'reply' && b.decision != null && b.decision !== '' ? (DECISIONS.includes(b.decision) ? b.decision : (() => { throw bad(); })()) : null;
      return rpc('mr_hc_post', w, { ym: str(b.ym, 8), author: b.author.toLowerCase(), kind, target: b.target, text: TS(b.text, LIMITS.text), decision,
        // the submitted version on the screen (always sent: a reply stays with the version that was read)
        due: kind === 'reply' ? DTS(b.due) : '', client_id: b.client_id.toLowerCase(), sub_no: NO(b.sub_no) || (() => { throw bad(); })() });
    },
    // the version on the screen and the state read (both always sent: an old screen neither confirms a newer version nor takes back a later confirmation)
    hc_confirm: (w, b) => rpc('mr_hc_confirm', w, { ym: str(b.ym, 8), author: typeof b.author === 'string' && RID.test(b.author) ? b.author.toLowerCase() : null,
      expect_no: HV(b.expect_no), expect_state: HV(b.expect_state) }),
    hc_unconfirm: (w, b) => rpc('mr_hc_unconfirm', w, { ym: str(b.ym, 8), author: typeof b.author === 'string' && RID.test(b.author) ? b.author.toLowerCase() : null,
      expect_no: HV(b.expect_no), expect_state: HV(b.expect_state) }),
    hc_deadline_save: (w, b) => rpc('mr_hc_deadline_save', w, { ym: str(b.ym, 8), deadlines: { submit: DTS(obj(b.deadlines).submit), reply: DTS(obj(b.deadlines).reply) }, expect_version: HV(b.expect_version) }),
    demo_reset: async w => {
      const x = await rpc('mr_whoami', w, {});
      const ym = x && x.demo && /^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(x.demo.ym || '') ? x.demo.ym : '2026-10';
      return rpc('mr_demo_reset', w, demoData(ym));
    },
  };
  // The first edition's reply / completion steps (v1066–v1068) are not part of v2.
  const GONE = ['reply_save', 'reply_delete', 'reply_send', 'complete', 'result_save'];
  const ERR = { forbidden: 403, disabled: 403, email_required: 403, actor_required: 401, pin_check_missing: 503, conflict: 409, not_found: 404, bad_value: 400, bad_key: 400,
    bad_candidate: 400, not_available: 409, locked: 409, incomplete: 422, unchanged: 409, new_version: 409, legacy: 409, not_submitted: 409,
    not_confirmed: 409, role_exists: 409, member_stopped: 409, gone: 410, update_app: 409, referenced: 409, closed: 409, stale: 409, stale_data: 409, bad_state: 409 };

  return async function handle(req) {
    const origin = req.headers.get('origin');
    if (origin && !origins.includes(origin)) return new Response(JSON.stringify({ error: 'origin' }), { status: 403 });
    const cors = origin ? { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization, apikey, content-type', 'access-control-allow-methods': 'POST, OPTIONS', vary: 'origin' } : {};
    const json = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST') return json({ error: 'method' }, 405);
    let body;
    try { const t = await req.text(); if (t.length > 100000) return json({ error: 'too_large' }, 413); body = JSON.parse(t || '{}'); } catch { return json({ error: 'bad_json' }, 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'bad_json' }, 400);
    if (GONE.includes(body.action)) return json({ error: 'gone' }, 410);
    const fn = Object.prototype.hasOwnProperty.call(ACTIONS, body.action) ? ACTIONS[body.action] : null;
    if (!fn) return json({ error: 'unknown_action' }, 400);
    try {
      const who = await actorOf(req, body);
      if (!who || who.deny || !who.actor) {
        console.warn('mid-review unauthorized', body.action, (who && who.deny) || 'none');
        return json({ error: 'unauthorized' }, 401);
      }
      return json(await fn(who, body));
    } catch (e) {
      const msg = String(e.message || 'error'), code = msg.split(/[\s:]/)[0];
      const status = ERR[code] || 500;
      if (status === 500) console.error('mid-review', body && body.action, safeErr(e));
      // 'incomplete' carries the missing items' codes (made by the server from fixed keys).
      if (code === 'incomplete') {
        const rest = msg.slice('incomplete'.length).trim();
        return json({ error: code, missing: rest ? rest.split(',').filter(x => /^[a-z]+(:[A-Za-z0-9_?-]{1,40}){0,2}$/.test(x)).slice(0, 100) : [] }, status);
      }
      return json({ error: status === 500 ? 'error' : code }, status);
    }
  };
}
export { ROLES };
