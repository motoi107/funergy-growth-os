// @ts-nocheck
// google-reviews（v1209・11/23 の更新）：Supabase の Edge Functions に貼る 1 ファイル。中身は supabase/functions/google-reviews/handler.mjs と index.ts の Deno.serve の行をつないだだけ（鍵は入っていない）。
// Verify JWT は OFF のまま（関数の中で確かめる）。鍵は Supabase の Secrets：GOOGLE_PLACES_API_KEY（Places）・GBP_OAUTH_CLIENT_ID／SECRET（Business Profile）。先に ② と 2b の SQL を流す。

// google-reviews（v1157・UI案73）：Google の口コミ。仕様：docs/GOOGLE_REVIEWS_V1157_JA.md
// ・Places API（新）：店の総合評価・件数・Google が返す口コミ（最大 5 件）は、見るときにここで取る。Google の決まり
//   （place ID のほかは残してはいけない）に合わせ、残すのは店と place ID だけ（SQL の gr_places）。
// ・Business Profile API：自分の店の口コミ（自分のデータ）を毎日 4:30（ハワイ）に取り、gr_reviews に残す。月はハワイ時間の投稿日。
//   Google の審査が要る。審査が通るまでは「審査待ち」（つなぐことはできる・口コミは取れない）。
// ・だれか：PIN のログインの印（本文の pin_session）を関数 work-requests の whoami に確かめてもらう（PIN を確かめるコードは入れない）。
//   店のタブレット（店舗の PIN）は whoami が断る。決める・つなぐのは GM・CEO だけ。
// ・鍵（Places の API キー・Business Profile の refresh token）は画面にも答えにも出さない。
// v1209（docs/GOOGLE_PLACES_V1209_JA.md・Moto さん 11/23 10:49 HST の依頼）：
// ・店の評価と口コミ（places_now）は、その人が見られる店だけ（work-requests の whoami の stores・am_stores。CEO・GM・経理・事務Crew と
//   GM・CEO が確かめた Head Chef は全店）。Google を呼ぶ前に SQL の gr_places_take で回数を数え、上限なら呼ばない（費用の守り）。
// ・取る項目は表示に要るものだけ（評価・件数・口コミ最大 5 件・Google マップのリンク・帰属表示）。口コミは Google が関連性の順で返すもの。
// ・店を探す（places_search）は GM・CEO だけ・Text Search Pro の項目だけ（評価・件数は取らない）・オアフ島の近くを先に。
// ・口コミの中のリンク（投稿者・写真・元の口コミ・報告）は https の Google のアドレスだけを返す。
// v1209 の更新（Moto さん 11/23 14:36 HST の依頼・docs/GOOGLE_PLACES_V1209_JA.md の 11）：
// ・Google の決まりで、取った評価・口コミを残して毎朝配ることはできない（残してよいのは place ID だけ）。取るのは押したときだけのまま。
// ・見られる店：CEO・GM・経理・事務Crew＝全店／AM＝担当（管轄）の店だけ／G4 以下＝配属の店だけ（応援の店は入れない）／
//   G5 以上（AM 以外）＝今までどおり（GM・CEO が確かめた Corporate Chef は全店・ほかは whoami の店）。決めるのはここ（画面ではない）。
// ・Google の店（place ID）は、Google の住所が店の住所の目安（SQL の gr_place_hint）と合うときだけ結ぶ（gr_place_confirm）。
//   名前が合わない・同じ建物にほかの店がある（LaLa）ときは GM・CEO が手で確かめてから。確かめていない店は Google を呼ばない。
// ・回数の上限は SQL（gr_places_take）：確かめた店の数 × 1 店 1 日の回数（はじめ 1 回）。

export function postgrestDb({ fetch, url, key }) {
  const h = { apikey: key, authorization: 'Bearer ' + key, 'content-type': 'application/json' };
  return {
    async rpc(name, p) {
      if (!/^gr_[a-z0-9_]+$/.test(name)) throw new Error('bad_rpc');
      const r = await fetch(`${url}/rest/v1/rpc/${name}`, { method: 'POST', headers: h, body: JSON.stringify({ p: p ?? {} }) });
      const t = await r.text();
      if (!r.ok) { let m = t; try { m = JSON.parse(t).message || t; } catch { /* keep text */ } const e = new Error(String(m).slice(0, 400)); e.status = r.status; throw e; }
      return t ? JSON.parse(t) : null;
    },
  };
}

export const SCOPES = ['https://www.googleapis.com/auth/business.manage', 'https://www.googleapis.com/auth/userinfo.email'];
const PLACES = 'https://places.googleapis.com/v1';
const BP_ACCT = 'https://mybusinessaccountmanagement.googleapis.com/v1/accounts';
const BP_INFO = 'https://mybusinessbusinessinformation.googleapis.com/v1/';
const BP_REV = 'https://mybusiness.googleapis.com/v4/';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const STARS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };
const MGR = ['ceo', 'gm'];

