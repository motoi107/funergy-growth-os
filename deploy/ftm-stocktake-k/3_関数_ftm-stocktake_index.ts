// ftm-stocktake：FTM のサーバーが、スタッフが FTM で数えた棚卸しの実在庫を Funergy＋ に送る窓口（docs/FTM_STOCKTAKE_JA.md）。
// 先行は Totoya Kaimuki（F04-K）だけ。Funergy＋ が店・月・品目・単価・確定を持ち、FTM は数を集めて送るだけ。
//  catalog   品目・紐づけ・置き場の区分・今のセッション（金額は責任者だけ）
//  match     FTM の商品と Funergy＋ の品の照らし合わせ（読むだけ・候補だけ。自動では結ばない）
//  open      その月のセッションを開く（月と基準時刻はサーバーが決める。同じ ID は同じ構成のときだけ前の答え）
//  preview   書かずに、どのセルがどうなるかを返す（dryRun の印には頼らない：書かないのはこの操作だけ）
//  apply     確かめた実在庫だけを下書きに書く（同じ eventId と同じ中身は前の答え）
//  status    今の状態（読むだけ。送った操作が受け付けられたか。結果は本人の操作で今の権限で見られるものだけ）
//  mapping   紐づけ・換算・品目ごとの区分の承認（責任者）
//  locations 店の置き場の区分（冷凍／冷蔵／外）の承認（責任者）
//  layout    開いたセッションの構成（商品 → 置き場）を変える（責任者・版つき）
//  summary   確定の前に見る金額と前の月との差（責任者・書かない）
//  finalize  今の確定と同じ計算・保存先で確定（責任者・全品・保留／競合なし・見た金額と版が同じとき）
//  close     確定する前のセッションを中止する（責任者。確定したセッションは finalize で終わり）
// 呼ぶのは FTM のサーバーだけ（Authorization: Bearer <今の FTM の連携の鍵>。Funergy＋ は照合値 SHA-256 だけを持つ＝経費と同じ・新しい鍵は作らない）。
// ブラウザからは呼べない（Origin つきは断る）。鍵を確かめる前には何も読まない。秘密や社員の名前はログに出さない。
// この関数はほかのファイルを読み込まない（Supabase の画面にこのまま貼れる）。

export const MAX_BODY_CHARS = 400000;
const OPS = new Set(['catalog', 'match', 'open', 'preview', 'apply', 'status', 'mapping', 'locations', 'layout', 'summary', 'finalize', 'close']);
// 断ったときの HTTP の番号（答えの本文の error が理由）
export const ERR = {
  bad_json: 400, bad_value: 400, bad_qty: 400, unknown_op: 400, bad_source: 400, test_origin: 400,
  unauthorized: 401,
  origin: 403, not_allowed: 403, employee_unknown: 403, employee_not_active: 403, store_not_enabled: 403,
  too_large: 413, method: 405,
  no_session: 409, session_open: 409, session_closed: 409, session_finalized: 409, finalized: 409, locked: 409, wrong_month: 409,
  stale_catalog: 409, stale_draft: 409, event_conflict: 409, version_conflict: 409, layout_changed: 409, not_ready: 409, not_all_counted: 409, bad_count: 409,
  class_unknown: 409, vendor_variants: 409, amount_changed: 409, no_price_unacknowledged: 409, finalize_off: 409, legacy_fc: 409,
  draft_wrapped: 409, draft_unreadable: 409,
  off: 503, unavailable: 503,
};
// 送り直してよい答え（同じ eventId・同じ中身で）
const RETRY = new Set(['unavailable']);

