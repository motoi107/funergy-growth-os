// v1269（UI案117）：模擬サーバーの PL_DB=1。関数 secure-state がサーバーの鍵で呼ぶ rpc/pl_* を、本物の SQL（20270103090000_pl_vault ＋直し 20270104090000_pl_vault_fixes）を入れた PGlite で答える。
// 合成データだけ。PostgREST と同じく、名前つきの引数・22023 は 400・無い関数は 404。
import { plWorld } from '../pl-vault-world-v1269.mjs';

const TYPES = { p_year: 'integer', p_rows: 'jsonb', p_items: 'jsonb', p_data: 'jsonb', p_base: 'integer' };
const FNS = new Set(['pl_year', 'pl_put', 'pl_confirm', 'pl_plan_put', 'pl_put2', 'pl_confirm2', 'pl_plan_put2']);
export async function createPlDb() {
  const W = await plWorld();
  const stats = { calls: 0, byFn: {} };
  async function handle(pathname, body) {
    const m = pathname.match(/^\/rest\/v1\/rpc\/(pl_\w+)$/);
    const json = (status, v) => ({ status, body: JSON.stringify(v), headers: { 'content-type': 'application/json' } });
    if (!m || !FNS.has(m[1])) return json(404, { code: 'PGRST202', message: 'Could not find the function' });
    let args = {}; try { args = JSON.parse(body || '{}'); } catch (e) { return json(400, { code: 'PGRST102', message: 'bad json' }); }
    const names = Object.keys(args).filter(k => /^p_\w+$/.test(k));
    const vals = names.map(k => (TYPES[k] === 'jsonb' ? JSON.stringify(args[k]) : args[k]));
    const sql = 'select public.' + m[1] + '(' + names.map((k, i) => k + ' => $' + (i + 1) + '::' + (TYPES[k] || 'text')).join(', ') + ') as r';
    stats.calls++; stats.byFn[m[1]] = (stats.byFn[m[1]] || 0) + 1;
    try { return json(200, await W.call(sql, vals)); }
    catch (e) { return json(e.code === '22023' ? 400 : 500, { code: e.code || 'XX000', message: String(e.message || e) }); }
  }
  return { handle, stats, W };
}
