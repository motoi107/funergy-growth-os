// PostgREST と Edge Function のまね（計測用・合成データだけ）。アプリが使う形だけを返す。
// 読み：select・eq/neq/gt/gte/lt/lte/like/ilike/in/is・not.・or=(…)・order・limit/offset・Range ヘッダー
// 書き：POST（upsert：merge-duplicates）・PATCH（条件つき）・DELETE。app_state の updated_at は渡された値（無ければ今）
// rpc/app_state_index：key・updated_at・md5(value::text)・バイト数（v1098 の差分の取り込みが使う。HAS_INDEX=0 なら 404）
import crypto from 'node:crypto';
import { createHandler as createSecureState, csIsKey, hrIsKey } from '../../supabase/functions/secure-state/handler.mjs';
import { createCsq4Db } from './csq4-db.mjs';
import { createBcDb } from './bc-db.mjs';
// v1140：SS_REAL=1 のとき、本物の関数 secure-state（handler）をこの模擬サーバーの REST につなぐ（サーバーの鍵は SS_SERVICE）。
// PIN のログインの印は人ごと（perf-session:<社員 ID>）・work-requests の whoami はその人を返す（live は false＝画面は今までどおり）。
// RLS_CS=1 のとき、公開の鍵（アプリ）からは Career Score のキーを読めない・書けない（SQL 20261109090000 のまね）。
const SS_SERVICE = 'mock-service-key';
const WR_ROLE = { ceo: 'ceo', gm: 'gm', am: 'am', office: 'office', office_crew: 'office_crew' };
const WR_G = { gm: 6, am: 5, g4: 4, chef: 4, sl: 3, g2: 2 };

const PK = { app_state: ['key'], app_settings: ['key'], employees: ['id'], stores: ['id'], ingredients: ['code'], recipes: ['id'], vendors: ['id'], categories: ['code'], tip_labor: ['restaurant_guid', 'business_date'], toast_sales: ['restaurant_guid', 'business_date'], shift_availability: ['store_id', 'week', 'name'], shift_plans: ['store_id', 'week'] };