export function postgrestDb({ fetch, url, key }) {
  const h = { apikey: key, authorization: 'Bearer ' + key, 'content-type': 'application/json' };
  return {
    async rpc(name, p) {
      if (!/^ftm_stocktake_(key|rpc)$/.test(name)) throw new Error('bad_rpc');
      const r = await fetch(`${url}/rest/v1/rpc/${name}`, { method: 'POST', headers: h, body: JSON.stringify({ p: p ?? {} }) });
      const t = await r.text();
      if (!r.ok) {
        let error; try { error = JSON.parse(t); } catch { /* not JSON */ }
        const e = new Error(String(error?.message || t).slice(0, 200)); e.code = error?.code; e.status = r.status; throw e;
      }
      return t ? JSON.parse(t) : null;
    },
  };
}

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
export const sha256Hex = async bytes => hex(await crypto.subtle.digest('SHA-256', bytes));
function sameHex(a, b) {   // 64 文字を同じ時間で比べる
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== 64 || b.length !== 64) return false;
  let d = 0; for (let i = 0; i < 64; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
// ログに出すのは決まった言葉だけ（鍵・名前・数は出さない）
const safeCode = e => String((e && (e.code || e.message)) || 'error').replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 60);

export function createHandler(deps) {
  const env = deps.env;
  const fetch = deps.fetch || globalThis.fetch.bind(globalThis);
  const db = deps.db || postgrestDb({ fetch, url: env('SUPABASE_URL'), key: env('SUPABASE_SERVICE_ROLE_KEY') });
  const log = deps.log || ((...a) => console.error(...a));

  // 鍵：照合値と同じか（違えば 401）。同じでも窓口が閉じていれば 503 off（FTM の画面は「連携停止中」）。
  async function keyState(req) {
    const auth = req.headers.get('authorization') || '';
    if (!auth.startsWith('Bearer ')) return 'bad';
    const given = auth.slice(7);
    if (given.length < 32 || given.length > 512) return 'bad';
    const stored = await db.rpc('ftm_stocktake_key', {});
    if (!stored || !/^[0-9a-f]{64}$/.test(stored.sha256 || '')) return 'bad';
    if (!sameHex(await sha256Hex(new TextEncoder().encode(given)), stored.sha256)) return 'bad';
    return stored.enabled === true ? 'ok' : 'off';
  }

  return async function handle(req) {
    const json = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    if (req.headers.get('origin')) return json({ error: 'origin' }, 403);
    if (req.method !== 'POST') return json({ error: 'method' }, 405);
    const len = Number(req.headers.get('content-length') || 0);
    if (len > MAX_BODY_CHARS) return json({ error: 'too_large' }, 413);
    let k;
    try { k = await keyState(req); } catch (e) { log('ftm-stocktake key', safeCode(e)); return json({ error: 'unavailable', retry: true }, 503); }
    if (k === 'bad') return json({ error: 'unauthorized' }, 401);
    if (k === 'off') return json({ error: 'off' }, 503);
    let body;
    try { const t = await req.text(); if (t.length > MAX_BODY_CHARS) return json({ error: 'too_large' }, 413); body = JSON.parse(t || '{}'); }
    catch { return json({ error: 'bad_json' }, 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body) || !OPS.has(body.op)) return json({ error: 'unknown_op' }, 400);
    let out;
    try {
      out = await db.rpc('ftm_stocktake_rpc', body);
    } catch (e) {
      const code = String((e && e.message) || 'error').split(/[\s:]/)[0];
      // 取引がぶつかった・時間切れ・つながらない：何も書かれていない（1 つの取引）ので、同じ eventId・同じ中身で送り直す
      const transient = /^(40001|40P01|57014|08\d\d\d)$/.test(String(e && e.code || '')) || (e && e.status >= 500 && !ERR[code]);
      if (ERR[code] && !transient) return json({ error: code }, ERR[code]);
      log('ftm-stocktake', body.op, safeCode(e));
      return json({ error: 'unavailable', retry: true }, 503);
    }
    if (!out || typeof out !== 'object') { log('ftm-stocktake', body.op, 'empty'); return json({ error: 'unavailable', retry: true }, 503); }
    if (out.error) {
      const st = ERR[out.error] || 409;
      return json(RETRY.has(out.error) ? { ...out, retry: true } : out, st);
    }
    return json(out);
  };
}

Deno.serve(createHandler({ env: (key: string) => Deno.env.get(key) }));