const E = (code, status, extra) => { const e = new Error(code); e.code = code; e.status = status || 400; e.gr = true; if (extra) e.extra = extra; return e; };
const bad = () => E('bad_value', 400);
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const STORE = v => { if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,30}$/.test(v)) throw bad(); return v; };
const PLACE = v => { if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{10,300}$/.test(v)) throw bad(); return v; };
const LOC = v => { if (typeof v !== 'string' || !/^locations\/[0-9]{1,30}$/.test(v)) throw bad(); return v; };
const ACCT = v => { if (typeof v !== 'string' || !/^accounts\/[0-9]{1,30}$/.test(v)) throw bad(); return v; };
const YM = v => { if (typeof v !== 'string' || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(v)) throw bad(); return v; };
const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const txt = (v, n) => (typeof v === 'string' ? v.replace(CTRL, '').slice(0, n) : '');
// v1209：店の ID の並び（whoami の stores・am_stores）
const ids = v => (Array.isArray(v) ? [...new Set(v.filter(s => typeof s === 'string' && /^[A-Za-z0-9_-]{1,30}$/.test(s)))].slice(0, 60) : []);
// グレード（whoami の grade：1〜7。分からなければ 0＝いちばん狭い G4 以下の決まり）
const GRADE = v => (Number.isInteger(v) && v >= 0 && v <= 9 ? v : 0);
// SQL が古い（関数・表が無い）か
const missing = (e, re) => (e && e.status === 404) || re.test(String((e && e.message) || ''));
// v1209：https の Google のアドレスだけ（投稿者・写真・元の口コミ・報告・店の Google マップ）。それ以外は空
const GHOST = h => h === 'google.com' || h.endsWith('.google.com') || h.endsWith('.googleusercontent.com') || h.endsWith('.ggpht.com') || h === 'goo.gl' || h === 'maps.app.goo.gl';
export function gurl(v) {
  if (typeof v !== 'string' || !v || v.length > 600 || /[\u0000-\u001f\u007f\s]/.test(v)) return '';
  let u; try { u = new URL(v); } catch { return ''; }
  return u.protocol === 'https:' && !u.username && !u.password && GHOST(u.hostname.toLowerCase()) ? v : '';
}
// 帰属表示（attributions）のリンクはほかの提供元のこともある：https だけ
function hurl(v) {
  if (typeof v !== 'string' || !v || v.length > 600 || /[\u0000-\u001f\u007f\s]/.test(v)) return '';
  let u; try { u = new URL(v); } catch { return ''; }
  return u.protocol === 'https:' && !u.username && !u.password ? v : '';
}
// 店の評価と口コミで取る項目（Place Details：Enterprise + Atmosphere の料金）。店を探すときの項目（Text Search Pro の料金）
export const NOW_MASK = 'id,displayName,formattedAddress,googleMapsUri,rating,userRatingCount,reviews,attributions';
export const SEARCH_MASK = 'places.id,places.displayName,places.formattedAddress,places.googleMapsUri,places.businessStatus';
// 店を確かめるときの項目（Place Details：名前があるので Pro の料金。回数は「店を探す」と同じ上限で数える）
export const CHECK_MASK = 'id,displayName,formattedAddress';
const ALL_STORES = ['ceo', 'gm', 'office', 'office_crew'];   // 全店を見る役（アプリの getVisibleStores と同じ）
const enc = new TextEncoder();
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
export async function sha256Text(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
export function b64url(bytes) {
  let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export async function pkcePair() {
  const v = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const c = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(v))));
  return { verifier: v, challenge: c };
}
const randomState = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
function keyMatches(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
// ハワイ時間の月（YYYY-MM）と、その月の初めの時刻（UTC・ハワイは夏時間なしの -10:00）
export function hstYm(ms) { const d = new Date(ms - 10 * 3600000); return d.toISOString().slice(0, 7); }
export function hstMonthStart(ms) { const ym = hstYm(ms); return Date.parse(ym + '-01T10:00:00Z'); }
// 前の月の初め（初めて取る店は、会議で見る前の月から取る）
export function hstPrevMonthStart(ms) { const [y, m] = hstYm(ms).split('-').map(Number); const py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1;
  return Date.parse(py + '-' + String(pm).padStart(2, '0') + '-01T10:00:00Z'); }

export function createHandler(deps) {
  const env = deps.env;
  const fetch = deps.fetch || globalThis.fetch.bind(globalThis);
  const now = deps.now || (() => Date.now());
  const url = env('SUPABASE_URL'), service = env('SUPABASE_SERVICE_ROLE_KEY'), anon = env('SUPABASE_ANON_KEY');
  const db = deps.db || postgrestDb({ fetch, url, key: service });
  const wrUrl = env('GR_WR_URL') || (url + '/functions/v1/work-requests');
  const origins = [...new Set(['https://funergy-plus.com', 'capacitor://localhost', ...String(env('GR_ALLOWED_ORIGINS') || '').split(',').map(s => s.trim()).filter(Boolean)])];
  const appUrl = () => env('GR_APP_URL') || origins[0] + '/';
  const redirectUri = () => env('GBP_OAUTH_REDIRECT_URI') || (url + '/functions/v1/google-reviews');
  const client = () => ({ id: env('GBP_OAUTH_CLIENT_ID') || env('GMAIL_OAUTH_CLIENT_ID') || '', secret: env('GBP_OAUTH_CLIENT_SECRET') || env('GMAIL_OAUTH_CLIENT_SECRET') || '' });
  const placesKey = () => env('GOOGLE_PLACES_API_KEY') || '';
  const cache = new Map();   // sha256(印) → { a, exp }（60 秒。同じ印で何度も work-requests を呼ばない）
  const hits = new Map();    // 社員 ID → [時刻…]（Places を取る回数：1 分に 30 回まで。費用の守り）

  // 1 つの要求（本文まで・時間の上限つき。本文が来ないのも時間切れ）
  async function timed(u, init, ms) {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms);
    try {
      const r = await fetch(u, { ...init, signal: ac.signal });
      const body = await r.text();
      let j = null; try { j = body ? JSON.parse(body) : null; } catch { j = null; }
      return { ok: r.ok, status: r.status, j };
    } catch { return { ok: false, status: 0, j: null }; }
    finally { clearTimeout(t); }
  }

  // ---- だれか（work-requests の whoami）
  async function actorOf(body) {
    const tok = body.pin_session;
    if (typeof tok !== 'string' || !tok || tok.length > 4000) return { deny: 'none' };
    const h = await sha256Text(tok);
    const c = cache.get(h);
    if (c && c.exp > now()) return c.a;
    let a;
    if (typeof deps.whoami === 'function') {
      try { a = await deps.whoami(tok); } catch { return { err: 'auth_unavailable' }; }
      a = a ? { emp: a.emp, role: a.role, name: a.name || '', grade: GRADE(a.grade), stores: ids(a.stores), am_stores: ids(a.am_stores) } : { deny: 'pin' };
    } else {
      const r = await timed(wrUrl, { method: 'POST', headers: { apikey: anon, authorization: 'Bearer ' + anon, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'whoami', pin_session: tok }) }, 8000);
      if (r.status === 401 || r.status === 403) a = { deny: 'pin' };
      else if (!r.ok) return { err: 'auth_unavailable' };   // work-requests が無い・PIN を確かめられない（503）・通信の失敗
      else {
        const me = obj(r.j && r.j.me);
        a = me && typeof me.emp === 'string' && me.emp && me.emp.length <= 64
          ? { emp: me.emp, role: typeof me.role === 'string' ? me.role : '', name: typeof me.name === 'string' ? me.name.slice(0, 120) : '',
              grade: GRADE(me.grade), stores: ids(me.stores), am_stores: ids(me.am_stores) }
          : { deny: 'pin' };
      }
    }
    if (a && !a.deny && (typeof a.emp !== 'string' || !a.emp)) a = { deny: 'pin' };
    if (cache.size > 300) cache.clear();
    cache.set(h, { a, exp: now() + (a.deny ? 30000 : 60000) });
    return a;
  }
  const who = a => ({ emp: a.emp, name: a.name || '' });
  const mgrOnly = a => { if (!MGR.includes(a.role)) throw E('forbidden', 403); };
  // v1209：見られる店（null＝全店）。60 秒（だれかの覚えと同じ間）覚える
  //   CEO・GM・経理・事務Crew＝全店／AM＝担当（管轄）の店だけ／G4 以下＝配属の店だけ／G5 以上（AM 以外）＝確かめた Corporate Chef は全店・ほかは whoami の店
  async function scopeOf(a) {
    if (ALL_STORES.includes(a.role)) return null;
    if (a.role === 'am') return new Set(a.am_stores || []);
    if (a.grade >= 5) {
      if (a.chef === undefined) {
        try { a.chef = (await db.rpc('gr_is_chef', { emp: a.emp })) === true; } catch { return new Set([...(a.stores || []), ...(a.am_stores || [])]); }
      }
      if (a.chef) return null;
      return new Set([...(a.stores || []), ...(a.am_stores || [])]);
    }
    if (a.home === undefined) {
      let h;
      try { h = await db.rpc('gr_home_store', { emp: a.emp }); } catch { return new Set(); }   // 分からなければ見せない（覚えない）
      a.home = typeof h === 'string' && /^[A-Za-z0-9_-]{1,30}$/.test(h) ? h : null;
    }
    return new Set(a.home && (a.stores || []).includes(a.home) ? [a.home] : []);
  }
  async function mustSee(a, store) { const s = await scopeOf(a); if (s && !s.has(store)) throw E('forbidden_store', 403); }
  // v1209：Google を呼ぶ前に 1 回分を取る（上限なら呼ばない）。SQL が v1157 のままなら gr_old
  // #216 の Codex（7134070355）の P2：SQL が数えた太平洋時間の日（pday）を上限の答えと「数えた失敗」の答えに入れる
  // （画面は答えが届いた時刻ではなくこの日で上限の失敗を消す）。2b が前の版で pday が無ければ入れない（画面は頼んだ時刻の日を使う）
  const PDAY = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? { pday: v } : {});
  async function take(a, kind, store) {
    let t;
    try { t = await db.rpc('gr_places_take', { kind, emp: a.emp, ...(store ? { store } : {}) }); }
    catch (e) {
      const m = String((e && e.message) || '');
      if ((e && e.status === 404) || /gr_places_take|gr_store_known|gr_places_use|places_day_max|search_day_max/.test(m)) throw E('gr_old', 503);
      throw e;
    }
    if (obj(t) && t.ok === true) return t;
    const cap = obj(t) && typeof t.cap === 'string' && /^[a-z_]{1,20}$/.test(t.cap) ? t.cap : 'unknown';
    if (cap === 'not_linked' || cap === 'not_confirmed') return { skip: cap };
    if (cap === 'unknown_store') throw E('unknown_store', 400);
    const max = obj(t) && Number.isInteger(t.max) ? t.max : null;
    throw E('places_cap', 429, { cap, ...(max != null ? { max } : {}), ...PDAY(obj(t) ? t.pday : null) });
  }

  // ---- Places API（新）：見るときに取る（残さない）
  function placesErr(status) {
    if (status === 400) return 'places_bad';
    if (status === 403 || status === 401) return 'places_denied';   // 鍵の制限・API が有効でない
    if (status === 404) return 'place_not_found';
    if (status === 429) return 'places_busy';
    return 'places_failed';
  }
  function rate(a) {
    const t = now(), xs = (hits.get(a.emp) || []).filter(x => t - x < 60000);
    if (xs.length >= 30) throw E('too_many', 429);
    xs.push(t); hits.set(a.emp, xs);
    if (hits.size > 500) hits.clear();
  }
  async function placesNow(a, b) {
    const store = STORE(b.store);
    const st = await placeState(store);   // SQL が前の版なら、だれにでも gr_old（店の中身は返さない）
    await mustSee(a, store);
    const key = placesKey();
    if (!key) throw E('places_not_configured', 503);
    if (!st.linked) return { store, linked: false };
    if (!st.confirmed) return { store, linked: false, unconfirmed: true };
    const pid = await db.rpc('gr_place_of', { store });
    if (!pid) return { store, linked: false };
    rate(a);
    const t = await take(a, 'now', store);
    if (t.skip) return { store, linked: false, ...(t.skip === 'not_confirmed' ? { unconfirmed: true } : {}) };
    const lang = b.lang === 'en' ? 'en' : 'ja';
    const r = await timed(PLACES + '/places/' + encodeURIComponent(pid) + '?' + new URLSearchParams({ languageCode: lang, regionCode: 'us' }).toString(),
      { headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': NOW_MASK } }, 15000);
    // 1 回分はもう数えた（Google の料金は呼んだ回数）。画面は「今日の分は使った」と出し、上限の中なら押し直せる
    if (!r.ok || !obj(r.j)) throw E(placesErr(r.status), 502, { counted: true, ...(Number.isInteger(t.store_left) ? { store_left: t.store_left } : {}), ...PDAY(t.pday) });
    const p = r.j;
    // 口コミ：Google が関連性の順で返すもの（最大 5 件・新しい順ではない）。原文を先に（無ければ Google の訳）
    const reviews = (Array.isArray(p.reviews) ? p.reviews : []).slice(0, 5).map(x => {
      if (!obj(x)) return null;
      const ot = obj(x.originalText), tt = obj(x.text), t = (ot && typeof ot.text === 'string' && ot.text) ? ot : (tt || {});
      const au = obj(x.authorAttribution) || {}, rt = Number(x.rating);
      return { rating: Number.isFinite(rt) ? Math.max(1, Math.min(5, Math.round(rt))) : null, text: txt(t.text, 2000),
        lang: typeof t.languageCode === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(t.languageCode) ? t.languageCode : '',
        relative: txt(x.relativePublishTimeDescription, 60),
        time: typeof x.publishTime === 'string' && Number.isFinite(Date.parse(x.publishTime)) ? x.publishTime : null,
        author: txt(au.displayName, 120), author_uri: gurl(au.uri), author_photo: gurl(au.photoUri),
        uri: gurl(x.googleMapsUri), flag: gurl(x.flagContentUri) };
    }).filter(x => x && x.rating);
    const attributions = (Array.isArray(p.attributions) ? p.attributions : []).slice(0, 5)
      .map(x => (obj(x) ? { provider: txt(x.provider, 120), uri: hurl(x.providerUri) } : null)).filter(x => x && x.provider);
    const rating = Number(p.rating), count = Number(p.userRatingCount);
    return { store, linked: true, name: txt(obj(p.displayName) ? p.displayName.text : '', 200), address: txt(p.formattedAddress, 300),
      rating: Number.isFinite(rating) ? Math.round(rating * 10) / 10 : null, count: Number.isInteger(count) && count >= 0 ? count : null,
      uri: gurl(p.googleMapsUri), attributions, order: 'relevance', lang, reviews, at: new Date(now()).toISOString(),
      ...(Number.isInteger(t.store_left) ? { store_left: t.store_left } : {}) };
  }
  // 結んだか・確かめたか（11/23 14:36 の SQL＝2b が無ければ gr_old：確かめていない店を Google に聞かない）
  async function placeState(store) {
    let st;
    try { st = await db.rpc('gr_place_state', { store }); } catch (e) { if (missing(e, /gr_place_state|confirm_how|gr_place_ok/)) throw E('gr_old', 503); throw e; }
    return { linked: !!(obj(st) && st.linked === true), confirmed: !!(obj(st) && st.confirmed === true),
      hint: !!(obj(st) && st.hint === true), known: !(obj(st) && st.known === false) };
  }
  async function placesSearch(a, b) {
    mgrOnly(a);
    const key = placesKey();
    if (!key) throw E('places_not_configured', 503);
    const q = txt(b.q, 120).trim();
    if (q.length < 2) throw bad();
    rate(a);
    await take(a, 'search');
    const lang = b.lang === 'en' ? 'en' : 'ja';
    // オアフ島の近くを先に（ほかの州の同じ名前の店を出しにくくする）
    const r = await timed(PLACES + '/places:searchText', { method: 'POST', headers: { 'X-Goog-Api-Key': key, 'content-type': 'application/json', 'X-Goog-FieldMask': SEARCH_MASK },
      body: JSON.stringify({ textQuery: q, maxResultCount: 5, languageCode: lang, regionCode: 'us',
        locationBias: { circle: { center: { latitude: 21.40, longitude: -157.97 }, radius: 45000 } } }) }, 15000);
    if (!r.ok || !obj(r.j)) throw E(placesErr(r.status), 502);
    const items = (Array.isArray(r.j.places) ? r.j.places : []).filter(x => obj(x) && typeof x.id === 'string' && /^[A-Za-z0-9_-]{10,300}$/.test(x.id)).slice(0, 5)
      .map(x => ({ place_id: x.id, name: txt(obj(x.displayName) ? x.displayName.text : '', 200), address: txt(x.formattedAddress, 300), uri: gurl(x.googleMapsUri),
        status: ['OPERATIONAL', 'CLOSED_TEMPORARILY', 'CLOSED_PERMANENTLY'].includes(x.businessStatus) ? x.businessStatus : '' }));
    return { items };
  }
  // 結ぶ：Google から名前と住所を取り（Place Details・Pro）、SQL で店の住所の目安と比べてから（住所で確かめた／手で確かめた）。外すのはいつでも
  async function placeSet(a, b) {
    mgrOnly(a);
    const store = STORE(b.store);
    if (b.place_id === null) return db.rpc('gr_place_set', { ...who(a), store, place_id: null });
    const pid = PLACE(b.place_id);
    const st = await placeState(store);   // 2b の SQL が無ければ Google を呼ばない
    if (!st.known) throw E('unknown_store', 400);
    if (!st.hint) throw E('no_hint', 409);   // 住所の目安の無い店は Google を呼ばずに止める（SQL で目安を足してから）
    const key = placesKey();
    if (!key) throw E('places_not_configured', 503);
    rate(a);
    await take(a, 'search');
    const r = await timed(PLACES + '/places/' + encodeURIComponent(pid) + '?' + new URLSearchParams({ languageCode: 'en', regionCode: 'us' }).toString(),
      { headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': CHECK_MASK } }, 15000);
    if (!r.ok || !obj(r.j)) throw E(placesErr(r.status), 502);
    const gid = typeof r.j.id === 'string' && /^[A-Za-z0-9_-]{10,300}$/.test(r.j.id) ? r.j.id : pid;
    const name = txt(obj(r.j.displayName) ? r.j.displayName.text : '', 200), address = txt(r.j.formattedAddress, 300);
    const seen = { name, address };   // 画面に見せるだけ（残さない）
    if (!address) throw E('address_mismatch', 409, seen);
    let c;
    try { c = await db.rpc('gr_place_confirm', { ...who(a), store, place_id: gid, g_name: name, g_addr: address, manual: b.confirm === true }); }
    catch (e) {
      const code = String((e && e.message) || '').split(/[\s:]/)[0];
      if (['address_mismatch', 'no_hint', 'place_taken', 'unknown_store'].includes(code)) throw E(code, code === 'unknown_store' ? 400 : 409, seen);
      if (missing(e, /gr_place_confirm/)) throw E('gr_old', 503);
      throw e;
    }
    if (obj(c) && c.ok === false && c.need === 'manual') throw E('need_confirm', 409, { reason: ['unsure', 'shared'].includes(c.reason) ? c.reason : 'name', ...seen });
    return { store, place: true, confirmed: true, how: obj(c) && c.how === 'manual' ? 'manual' : 'address', ...seen };
  }

  // ---- Business Profile：つなぐ
  async function exchange(code, verifier) {
    const c = client();
    const r = await timed(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, code, code_verifier: verifier, redirect_uri: redirectUri(), grant_type: 'authorization_code' }).toString() }, 20000);
    if (!r.ok || !r.j) return { ok: false, error: 'exchange_failed' };
    if (!r.j.refresh_token) return { ok: false, error: 'no_refresh_token' };
    return { ok: true, refresh: r.j.refresh_token, access: r.j.access_token, scopes: String(r.j.scope || '').split(/\s+/).filter(Boolean) };
  }
  async function access() {
    const cr = await db.rpc('gr_bp_creds', {});
    if (!cr || !cr.refresh_token) return { ok: false, error: 'bp_not_connected' };
    const c = client();
    if (!c.id || !c.secret) return { ok: false, error: 'not_configured' };
    const r = await timed(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, refresh_token: cr.refresh_token, grant_type: 'refresh_token' }).toString() }, 20000);
    if (r.ok && r.j && r.j.access_token) return { ok: true, token: r.j.access_token };
    if (r.status === 400 && r.j && /invalid_grant|unauthorized_client/.test(String(r.j.error))) return { ok: false, expired: true, error: 'bp_auth_revoked' };
    return { ok: false, error: 'bp_token_' + r.status };
  }
  async function emailOf(token) {
    const r = await timed('https://oauth2.googleapis.com/tokeninfo', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ access_token: token }).toString() }, 15000);
    return r.ok && r.j && typeof r.j.email === 'string' ? r.j.email.slice(0, 200) : '';
  }
  // v1230: Google error messages/metadata may contain account or project information.
  // Log only fixed stages, HTTP status and known reason enums for the failed BP request.
  // v1256: also returns the reason enum so the daily run log (gr_runs) can say why the reviews request failed
  // (only the fixed enum below or UNCLASSIFIED; never Google's message).
  function logBpFailure(stage, r) {
    const reasons = ['SERVICE_DISABLED', 'BILLING_DISABLED', 'RATE_LIMIT_EXCEEDED', 'QUOTA_EXCEEDED',
      'ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'IAM_PERMISSION_DENIED', 'API_KEY_SERVICE_BLOCKED'];
    const details = obj(r.j && r.j.error) && Array.isArray(r.j.error.details) ? r.j.error.details : [];
    const reason = details.map(x => obj(x) && x.reason).find(x => reasons.includes(x)) || 'UNCLASSIFIED';
    console.warn('google-reviews-bp', stage, Number.isInteger(r.status) ? r.status : 0, reason);
    return reason;
  }
  // Google の審査が通っていないと、Business Profile の API は 403（使えない）か 429（割り当て 0）を返す
  const pendingStatus = s => s === 403 || s === 429;
  async function accounts(token) {
    const r = await timed(BP_ACCT + '?pageSize=20', { headers: { authorization: 'Bearer ' + token } }, 20000);
    if (!r.ok) { logBpFailure('accounts', r); return { ok: false, status: r.status }; }
    return { ok: true, items: (Array.isArray(r.j && r.j.accounts) ? r.j.accounts : []).map(x => x && x.name).filter(n => typeof n === 'string' && /^accounts\/[0-9]{1,30}$/.test(n)).slice(0, 20) };
  }
  async function bpConnect(a) {
    mgrOnly(a);
    const c = client();
    if (!c.id || !c.secret) throw E('not_configured', 503);
    const state = randomState(), pk = await pkcePair();
    await db.rpc('gr_oauth_start', { ...who(a), state_hash: await sha256Text(state), verifier: pk.verifier });
    const p = new URLSearchParams({ client_id: c.id, redirect_uri: redirectUri(), response_type: 'code', scope: SCOPES.join(' '),
      access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false', state, code_challenge: pk.challenge, code_challenge_method: 'S256' });
    return { url: 'https://accounts.google.com/o/oauth2/v2/auth?' + p.toString(), redirect_uri: redirectUri() };
  }
  // Google から戻ってきたとき（GET）。鍵は画面に返さず、短い結果だけを付けてアプリへ戻す
  async function bpCallback(u) {
    const back = code => new Response(null, { status: 302, headers: { location: appUrl() + (appUrl().includes('?') ? '&' : '?') + 'google_bp=' + encodeURIComponent(code), 'cache-control': 'no-store' } });
    let taken;
    try { taken = await db.rpc('gr_oauth_take', { state_hash: await sha256Text(u.searchParams.get('state') || '') }); } catch { return back('bad_state'); }
    const code = u.searchParams.get('code');
    if (u.searchParams.get('error') || !code) return back('denied');
    const c = client();
    if (!c.id || !c.secret) return back('not_configured');
    const ex = await exchange(code, taken.verifier);
    if (!ex.ok) return back(ex.error);
    if (!ex.scopes.includes(SCOPES[0])) return back('scope_missing');
    const account = await emailOf(ex.access);
    const ac = await accounts(ex.access);
    const status = ac.ok ? 'ok' : (pendingStatus(ac.status) ? 'pending' : 'error');
    try {
      await db.rpc('gr_bp_save', { refresh_token: ex.refresh, scopes: ex.scopes, account, status, error: ac.ok ? null : 'accounts_' + ac.status,
        emp: taken.emp, name: taken.name });
    } catch { return back('save_failed'); }
    return back(status);
  }
  async function bpLocations(a) {
    mgrOnly(a);
    const t = await access();
    if (!t.ok) { if (t.expired) await db.rpc('gr_bp_mark', { status: 'expired', error: t.error }); throw E(t.error, t.error === 'bp_not_connected' ? 409 : 502); }
    const ac = await accounts(t.token);
    if (!ac.ok) {
      await db.rpc('gr_bp_mark', { status: pendingStatus(ac.status) ? 'pending' : 'error', error: 'accounts_' + ac.status });
      throw E(pendingStatus(ac.status) ? 'bp_pending' : 'bp_failed', 502);
    }
    const items = [];
    for (const acct of ac.items) {
      let token = '';
      for (let i = 0; i < 10; i++) {
        const r = await timed(BP_INFO + acct + '/locations?' + new URLSearchParams({ readMask: 'name,title,storefrontAddress', pageSize: '100', ...(token ? { pageToken: token } : {}) }).toString(),
          { headers: { authorization: 'Bearer ' + t.token } }, 20000);
        if (!r.ok) {
          logBpFailure('locations', r);
          await db.rpc('gr_bp_mark', { status: pendingStatus(r.status) ? 'pending' : 'error', error: 'locations_' + r.status });
          throw E(pendingStatus(r.status) ? 'bp_pending' : 'bp_failed', 502);
        }
        for (const l of (Array.isArray(r.j && r.j.locations) ? r.j.locations : [])) {
          if (!l || typeof l.name !== 'string' || !/^locations\/[0-9]{1,30}$/.test(l.name)) continue;
          const ad = obj(l.storefrontAddress) || {};
          items.push({ account: acct, location: l.name, title: txt(l.title, 200),
            address: [...(Array.isArray(ad.addressLines) ? ad.addressLines : []), ad.locality].filter(s => typeof s === 'string' && s).join(', ').slice(0, 300) });
        }
        token = r.j && typeof r.j.nextPageToken === 'string' ? r.j.nextPageToken : '';
        if (!token) break;
      }
    }
    await db.rpc('gr_bp_mark', { status: 'ok', error: null });
    return { items: items.slice(0, 200) };
  }
  async function bpLink(a, b) {
    mgrOnly(a);
    const store = STORE(b.store);
    if (b.location === null) return db.rpc('gr_loc_set', { ...who(a), store, location: null });
    return db.rpc('gr_loc_set', { ...who(a), store, location: LOC(b.location), account: ACCT(b.account), title: txt(b.title, 200) });
  }
  async function bpDisconnect(a) { mgrOnly(a); return db.rpc('gr_bp_disconnect', who(a)); }

  // ---- Business Profile：口コミを取る（毎日・GM・CEO の「今すぐ取る」）
  //   新しく直された順に読む。取り終えたとみなす所（since）：初めての店は前の月の初め（ハワイ）、そのあとは最後に取れた時刻の 3 日前。
  //   #151 のレビュー：いつも前の月の初め（ハワイ）までは読む（rec）。そこまで最後まで読めたら、その間に直された・投稿された口コミで
  //   いま Google に無いもの（消されたもの）を消す（gr_reviews_prune）。途中で失敗・ページの上限で止まったときは消さない。
  //   1 回に 1 店 20 ページ＝1,000 件まで。since まで読めなければ synced_at を進めず、次の回に同じところから。
  //   #151 の再レビュー（Codex 6875770314）：消すときは、この取り込みを始めた時刻（gr_locs の now＝データベースの時計）を渡す。
  //   それより後に入った・確かめた口コミ（重なったほかの取り込みが入れたもの）は消さない。1 回目は印だけ、次の回にも無ければ消す。
  //   消すときの since は 99 日より前にしない（長くつながっていなかったあとでも prune_bad_value にしない・Claude の P3）。
  async function syncAll(kind) {
    // v1230: an empty setup is not a successful read. Keep any Google error/pending state
    // intact and do not refresh a token or contact Google until a store has been linked.
    const locs = await db.rpc('gr_locs', {});
    if (!Array.isArray(locs) || locs.length === 0) {
      const r = { ok: false, error: 'bp_no_locations', stores: [] };
      await db.rpc('gr_run_log', { kind, ok: false, info: { error: r.error } });
      return r;
    }
    const t = await access();
    if (!t.ok) {
      if (t.expired) await db.rpc('gr_bp_mark', { status: 'expired', error: t.error });
      const r = { ok: false, error: t.error, stores: [] };
      if (t.error !== 'bp_not_connected') await db.rpc('gr_run_log', { kind, ok: false, info: { error: t.error } });
      return r;
    }
    const out = [];
    let pending = false;
    for (const l of (Array.isArray(locs) ? locs : [])) {
      const prevStart = hstPrevMonthStart(now());
      const since = l.synced_at ? Date.parse(l.synced_at) - 3 * 86400000 : prevStart;
      const rec = Math.min(since, prevStart);
      let token = '', put = 0, done = false, recDone = false, rating = null, total = null, err = '', pruned = null, reason = '';
      // #155 の Codex（6876878458）の 3：この取り込みを始めた時刻（データベースの時計）。古い取り込みがあとから入れても新しい値を戻さない（gr_reviews_put）
      const started = typeof l.now === 'string' ? { started: l.now } : {};
      const names = [];
      for (let i = 0; i < 20; i++) {
        const r = await timed(BP_REV + l.account + '/' + l.location + '/reviews?' + new URLSearchParams({ pageSize: '50', orderBy: 'updateTime desc', ...(token ? { pageToken: token } : {}) }).toString(),
          { headers: { authorization: 'Bearer ' + t.token } }, 20000);
        // v1256（12/5）：口コミの取り込みは 11/30 から毎日 403。理由が残っていなかったので、決まった印（SERVICE_DISABLED など）だけ残す
        if (!r.ok) { err = 'reviews_' + r.status; reason = logBpFailure('reviews', r); if (pendingStatus(r.status)) pending = true; break; }
        const j = r.j || {};
        if (i === 0) { const ar = Number(j.averageRating), tc = Number(j.totalReviewCount); rating = Number.isFinite(ar) ? ar : null; total = Number.isInteger(tc) ? tc : null; }
        const items = [];
        let older = false, olderRec = false;
        for (const x of (Array.isArray(j.reviews) ? j.reviews : [])) {
          const st = STARS[x && x.starRating];
          const ct = x && Date.parse(x.createTime), ut1 = x && Date.parse(x.updateTime || x.createTime);
          if (!st || !Number.isFinite(ct) || typeof x.name !== 'string') continue;
          const ut = Number.isFinite(ut1) ? ut1 : ct;
          if (ut < since) older = true;
          if (ut < rec) { olderRec = true; if (ct < rec) continue; }
          names.push(x.name);
          const rv = obj(x.reviewer) || {};
          items.push({ name: x.name, rating: st, comment: txt(x.comment, 6000), reviewer: rv.isAnonymous ? '' : txt(rv.displayName, 200),
            created: new Date(ct).toISOString(), updated: new Date(ut).toISOString(), replied: !!obj(x.reviewReply) });
        }
        token = typeof j.nextPageToken === 'string' ? j.nextPageToken : '';
        const end = !token;
        if (older || end) done = true;
        if (olderRec || end) recDone = true;
        try {
          const res = await db.rpc('gr_reviews_put', { store: l.store, location: l.location, items, done: done && recDone, ...(i === 0 ? { rating, total } : {}), ...started,
            ...(l.synced_at ? {} : { from_ym: hstYm(since) }) });
          put += (res && res.put) || 0;
        } catch (e) { err = String(e.message || 'put_failed').split(/[\s:]/)[0].slice(0, 40); break; }
        if (recDone) break;
      }
      if (!err && done && !recDone) {
        // since までは読めた（ページの上限で前の月の初めまでは届かなかった）：取り終えたことにする。消された口コミは今回は見ない
        try { await db.rpc('gr_reviews_put', { store: l.store, location: l.location, items: [], done: true, ...started, ...(l.synced_at ? {} : { from_ym: hstYm(since) }) }); }
        catch (e) { err = String(e.message || 'put_failed').split(/[\s:]/)[0].slice(0, 40); }
      }
      let marked = null;
      if (!err && recDone && typeof l.now === 'string') {
        try { const pr = await db.rpc('gr_reviews_prune', { store: l.store, location: l.location, since: new Date(Math.max(rec, now() - 99 * 86400000)).toISOString(), started: l.now, names }); pruned = (pr && pr.pruned) || 0; marked = (pr && pr.marked) || 0; }
        catch (e) { err = 'prune_' + String(e.message || 'failed').split(/[\s:]/)[0].slice(0, 30); }
      }
      if (!done && !err) err = 'too_many_pages';
      out.push({ store: l.store, ok: done && !err, put, ...(pruned != null ? { pruned, marked } : {}), ...(!err && done && (!recDone || typeof l.now !== 'string') ? { note: 'prune_skipped' } : {}), error: err || undefined, ...(reason ? { reason } : {}) });
    }
    const allOk = out.every(x => x.ok);
    await db.rpc('gr_bp_mark', { status: pending ? 'pending' : (allOk ? 'ok' : 'error'), error: allOk ? null : (out.find(x => !x.ok) || {}).error || null, synced: allOk && out.length > 0 });
    await db.rpc('gr_run_log', { kind, ok: allOk, info: { stores: out.map(x => ({ store: x.store, ok: x.ok, put: x.put, pruned: x.pruned, marked: x.marked, note: x.note, error: x.error, reason: x.reason })) } });
    return { ok: allOk, stores: out };
  }

  // ---- 読む
  // v1209：GM・CEO には Places の回数（今日・今月）も。SQL が v1157 のままなら出さない
  // v1209 の更新：GM・CEO には店ごとの確かめの一覧（未設定・確かめ待ち・確かめた・目安なし）も。ほかの人は見られる店の分だけ
  async function status(a) {
    const mgr = MGR.includes(a.role);
    const st = await db.rpc('gr_status', { mgr });
    if (mgr && obj(st)) {
      try { const u = await db.rpc('gr_places_usage', {}); if (obj(u)) st.usage = u; } catch { /* v1157 の SQL のまま */ }
      try { const l = await db.rpc('gr_places_admin', {}); if (Array.isArray(l)) st.places_admin = l; } catch { /* 2b の SQL がまだ */ }
    }
    if (!mgr && obj(st) && obj(st.stores)) {
      const s = await scopeOf(a);
      if (s) { const r = {}; for (const id of Object.keys(st.stores)) if (s.has(id)) r[id] = st.stores[id]; st.stores = r; }
    }
    // 最後の取り込みの店ごとの結果は GM・CEO だけ。ほかの人には時刻と、見られる店がどれも取れたかだけ
    if (!mgr && obj(st) && obj(st.run)) {
      // 取り込み全体が失敗した記録（店ごとの結果が無い）は、その記録の ok のまま（店が無いのに「取れました」と出さない・PR #216 の P3）
      const s = await scopeOf(a), has = obj(st.run.info) && Array.isArray(st.run.info.stores), xs = has ? st.run.info.stores : [];
      const mine = xs.filter(x => obj(x) && typeof x.store === 'string' && (!s || s.has(x.store)));
      st.run = { at: st.run.at, kind: st.run.kind, ok: has ? mine.every(x => x.ok === true) : st.run.ok === true };
    }
    return st;
  }
  // v1209：Google の店を結んだ店（会議のカードで「見る」を出すため・place ID は出さない）。SQL が v1157 のままなら出さない
  // v1209：見られる店の分だけ返す（ほかの店の月の平均・総合評価・結んだかは出さない）
  async function kpi(a) {
    const k = await db.rpc('gr_kpi', {});
    if (obj(k)) { try { const l = await db.rpc('gr_places_linked', {}); if (Array.isArray(l)) k.places = ids(l); } catch { /* v1157 の SQL のまま */ } }
    const s = obj(k) ? await scopeOf(a) : null;
    if (s) {
      const pick = o => { const r = {}; if (obj(o)) for (const id of Object.keys(o)) if (s.has(id)) r[id] = o[id]; return r; };
      if (Array.isArray(k.auto)) k.auto = k.auto.filter(id => s.has(id));
      if (Array.isArray(k.places)) k.places = k.places.filter(id => s.has(id));
      if (obj(k.from)) k.from = pick(k.from);
      if (obj(k.overall)) k.overall = pick(k.overall);
      if (obj(k.months)) { const m = {}; for (const ym of Object.keys(k.months)) { const v = pick(k.months[ym]); if (Object.keys(v).length) m[ym] = v; } k.months = m; }
    }
    return k;
  }
  // #151 のレビュー：200 件ずつ。続きは before（gr_month が返した next）
  const BEFORE = v => { if (v == null) return null; if (!obj(v) || typeof v.c !== 'string' || !Number.isFinite(Date.parse(v.c)) || typeof v.h !== 'string' || !/^[0-9a-f]{32}$/.test(v.h)) throw bad(); return { c: v.c, h: v.h }; };
  async function month(a, b) { const store = STORE(b.store); await mustSee(a, store); const before = BEFORE(b.before); return db.rpc('gr_month', { store, ym: YM(b.ym), ...(before ? { before } : {}) }); }

  const ACTIONS = {
    // fn 2（v1209）：見られる店だけ・回数の上限・帰属表示の項目／fn 3（v1209 の更新）：住所で確かめた店だけ・AM は担当の店・G4 以下は配属の店・上限は店の数から
    whoami: async a => ({ me: { emp: a.emp, role: a.role, name: a.name }, fn: 3, places: !!placesKey(), oauth: !!(client().id && client().secret) }),
    status: a => status(a), kpi: a => kpi(a), month: (a, b) => month(a, b),
    places_now: (a, b) => placesNow(a, b), places_search: (a, b) => placesSearch(a, b), places_set: (a, b) => placeSet(a, b),
    bp_connect: a => bpConnect(a), bp_locations: a => bpLocations(a), bp_link: (a, b) => bpLink(a, b), bp_disconnect: a => bpDisconnect(a),
    sync_now: async a => { mgrOnly(a); return syncAll('manual'); },
  };
  const ERR = { bad_value: 400, forbidden: 403, not_found: 404, conflict: 409, bad_state: 400, too_many: 429, bp_not_connected: 409, unknown_store: 400,
    need_confirm: 409, address_mismatch: 409, no_hint: 409, place_taken: 409 };

  return async function handler(req) {
    const origin = req.headers.get('origin');
    const okOrigin = origin && origins.includes(origin) ? origin : null;
    const cors = okOrigin ? { 'access-control-allow-origin': okOrigin, 'access-control-allow-headers': 'authorization, apikey, content-type', 'access-control-allow-methods': 'POST, OPTIONS', vary: 'origin' } : {};
    const json = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors } });
    try {
      if (req.method === 'OPTIONS') return new Response(null, { status: okOrigin ? 204 : 403, headers: cors });
      if (req.method === 'GET') {
        const u = new URL(req.url);
        if (u.searchParams.has('state')) return await bpCallback(u);
        return json({ error: 'method' }, 405);
      }
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      if (origin && !okOrigin) return json({ error: 'origin' }, 403);
      let body;
      try { body = await req.json(); } catch { return json({ error: 'bad_value' }, 400); }
      if (!obj(body)) return json({ error: 'bad_value' }, 400);
      // 毎日の取り込み（cron・鍵）
      if (body.action === 'worker') {
        if (!keyMatches(req.headers.get('x-gr-worker-key') || '', String(await db.rpc('gr_worker_key', {}) || ''))) return json({ error: 'unauthorized' }, 401);
        return json(await syncAll('daily'));
      }
      const fn = ACTIONS[body.action];
      if (!fn) return json({ error: 'unknown_action' }, 400);
      const a = await actorOf(body);
      if (a.err) return json({ error: a.err }, 503);
      if (a.deny) return json({ error: 'unauthorized' }, 401);
      return json(await fn(a, body));
    } catch (e) {
      if (e && e.gr) return json({ error: e.code, ...(e.extra || {}) }, e.status);
      const code0 = String((e && e.message) || 'error').split(/[\s:]/)[0];
      if (ERR[code0]) return json({ error: code0 }, ERR[code0]);
      // SQL がまだ・前の版のとき（関数・表が無い）だけ。ほかのエラーは server_error（中身はログにも出さない）
      if ((e && e.status === 404) || /(function|relation) \S*gr_[a-z_]+(\([^)]*\))?"? does not exist|Could not find the function public\.gr_/.test(String(e && e.message || ''))) return json({ error: 'gr_missing' }, 503);
      console.error('google-reviews', code0.slice(0, 80));
      return json({ error: 'server_error' }, 500);
    }
  };
}

Deno.serve(createHandler({ env: (key) => Deno.env.get(key) }));
