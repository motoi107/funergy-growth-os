// @ts-nocheck
// usage-beat（v1267・UI案116 の段階①）：Supabase の Edge Functions に貼る 1 ファイル。中身は supabase/functions/usage-beat/handler.mjs と index.ts の Deno.serve の行をつないだだけ（鍵は入っていない）。
// 新しい関数 usage-beat として作り、Verify JWT は OFF（関数の中で確かめる）。先に ② の SQL を流す。

// usage-beat（v1267・UI案116 の段階①）：アプリの使われ方の区間を、名前を残さずに受け取る。仕様：docs/USAGE_RECORD_V1267_JA.md
// ・だれか：PIN のログインの印（本文の pin_session）を関数 work-requests の whoami に確かめてもらう（PIN を確かめるコードは入れない）。
//   店のタブレット（店舗の PIN）は whoami が断る＝記録しない。社員 ID は SQL に渡して週の番号を作るためだけに使い、どこにも書かない。
//   名前・役割は SQL に渡さない（区分・所属店舗は SQL が社員マスターから決める）。
// ・スイッチ（usage_private.settings.enabled）が OFF なら、本人を確かめる前に {off:true} を返す（work-requests を呼ばない）。
//   記録しているときは、答えに記録の期間の番号（pid）を付ける。アプリは区間を開いた時の番号を区間に付ける（pd）。
// ・本文の ct（送った時の端末の時計）と、本文を受け取った時刻（rt・本人の確かめを待つ前）のずれを直してから、区間の時刻を確かめる。
//   SQL にも rt を渡し、同じずれで直す（本人の確かめを待った時間をずれに入れない）。
// ・中身・本文・IP・ユーザーエージェントはログに出さない。鍵は無い（Supabase の SUPABASE_URL・SUPABASE_SERVICE_ROLE_KEY・SUPABASE_ANON_KEY だけ）。
export const FN = 1;
export function postgrestDb({ fetch, url, key }) {
  const h = { apikey: key, authorization: 'Bearer ' + key, 'content-type': 'application/json' };
  return {
    async rpc(name, p) {
      if (!/^usage_[a-z0-9_]+$/.test(name)) throw new Error('bad_rpc');
      const r = await fetch(`${url}/rest/v1/rpc/${name}`, { method: 'POST', headers: h, body: JSON.stringify(p === undefined ? {} : { p }) });
      const t = await r.text();
      if (!r.ok) { let m = t; try { m = JSON.parse(t).message || t; } catch { /* keep text */ } const e = new Error(String(m).slice(0, 400)); e.status = r.status; throw e; }
      return t ? JSON.parse(t) : null;
    },
  };
}

const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const HOW = ['nav', 'hidden', 'idle', 'sleep', 'logout', 'switch', 'other', 'cont'];
const DV = ['pc', 'iphone', 'ipad', 'android', 'tablet'];
const SH = ['web', 'pwa', 'app'];
const MAX_SEGS = 200;
const MAX_LEN = 3 * 3600e3;       // 1 つの区間は 3 時間まで
const PAST = 36 * 3600e3;          // 36 時間前まで（端末にためるのは 1 日）
const FUTURE = 2 * 60e3;           // 端末の時計のずれを直したあと、送るあいだの分だけ
const CT_MIN = 1.5e12, CT_MAX = 5e12;
// 区間を確かめて、決まった項目だけにする（ほかの項目は捨てる）。合わなければ null（数えて捨てる）。
// skew＝受け取った時刻 − 送った時の端末の時計（端末の時計のずれ）。時刻の範囲はずれを直して確かめ、送るのは端末の時刻のまま（SQL が直す）
export function cleanSeg(x, now, skew = 0) {
  if (!obj(x)) return null;
  if (typeof x.id !== 'string' || !/^[0-9a-f]{32}$/.test(x.id)) return null;
  if (typeof x.p !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(x.p)) return null;
  const t = x.t == null ? '' : x.t;
  if (typeof t !== 'string' || !/^[a-z0-9_]{0,24}$/.test(t)) return null;
  const vs = x.vs == null ? '' : x.vs;
  if (typeof vs !== 'string' || !/^[A-Za-z0-9_-]{0,30}$/.test(vs)) return null;
  if (!Number.isSafeInteger(x.s) || !Number.isSafeInteger(x.e)) return null;
  if (!(x.e > x.s) || x.e - x.s > MAX_LEN || x.s + skew < now - PAST || x.e + skew > now + FUTURE) return null;
  if (!HOW.includes(x.how) || !DV.includes(x.dv) || !SH.includes(x.sh)) return null;
  if (typeof x.nv !== 'boolean' || typeof x.ns !== 'boolean') return null;
  if (!Number.isSafeInteger(x.pd) || x.pd < 1) return null;            // 区間を開いた時の記録の期間の番号
  return { id: x.id, p: x.p, t, vs, s: x.s, e: x.e, how: x.how, dv: x.dv, sh: x.sh, nv: x.nv, ns: x.ns, pd: x.pd };
}