function likeRe(pat) {
  let s = '';
  for (const ch of pat) s += ch === '*' || ch === '%' ? '.*' : ch === '_' ? '.' : ch.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('^' + s + '$', 's');
}
function splitTop(s) { // カンマで分ける（括弧と引用符の中は分けない）
  const out = []; let depth = 0, q = false, cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '\\') { cur += c + s[++i]; continue; } if (c === '"') q = false; cur += c; continue; }
    if (c === '"') { q = true; cur += c; continue; }
    if (c === '(') depth++; if (c === ')') depth--;
    if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (cur !== '') out.push(cur);
  return out;
}
const unq = v => (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') ? v.slice(1, -1).replace(/\\(.)/g, '$1') : v;
function cell(row, col) { const v = row[col]; return v == null ? v : (typeof v === 'object' ? JSON.stringify(v) : String(v)); }
function test(row, col, opExpr) {
  let neg = false;
  if (opExpr.startsWith('not.')) { neg = true; opExpr = opExpr.slice(4); }
  const dot = opExpr.indexOf('.'); const op = opExpr.slice(0, dot); const val = opExpr.slice(dot + 1);
  const v = cell(row, col); let r;
  switch (op) {
    case 'eq': r = v != null && v === unq(val); break;
    case 'neq': r = v != null && v !== unq(val); break;
    case 'gt': r = v != null && v > val; break;
    case 'gte': r = v != null && v >= val; break;
    case 'lt': r = v != null && v < val; break;
    case 'lte': r = v != null && v <= val; break;
    case 'like': r = v != null && likeRe(unq(val)).test(v); break;
    case 'ilike': r = v != null && new RegExp(likeRe(unq(val)).source, 'is').test(v); break;
    case 'in': { const list = splitTop(val.replace(/^\(|\)$/g, '')).map(unq); r = v != null && list.includes(v); break; }
    case 'is': r = val === 'null' ? v == null : val === 'true' ? v === 'true' : val === 'false' ? v === 'false' : false; break;
    default: throw new Error('op ' + op);
  }
  return neg ? !r : r;
}
function orTest(row, expr) { // (a.like.x,b.eq.y)
  return splitTop(expr.replace(/^\(|\)$/g, '')).some(p => { const d = p.indexOf('.'); return test(row, p.slice(0, d), p.slice(d + 1)); });
}
const RESERVED = new Set(['select', 'order', 'limit', 'offset', 'or', 'on_conflict', 'columns']);
function filterRows(rows, u) {
  const conds = [];
  for (const [k, v] of u.searchParams) { if (!RESERVED.has(k)) conds.push([k, v]); }
  const ors = u.searchParams.getAll('or');
  return rows.filter(r => conds.every(([k, v]) => test(r, k, v)) && ors.every(o => orTest(r, o)));
}
function project(rows, sel) {
  if (!sel || sel === '*') return rows;
  const cols = sel.split(',').map(s => s.trim()).filter(Boolean);
  return rows.map(r => { const o = {}; for (const c of cols) o[c] = r[c] === undefined ? null : r[c]; return o; });
}
function nowTs() { const d = new Date(); return d.toISOString().replace('Z', '') + String(Math.floor(Math.random() * 1000)).padStart(3, '0') + '+00:00'; }

// v1104：v1101 の共有保存保護（本番は Codex が別に入れた SQL。このリポジトリに SQL は無い）のまね。
// 保護 ON（FIN_GUARD=1・既定）のとき、10 店 20 キーへの古い無条件の書き込み（POST・PATCH）は、
// 同じ要求の中のほかの行ごと断る（PostgreSQL の trigger が 1 つの文をまるごと止めるのと同じ）。
// 書けるのは rpc/financial_web_commit だけ（行全体の値と版を照らす・同じ request_id は同じ答え）。
const FIN_STORES = ['F01', 'F02', 'F03', 'F03-G', 'F04-A', 'F04-K', 'F04-P', 'F05', 'F06', 'F07'];
const FIN_KEYS = new Set(FIN_STORES.flatMap(s => ['daily_actuals_' + s, 'spl_budgets_v2_' + s]));
function finTs() { const d = new Date(); return d.toISOString().replace(/\.(\d{3})Z$/, (m, ms) => '.' + ms + String(Math.floor(Math.random() * 1000)).padStart(3, '0') + '+00:00'); }

export function createMock(data) {
  const T = {}; for (const [k, v] of Object.entries(data.tables)) T[k] = v.slice();
  const opts = { hasIndex: process.env.HAS_INDEX !== '0', toastDelay: Number(process.env.TOAST_DELAY_MS || 1500), toastStamp: process.env.MOCK_TOAST_STAMP || 'on', finGuard: process.env.FIN_GUARD !== '0', ssReal: process.env.SS_REAL === '1', csq4: process.env.CSQ4_DB === '1', bcReal: process.env.BC_REAL === '1', rlsCs: process.env.RLS_CS === '1', rlsHr: process.env.RLS_HR === '1', rlsIu: process.env.RLS_IU === '1' };
  // v1260：RLS_IU=1 は SQL 20261227090000 のあと（棚卸しの前倒し inv_unlock は公開の鍵で読めるが書けない・書くのは secure-state だけ）
  const ss = { calls: 0, anonCs: 0, anonHr: 0 };
  // v1142：RLS_HR=1 は SQL 20261111090000 のあと（公開の鍵では採用・お悩み相談室のキーを読めない・書けない）
  const hid = k => (opts.rlsCs && csIsKey(k)) || (opts.rlsHr && hrIsKey(k));
  const receipts = new Map();
  const fin = { drop: 0, commits: 0, fail: {}, failed: 0 };   // v1104：次の保存の答えを落とす回数・書けた回数／v1107：店ごとに保存をサーバーのエラー（3 秒の上限で取り消し）にする回数
  const keyOf = (t, r) => (PK[t] || ['id']).map(c => String(r[c])).join('|');
  const idx = {}; function index(t) { if (!idx[t]) { idx[t] = new Map(); T[t].forEach((r, i) => idx[t].set(keyOf(t, r), i)); } return idx[t]; }
  const json = (status, body, headers) => ({ status, body: body === undefined ? '' : JSON.stringify(body), headers });

  function rest(method, table, u, headers, body) {
    if (!T[table]) T[table] = [];
    const anonCs = table === 'app_state' && headers['apikey'] !== SS_SERVICE;
    if ((opts.rlsCs || opts.rlsHr) && anonCs && method !== 'GET' && method !== 'HEAD') {
      let arr = []; try { arr = JSON.parse(body || '[]'); } catch (e) { }
      if ((Array.isArray(arr) ? arr : [arr]).some(r => r && hid(r.key)) || filterRows(T[table], u).some(r => hid(r.key) && method !== 'POST')) return json(401, { code: '42501', message: 'new row violates row-level security policy' });
    }
    if (opts.rlsIu && anonCs && method !== 'GET' && method !== 'HEAD') {
      let arr = []; try { arr = JSON.parse(body || '[]'); } catch (e) { }
      if ((Array.isArray(arr) ? arr : [arr]).some(r => r && r.key === 'inv_unlock') || (method !== 'POST' && filterRows(T[table], u).some(r => r.key === 'inv_unlock'))) { ss.anonIu = (ss.anonIu || 0) + 1; return json(401, { code: '42501', message: 'new row violates row-level security policy for table "app_state"' }); }
    }
    const rows = T[table];   // 書くのは表そのもの（隠すキーへの書き込みは上で断る）
    if (method === 'GET' || method === 'HEAD') {
      let out = filterRows((opts.rlsCs || opts.rlsHr) && anonCs ? rows.filter(r => !hid(r.key)) : rows, u);
      if (table === 'app_state' && headers['apikey'] !== SS_SERVICE) { ss.anonCs += out.filter(r => csIsKey(r.key)).length; ss.anonHr += out.filter(r => hrIsKey(r.key)).length; }
      const order = u.searchParams.get('order');
      if (order) { const [c, dir] = order.split(',')[0].split('.'); out = out.slice().sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (dir === 'desc' ? -1 : 1)); }
      let from = 0, to = out.length - 1;
      const rg = headers['range']; if (rg) { const m = /^(\d+)-(\d+)$/.exec(rg); if (m) { from = +m[1]; to = Math.min(+m[2], to); } }
      if (u.searchParams.has('offset')) from = +u.searchParams.get('offset');
      if (u.searchParams.has('limit')) to = Math.min(to, from + +u.searchParams.get('limit') - 1);
      const page = out.slice(from, to + 1);
      return json(rg ? 206 : 200, project(page, u.searchParams.get('select')), { 'content-range': (page.length ? from + '-' + (from + page.length - 1) : '*') + '/' + out.length });
    }
    if (method === 'POST') {
      let arr = JSON.parse(body || '[]'); if (!Array.isArray(arr)) arr = [arr];
      if (table === 'app_state' && opts.finGuard && arr.some(r => FIN_KEYS.has(r && r.key)))
        return json(400, { code: 'P0001', message: 'financial_guard_legacy_write_rejected' });
      const ix = index(table); const out = [];
      for (const r of arr) {
        const rec = Object.assign({}, r);
        if (table === 'app_state' && !rec.updated_at) rec.updated_at = nowTs();
        const k = keyOf(table, rec);
        if (ix.has(k)) { const i = ix.get(k); if (/ignore-duplicates/.test(headers['prefer'] || '')) continue; rows[i] = Object.assign({}, rows[i], rec); out.push(rows[i]); }
        else { ix.set(k, rows.length); rows.push(rec); out.push(rec); }
      }
      return /return=representation/.test(headers['prefer'] || '') ? json(201, out) : json(201);
    }
    if (method === 'PATCH') {
      const patch = JSON.parse(body || '{}'); const hit = filterRows(rows, u);
      if (table === 'app_state' && opts.finGuard && hit.some(r => FIN_KEYS.has(r.key)))
        return json(400, { code: 'P0001', message: 'financial_guard_legacy_write_rejected' });
      for (const r of hit) Object.assign(r, patch, table === 'app_state' && !patch.updated_at ? { updated_at: nowTs() } : {});
      return /return=representation/.test(headers['prefer'] || '') ? json(200, project(hit, u.searchParams.get('select'))) : json(204);
    }
    if (method === 'DELETE') { const hit = new Set(filterRows(rows, u)); T[table] = rows.filter(r => !hit.has(r)); delete idx[table]; return json(204); }
    return json(405, { error: 'method' });
  }
  function rpc(name, body, u) {
    if (name === 'app_state_index') {   // supabase/migrations/20261027090000_app_state_index.sql と同じ答え（印は中身の md5）
      if (!opts.hasIndex) return json(404, { code: 'PGRST202', message: 'Could not find the function' });
      const p = JSON.parse(body || '{}'); const ex = Array.isArray(p.p_skip_prefix) ? p.p_skip_prefix : [];
      let out = T.app_state.filter(r => !(hid(r.key) && u.__anon)).filter(r => !ex.some(x => x && String(r.key).startsWith(x))).map(r => { const s = JSON.stringify(r.value); return { key: r.key, updated_at: r.updated_at, h: crypto.createHash('md5').update(s).digest('hex'), n: Buffer.byteLength(s) }; });
      if (u.searchParams.get('order')) out.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
      const off = +(u.searchParams.get('offset') || 0), lim = u.searchParams.has('limit') ? +u.searchParams.get('limit') : out.length;
      return json(200, out.slice(off, off + lim));
    }
    if (name === 'employee_access_state') return json(200, { blocked: false, pin: 'ok', manager: 'none', stopped: false });
    // v1259：MT_DB=1 のとき、supabase/migrations/20261226100000_toast_order_mix.sql を PGlite に流し、表 toast_order_mix(_days) の合成データで
    // 本物の menu_trend_seg・menu_trend_people を動かす（GET・引数は URL）。MT_DB が無いときは本番に関数が無いのと同じ 404。
    if (name === 'menu_trend_seg' || name === 'menu_trend_people') {
      if (process.env.MT_DB !== '1') return json(404, { code: 'PGRST202', message: 'Could not find the function public.' + name });
      return (async () => {
        const db = await mtDb();
        const q = u.searchParams, body2 = body ? JSON.parse(body) : {};
        const arg = k => (q.has(k) ? q.get(k) : body2[k]);
        const items = arg('p_items'), arr = Array.isArray(items) ? '{' + items.map(x => '"' + String(x).replace(/["\\]/g, '') + '"').join(',') + '}' : String(items || '{}');
        let rows;
        try { rows = (await db.query(`select * from public.${name}($1, $2::date, $3::date, $4, $5::text[])`, [arg('p_guid'), arg('p_from'), arg('p_to'), arg('p_unit'), arr])).rows; }
        catch (e) { return json(400, { code: 'XX000', message: String(e.message || e).slice(0, 200) }); }
        rows = rows.map(r => { const o = {}; for (const [k, v] of Object.entries(r)) o[k] = v instanceof Date ? v.toISOString().slice(0, 10) : v; return o; });
        const off = +(q.get('offset') || 0), lim = q.has('limit') ? +q.get('limit') : rows.length;
        mtStats.calls.push(name);
        return json(200, rows.slice(off, off + lim));
      })();
    }
    // v1193：supabase/migrations/20261211090000_pv_doc.sql の pv_save と同じ答え（サーバーの鍵だけ・読んだ版のときだけ書く・記録を 1 行足す）
    if (name === 'pv_save') {
      if (u.__anon) return json(401, { code: '42501', message: 'permission denied for function pv_save' });
      const p = JSON.parse(body || '{}');
      if (!T.pv_doc) T.pv_doc = []; if (!T.pv_log) T.pv_log = [];
      const cur = T.pv_doc.find(r => r.id === 1), t = new Date().toISOString();
      const logRow = (ver, before) => T.pv_log.push({ id: T.pv_log.length + 1, at: t, ver, by_emp: p.p_by_emp, by_name: p.p_by_name, by_role: p.p_by_role, via: 'fn', reason: p.p_reason, summary: p.p_summary, before, after: p.p_doc });
      if (!cur) {
        if (p.p_expect !== 0) return json(200, { ok: false, conflict: true, ver: 0 });
        T.pv_doc.push({ id: 1, doc: p.p_doc, ver: 1, updated_at: t, by_emp: p.p_by_emp, by_name: p.p_by_name, by_role: p.p_by_role }); logRow(1, null);
        return json(200, { ok: true, ver: 1, at: t });
      }
      if (cur.ver !== p.p_expect) return json(200, { ok: false, conflict: true, ver: cur.ver });
      if (JSON.stringify(cur.doc) === JSON.stringify(p.p_doc)) return json(200, { ok: true, same: true, ver: cur.ver, at: cur.updated_at });
      const before = cur.doc; Object.assign(cur, { doc: p.p_doc, ver: cur.ver + 1, updated_at: t, by_emp: p.p_by_emp, by_name: p.p_by_name, by_role: p.p_by_role }); logRow(cur.ver, before);
      return json(200, { ok: true, ver: cur.ver, at: t });
    }
    if (name === 'financial_web_receipt') {
      const p = JSON.parse(body || '{}');
      return json(200, receipts.get(p.p_request_id) || { status: 'not-found', request_id: p.p_request_id });
    }
    if (name === 'financial_web_commit') {
      const p = JSON.parse(body || '{}');
      if (receipts.has(p.p_request_id)) return json(200, receipts.get(p.p_request_id));
      // v1107：本番の anon の statement_timeout（3 秒）で取り消されたときと同じ答え（書かない・受け取りも残さない）
      if ((fin.fail[p.p_store] || 0) > 0) { fin.fail[p.p_store]--; fin.failed++; return json(500, { code: '57014', message: 'canceling statement due to statement timeout' }); }
      const keys = Object.keys(p.p_writes || {});
      if (!keys.length || keys.some(k => !FIN_KEYS.has(k) || !k.endsWith('_' + p.p_store))) return json(400, { code: '22023', message: 'financial_guard_invalid' });
      const ix = index('app_state');
      for (const k of keys) {
        const cur = ix.has(k) ? T.app_state[ix.get(k)] : null, exp = p.p_expected ? p.p_expected[k] : undefined;
        const same = exp === null ? !cur : (cur && exp && cur.updated_at === exp.updated_at && JSON.stringify(cur.value) === JSON.stringify(exp.value));
        if (!same) return json(409, { code: 'PT409', message: 'financial_guard_version_conflict' });   // v1253：本番と同じ（12/4 から PT409）
      }
      const versions = {};
      for (const k of keys) {
        const at = finTs(); versions[k] = at;
        if (ix.has(k)) T.app_state[ix.get(k)] = { key: k, value: p.p_writes[k], updated_at: at };
        else { ix.set(k, T.app_state.length); T.app_state.push({ key: k, value: p.p_writes[k], updated_at: at }); }
      }
      const r = { status: 'committed', request_id: p.p_request_id, store_id: p.p_store, action: p.p_action, versions };
      receipts.set(p.p_request_id, r);
      fin.commits++;
      if (fin.drop > 0) { fin.drop--; return { status: 502, body: '' }; }   // 書けたが答えが届かない
      return json(200, r);
    }
    return json(404, { code: 'PGRST202', message: 'Could not find the function' });
  }
  /* v1259：注文ごとの取り込みの関数（PGlite・1 回だけ作る） */
  let _mtDbP = null; const mtStats = { calls: [] };
  function mtDb() {
    if (_mtDbP) return _mtDbP;
    _mtDbP = (async () => {
      const fs = await import('node:fs');
      const { PGlite } = await import('../runtime/node_modules/@electric-sql/pglite/dist/index.js');
      const db = new PGlite();
      await db.exec('create role anon; create role authenticated; create role service_role;');
      await db.exec(fs.readFileSync(new URL('../../supabase/migrations/20261226100000_toast_order_mix.sql', import.meta.url), 'utf8'));
      const om = (T.toast_order_mix || []).map(r => Object.assign({}, r, { items: r.items }));
      for (let i = 0; i < om.length; i += 2000) await db.query(`insert into public.toast_order_mix select * from jsonb_populate_recordset(null::public.toast_order_mix, $1::jsonb)`, [JSON.stringify(om.slice(i, i + 2000))]);
      const dd = T.toast_order_mix_days || [];
      if (dd.length) await db.query(`insert into public.toast_order_mix_days select * from jsonb_populate_recordset(null::public.toast_order_mix_days, $1::jsonb)`, [JSON.stringify(dd)]);
      return db;
    })();
    return _mtDbP;
  }
  function whoami(tok) {
    const m = /^perf-session:(.+)$/.exec(String(tok || ''));
    const e = m && T.employees.find(x => String(x.id) === m[1]);
    if (!e) return null;
    const d = e.data || {}, role = e.role || d.role || '', store = e.store || d.store || '';
    const grade = role === 'ceo' ? 7 : (WR_G[role] || 1);
    const am = role === 'am' ? (T.stores || []).filter(s => (s.am || (s.data && s.data.am)) === e.name).map(s => String(s.id)) : [];
    return { emp: String(e.id), name: e.name, role: WR_ROLE[role] || 'staff', grade: Math.min(grade, 6), stores: [store, ...(d.support || [])].filter(Boolean), am_stores: am, confirmed: true };
  }
  let ssHandler = null;
  let plDb = null;   // v1269：PL_DB=1 のとき、初めて使うときに作る
  let csq4 = null;   // v1208：CSQ4_DB=1 のとき、初めて使うときに作る
  function secureState(body) {
    if (!ssHandler) ssHandler = createSecureState({ now: () => (ss.now != null ? ss.now : Date.now()),   // v1260：/__ss_now で関数の時計を合わせる（棚卸しの前倒しは関数がハワイの今日で決める）
      env: k => ({ SUPABASE_URL: 'https://mock.local', SUPABASE_SERVICE_ROLE_KEY: SS_SERVICE, SUPABASE_ANON_KEY: 'mock-anon' }[k]),
      fetch: async (url, opt = {}) => {
        const u = new URL(url), h = Object.fromEntries(Object.entries(opt.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
        let r;
        if (u.pathname === '/functions/v1/work-requests') { const me = whoami(JSON.parse(opt.body || '{}').pin_session); r = me ? json(200, { me, live: false, fn: 3 }) : json(401, { error: 'unauthorized' }); }
        else if (u.pathname === '/auth/v1/user') r = json(401, { msg: 'no email login in the mock' });
        // v1208：CSQ4_DB=1 は Career Score 2026 Q4 の表と関数（csq4_*）を本物の SQL（PGlite）で答える（サーバーの鍵だけ）。v1246：キャリア設定（career_*）も
        else if (opts.csq4 && (process.env.GP_DB === '1' ? /^\/rest\/v1\/(rpc\/)?(csq4|gp|career)_/ : /^\/rest\/v1\/(rpc\/)?(csq4|career)_/).test(u.pathname) && h['apikey'] === SS_SERVICE) { if (!csq4) csq4 = createCsq4Db(); r = await (await csq4).handle((opt.method || 'GET').toUpperCase(), u, opt.body || ''); }
        // v1269：PL_DB=1 は会計 PL の置き場所（pl_*）を本物の SQL（PGlite）で答える（サーバーの鍵だけ）
        else if (process.env.PL_DB === '1' && /^\/rest\/v1\/rpc\/pl_/.test(u.pathname) && h['apikey'] === SS_SERVICE) { if (!plDb) plDb = import('./pl-db.mjs').then(m => m.createPlDb()); r = await (await plDb).handle(u.pathname, opt.body || ''); }
        else r = handle((opt.method || 'GET').toUpperCase(), u, h, opt.body || '');
        const st = r.status, nob = st === 204 || st === 205 || st === 304 || r.body === '' || r.body == null;
        return new Response(nob ? null : r.body, { status: st === 204 && !nob ? 200 : st, headers: r.headers || {} });
      } });
    ss.calls++;
    return ssHandler(new Request('https://mock.local/functions/v1/secure-state', { method: 'POST', headers: { 'content-type': 'application/json' }, body: body || '{}' }))
      .then(async res => ({ status: res.status, body: await res.text(), headers: { 'content-type': 'application/json' } }));
  }
  // v1239：BC_REAL=1 のとき、本物の関数 bonus-close（handler）と本物の SQL（PGlite）。メールのログインの代わりに試しの印（tok-<社員 ID>）を使う
  let bcDb = null;
  async function bonusClose(body, headers) {
    if (!bcDb) bcDb = createBcDb(T);
    return (await bcDb).call(body, headers || {});
  }
  function fn(name, body, headers) {
    let p = {}; try { p = JSON.parse(body || '{}'); } catch (e) { }
    if (opts.bcReal && name === 'bonus-close') return bonusClose(body, headers);
    if (opts.ssReal && name === 'secure-state') return secureState(body);
    if (opts.ssReal && name === 'work-requests' && p.action === 'whoami') { const me = whoami(p.pin_session); return me ? json(200, { me, live: false, fn: 3 }) : json(401, { error: 'unauthorized' }); }
    // v1257：「在籍に戻す」（auth-pin の restore）は本番の employee_restore と同じことをする（合成データだけ）：
    // 退職・停止の人を在籍に（退職日を消す・OS 無効を外す・版を進める）、keepOffboard でなければ、その人の退職記録（offboardings）を取消に
    if (name === 'auth-pin' && p.action === 'restore') {
      const e = T.employees.find(x => String(x.id) === String(p.emp));
      if (!e) return json(200, { ok: false, error: 'not_found' });
      const d = e.data || (e.data = {});
      const at = new Date().toISOString(), blocked = (d.status || e.status) === '退職' || d.osDisabled === true;
      if (blocked) {
        Object.assign(d, { status: '在籍', resignDate: '', osDisabled: false, _stV: (Number(d._stV) || 0) + 1, _stBy: 'mock-restore' });
        if (!p.keepOffboard) Object.assign(d, { _restoreAt: at, _restoreBy: 'mock-restore' });
        if ('status' in e) e.status = '在籍';
      }
      if (!p.keepOffboard) {
        for (const r of T.app_state) {
          if (!(r.key === 'offboardings' || /^spl_offboardings_/.test(r.key)) || !Array.isArray(r.value)) continue;
          let hit = false;
          r.value = r.value.map(x => (x && x.empId === String(p.emp) && x.status !== '取消' && !x._deleted) ? (hit = true, Object.assign({}, x, { status: '取消', _stAt: at, _stBy: 'mock-restore', _mut: Date.now() })) : x);
          if (hit) r.updated_at = nowTs();
        }
      }
      ss.restores = (ss.restores || 0) + 1;
      return json(200, { ok: true, already: !blocked, data: d, state: { found: true, blocked: false, pin: 'open', manager: 'n/a' } });
    }
    switch (name) {
      case 'auth-pin': return p.action === 'verify' ? (String(p.pin) === '9999' ? json(200, { ok: false }) : json(200, { ok: true, token: opts.ssReal && p.scope === 'staff' && p.emp ? 'perf-session:' + p.emp : 'perf-session' })) : json(200, { ok: true });   // v1127：9999 は「違う PIN」
      case 'emp-private': return json(200, { ok: true, private: {} });
      case 'hyper-worker': {
        const until = Date.now() + opts.toastDelay;
        // v1258：店・1 日の売上の取り込みは、本番の関数（v1258 の直しのあと）と同じく、その日の行の fetched_at を取り込んだ時刻にする（行が無ければ作る）。
        //   MOCK_TOAST_STAMP=insert で前の関数（fetched_at は行を作ったときだけ）、off で前の模擬（何も変えない）。合成データだけ
        if (p && p.restaurantGuid && /^\d{8}$/.test(String(p.businessDate || '')) && !p.action && opts.toastStamp !== 'off') {
          const b = String(p.businessDate), iso = b.slice(0, 4) + '-' + b.slice(4, 6) + '-' + b.slice(6, 8), T2 = T.toast_sales || (T.toast_sales = []);
          let r = T2.find(x => x.restaurant_guid === p.restaurantGuid && String(x.business_date).slice(0, 10) === iso);
          const at = new Date(until).toISOString();
          if (!r) { r = { restaurant_guid: p.restaurantGuid, business_date: iso, net_sales: 1000, guest_count: 40, lunch_sales: 400, dinner_sales: 600, lunch_guests: 16, dinner_guests: 24, takeout_count: 3, fetched_at: at }; T2.push(r); delete idx.toast_sales; }
          else if (opts.toastStamp !== 'insert') r.fetched_at = at;
        }
        return Object.assign(json(200, { ok: true, saved: 0, rows: [] }), { waitUntil: until, kind: 'toast' });
      }
      default: return json(200, { ok: false, error: 'not_configured' });
    }
  }
  function handle(method, u, headers, body) {
      const m = u.pathname.match(/^\/rest\/v1\/rpc\/([\w-]+)$/); if (m) { if (headers['apikey'] !== SS_SERVICE) u.__anon = true; return rpc(m[1], body, u); }
      const t = u.pathname.match(/^\/rest\/v1\/([\w-]+)$/); if (t) return rest(method, t[1], u, headers, body);
      const f = u.pathname.match(/^\/functions\/v1\/([\w-]+)$/); if (f) return fn(f[1], body, headers);
      return json(404, { error: 'nf' });
  }
  return { T, fin, ss, handle, mtStats, csq4Stats: async () => (csq4 ? (await csq4).stats : null), plStats: async () => (plDb ? (await plDb).stats : null) };
}