export function createHandler(deps) {
  const env = deps.env;
  const fetch = deps.fetch || globalThis.fetch.bind(globalThis);
  const now = deps.now || (() => Date.now());
  const url = env('SUPABASE_URL'), service = env('SUPABASE_SERVICE_ROLE_KEY'), anon = env('SUPABASE_ANON_KEY');
  const db = deps.db || postgrestDb({ fetch, url, key: service });
  const wrUrl = env('USAGE_WR_URL') || (url + '/functions/v1/work-requests');
  const origins = [...new Set(['https://funergy-plus.com', 'capacitor://localhost', ...String(env('USAGE_ALLOWED_ORIGINS') || '').split(',').map(s => s.trim()).filter(Boolean)])];
  const cache = new Map();   // sha256(印) → { a, exp }（社員 ID だけ。10 分。同じ印で何度も work-requests を呼ばない）
  const enc = new TextEncoder();
  const sha = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');
  let onCache = null;        // スイッチと記録の期間の番号（30 秒覚える）

  async function whoami(tok) {
    if (typeof deps.whoami === 'function') {
      let w; try { w = await deps.whoami(tok); } catch { return { err: 'auth_unavailable' }; }
      return w && typeof w.emp === 'string' && w.emp && w.emp.length <= 64 ? { emp: w.emp } : { deny: 'pin' };
    }
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 8000);
    try {
      const r = await fetch(wrUrl, { method: 'POST', signal: ac.signal, headers: { apikey: anon, authorization: 'Bearer ' + anon, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'whoami', pin_session: tok }) });
      const body = await r.text();
      if (r.status === 401 || r.status === 403) return { deny: 'pin' };
      if (!r.ok) return { err: 'auth_unavailable' };
      let j = null; try { j = JSON.parse(body); } catch { return { err: 'auth_unavailable' }; }
      const me = obj(j && j.me);
      return me && typeof me.emp === 'string' && me.emp && me.emp.length <= 64 ? { emp: me.emp } : { deny: 'pin' };
    } catch { return { err: 'auth_unavailable' }; }
    finally { clearTimeout(t); }
  }
  async function actorOf(body) {
    const tok = body.pin_session;
    if (typeof tok !== 'string' || !tok || tok.length > 4000) return { deny: 'none' };
    const h = await sha(tok);
    const c = cache.get(h);
    if (c && c.exp > now()) return c.a;
    const a = await whoami(tok);
    if (a.err) return a;
    if (cache.size > 500) cache.clear();
    cache.set(h, { a, exp: now() + (a.deny ? 60000 : 600000) });
    return a;
  }
  async function isOn() {
    if (onCache && onCache.exp > now()) return onCache;
    const r = obj(await db.rpc('usage_on'));
    const pid = r && Number.isSafeInteger(r.pid) && r.pid >= 1 ? r.pid : null;
    onCache = { on: !!(r && r.on === true && pid), pid, exp: now() + 30000 };
    return onCache;
  }

  return async function handler(req) {
    const origin = req.headers.get('origin');
    const okOrigin = origin && origins.includes(origin) ? origin : null;
    const cors = okOrigin ? { 'access-control-allow-origin': okOrigin, 'access-control-allow-headers': 'authorization, apikey, content-type', 'access-control-allow-methods': 'POST, OPTIONS', vary: 'origin' } : {};
    const json = (v, s = 200) => new Response(JSON.stringify({ ...v, fn: FN }), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors } });
    const rt = now();          // 受け取った時刻（時計のずれを直す基準。本人の確かめを待つ前）
    try {
      if (req.method === 'OPTIONS') return new Response(null, { status: okOrigin ? 204 : 403, headers: cors });
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      if (origin && !okOrigin) return json({ error: 'origin' }, 403);
      let body;
      try { const t = await req.text(); if (t.length > 120000) return json({ error: 'too_large' }, 413); body = JSON.parse(t || '{}'); } catch { return json({ error: 'bad_value' }, 400); }
      if (!obj(body) || body.action !== 'beat') return json({ error: 'bad_value' }, 400);
      if (!Array.isArray(body.segs) || body.segs.length > MAX_SEGS) return json({ error: 'bad_value' }, 400);
      if (!Number.isSafeInteger(body.ct) || body.ct < CT_MIN || body.ct > CT_MAX) return json({ error: 'bad_value' }, 400);
      const sw = await isOn();
      if (!sw.on) return json({ ok: true, off: true });
      const a = await actorOf(body);
      if (a.err) return json({ error: a.err }, 503);
      if (a.deny) return json({ error: 'unauthorized' }, 401);
      const t = now();
      const skew = rt - body.ct;
      const segs = [];
      let dropped = 0;
      for (const x of body.segs) { const c = cleanSeg(x, t, skew); if (c) segs.push(c); else dropped++; }
      if (!segs.length) return json({ ok: true, saved: 0, dropped, pid: sw.pid });
      const v = (typeof body.v === 'string' || typeof body.v === 'number') && /^\d{1,6}$/.test(String(body.v)) ? String(body.v) : '';
      const r = obj(await db.rpc('usage_beat', { emp_id: a.emp, v, ct: body.ct, rt, segs })) || {};
      if (r.off === true) { onCache = { on: false, pid: null, exp: now() + 30000 }; return json({ ok: true, off: true }); }
      const pid = Number.isSafeInteger(r.pid) && r.pid >= 1 ? r.pid : null;
      if (pid && pid !== sw.pid) onCache = { on: true, pid, exp: now() + 30000 };   // 止めて、また始めた：新しい番号を覚え直す
      return json({ ok: true, saved: Number(r.saved) || 0, dropped: dropped + (Number(r.dropped) || 0), ...(pid ? { pid } : {}) });
    } catch (e) {
      const m = String((e && e.message) || '');
      const code0 = m.split(/[\s:]/)[0];
      if (code0 === 'forbidden') return json({ error: 'forbidden' }, 403);   // 退職した人など（SQL が断る）
      if (code0 === 'bad_value') return json({ error: 'bad_value' }, 400);
      // SQL がまだ（関数・表が無い）のときだけ。ほかは server_error（中身はログにも出さない）
      if ((e && e.status === 404) || /(function|relation|schema) \S*usage_[a-z_]+(\([^)]*\))?"? does not exist|Could not find the function public\.usage_/.test(m)) return json({ error: 'usage_missing' }, 503);
      console.error('usage-beat', code0.slice(0, 40));
      return json({ error: 'server_error' }, 500);
    }
  };
}

Deno.serve(createHandler({ env: (key) => Deno.env.get(key) }));
