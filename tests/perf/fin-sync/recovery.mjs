// Disconnects, timeouts and resends during a financial save (synthetic data). Checks after every step:
//   no partial save (both rows are all-before or all-after), the ledger has the request once at most, no leftover permits/operations,
//   receipt agrees with the rows, a resend with the same request id never writes twice, a stale base never overwrites, the digest matches.
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { seedLab } from './gen-data.mjs';
import { same } from './bench.mjs';
const CONN = { host: '127.0.0.1', port: 55432, user: 'postgres', database: process.env.DB || 'lab' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const admin = new pg.Client(CONN); await admin.connect();
await seedLab(admin);
const digestOn = (await admin.query("select to_regclass('app_state_private.digest') is not null as on")).rows[0].on;
const conn = async () => { const c = new pg.Client(CONN); await c.connect(); c.on('error', () => {}); return c; };
async function asAnon(c, timeout, sql, args) {
  await c.query('begin');
  try { await c.query('set local role anon'); await c.query(`set local statement_timeout = '${timeout}'`); const r = await c.query(sql, args); await c.query('commit'); return r; }
  catch (e) { try { await c.query('rollback'); } catch {} throw e; }
}
async function read(keys) {
  const r = await admin.query("select key, value::text as v, to_json(updated_at)#>>'{}' as at from public.app_state where key = any($1)", [keys]);
  return Object.fromEntries(r.rows.map(x => [x.key, { value: JSON.parse(x.v), updated_at: x.at }]));
}
function makeRequest(store, base, tag) {
  const keys = ['daily_actuals_' + store, 'spl_budgets_v2_' + store];
  const expected = {}, writes = {};
  for (const k of keys) {
    expected[k] = { value: base[k].value, updated_at: base[k].updated_at };
    const v = structuredClone(base[k].value);
    if (k.startsWith('daily_actuals_')) { const d = Object.keys(v).sort().pop(); v[d] = { ...v[d], memo: 'recovery ' + tag }; } else v[0] = { ...v[0], note: 'recovery ' + tag };
    writes[k] = v;
  }
  return { id: randomUUID(), store, keys, expected, writes };
}
const SQL = "select public.financial_web_commit(b.p_request_id, b.p_action, b.p_store, b.p_expected, b.p_writes) as ack from json_to_record($1::json) as b(p_request_id uuid, p_action text, p_store text, p_expected jsonb, p_writes jsonb)";
const body = q => JSON.stringify({ p_request_id: q.id, p_action: 'daily-actual.save', p_store: q.store, p_expected: q.expected, p_writes: q.writes });
async function send(c, q, timeout = '3s') { try { const r = await asAnon(c, timeout, SQL, [body(q)]); return { ok: true, ack: r.rows[0].ack }; } catch (e) { return { ok: false, code: e.code, where: stage(e.where) }; } }
const stage = w => { const t = String(w || ''); return /digest_write/.test(t) ? 'digest' : /observe_write/.test(t) ? 'observe_write' : /fp_parts|fp_note|fp_sig/.test(t) ? 'change-log' : /enforce/.test(t) ? 'enforce' : /finish/.test(t) ? 'finish' : /prepare/.test(t) ? 'prepare' : /financial_web_commit/.test(t) ? 'commit' : t ? 'other' : 'start'; };
async function receipt(c, id) { return (await asAnon(c, '3s', 'select public.financial_web_receipt($1::uuid) as r', [id])).rows[0].r; }
async function state(q, base) {
  const now = await read(q.keys);
  const after = q.keys.every(k => same(now[k].value, q.writes[k]));
  const before = q.keys.every(k => same(now[k].value, base[k].value) && now[k].updated_at === base[k].updated_at);
  const ledger = (await admin.query('select count(*)::int n from financial_web_private.ledger where request_id = $1', [q.id])).rows[0].n;
  const left = (await admin.query('select (select count(*) from financial_web_private.permits)::int + (select count(*) from financial_web_private.operations)::int n')).rows[0].n;
  const dg = digestOn ? (await admin.query('select count(*)::int n from public.app_state s left join app_state_private.digest d on d.key = s.key where d.key is null or d.at is distinct from s.updated_at or d.h is distinct from md5(s.value::text)')).rows[0].n : 0;
  return { after, before, partial: !after && !before, ledger, left, digest_bad: dg, ats: q.keys.map(k => now[k].updated_at).join('|') };
}
const out = { digest: digestOn, cases: [] };
const bad = [];
const check = (name, cond, info) => { out.cases.push({ name, ok: !!cond, ...info }); if (!cond) bad.push(name); };
const c1 = await conn(), c2 = await conn();
// R1: the statement times out at different points, then the app resends the same request (same id, same body)
const stages = {};
for (const ms of [5, 15, 30, 45, 60, 80, 100, 130, 170, 220, 300, 400]) {
  const store = ['F01', 'F02', 'F04-A', 'F04-K', 'F04-P', 'F05'][ms % 6];
  const base = await read(['daily_actuals_' + store, 'spl_budgets_v2_' + store]);
  const q = makeRequest(store, base, 'R1-' + ms);
  const r1 = await send(c1, q, ms + 'ms');
  const s1 = await state(q, base);
  const rc1 = await receipt(c2, q.id);
  stages[ms] = r1.ok ? 'committed' : r1.code + '@' + r1.where;
  check(`R1 ${ms}ms first try`, !s1.partial && s1.left === 0 && s1.digest_bad === 0 && (r1.ok ? s1.after && s1.ledger === 1 && rc1.status === 'committed' : s1.before && s1.ledger === 0 && rc1.status === 'not-found'), { res: r1.ok ? 'ok' : r1.code, receipt: rc1.status, ...s1 });
  const r2 = await send(c1, q);                       // resend: same id, same body
  const s2 = await state(q, base);
  check(`R1 ${ms}ms resend`, r2.ok && r2.ack.status === 'committed' && s2.after && s2.ledger === 1 && s2.left === 0 && s2.digest_bad === 0, { res: r2.ok ? 'ok' : r2.code, ...s2 });
  const r3 = await send(c1, q);                       // and once more: must return the same receipt without writing again
  const s3 = await state(q, base);
  check(`R1 ${ms}ms resend again`, r3.ok && JSON.stringify(r3.ack) === JSON.stringify(r2.ack) && s3.ats === s2.ats && s3.ledger === 1, { ...s3 });
}
out.stages = stages;
// R2: committed, but the answer is lost; the app asks for the receipt, then resends anyway
{
  const base = await read(['daily_actuals_F03', 'spl_budgets_v2_F03']);
  const q = makeRequest('F03', base, 'R2');
  const r1 = await send(c1, q); const s1 = await state(q, base);
  const rc = await receipt(c2, q.id);
  const r2 = await send(c2, q); const s2 = await state(q, base);
  check('R2 lost answer → receipt → resend', r1.ok && rc.status === 'committed' && JSON.stringify(rc.versions) === JSON.stringify(r1.ack.versions) && r2.ok && JSON.stringify(r2.ack) === JSON.stringify(r1.ack) && s2.ats === s1.ats && s2.ledger === 1, { ...s2 });
}
// R3: the connection drops in the middle of the save (the server rolls the save back), then the app resends
{
  const base = await read(['daily_actuals_F03-G', 'spl_budgets_v2_F03-G']);
  const q = makeRequest('F03-G', base, 'R3');
  const c3 = await conn();
  const p = send(c3, q).catch(() => ({ ok: false, code: 'socket' }));
  await sleep(15); c3.connection.stream.destroy();
  const r1 = await p; await sleep(300);
  const s1 = await state(q, base);
  const rc = await receipt(c2, q.id);
  const r2 = await send(c1, q); const s2 = await state(q, base);
  check('R3 connection dropped mid-save → resend', !s1.partial && s1.left === 0 && (s1.before ? rc.status === 'not-found' && s1.ledger === 0 : rc.status === 'committed') && r2.ok && s2.after && s2.ledger === 1, { first: r1.ok ? 'ok' : r1.code, firstState: s1.before ? 'before' : s1.after ? 'after' : 'partial', receipt: rc.status, ...s2 });
}
// R4: the same request sent twice at once (a resend while the first is still running)
{
  const base = await read(['daily_actuals_F06', 'spl_budgets_v2_F06']);
  const q = makeRequest('F06', base, 'R4');
  const [a, b] = await Promise.all([send(c1, q), sleep(5).then(() => send(c2, q))]);
  const s = await state(q, base);
  check('R4 same request twice at once', s.after && s.ledger === 1 && s.left === 0 && [a, b].filter(x => x.ok).every(x => x.ack.status === 'committed') && [a, b].some(x => x.ok), { a: a.ok ? 'ok' : a.code, b: b.ok ? 'ok' : b.code, ...s });
}
// R5: a device saves from an old base after another device saved (lost update must be refused)
{
  const base = await read(['daily_actuals_F02', 'spl_budgets_v2_F02']);
  const qa = makeRequest('F02', base, 'R5-A'), qb = makeRequest('F02', base, 'R5-B');
  const ra = await send(c1, qa); const rb = await send(c2, qb);
  const now = await read(qa.keys);
  const lb = (await admin.query('select count(*)::int n from financial_web_private.ledger where request_id = $1', [qb.id])).rows[0].n;
  check('R5 stale base is refused', ra.ok && !rb.ok && rb.code === '40001' && qa.keys.every(k => same(now[k].value, qa.writes[k])) && lb === 0, { a: ra.ok ? 'ok' : ra.code, b: rb.ok ? 'ok' : rb.code });
}
out.failed = bad;
console.log(JSON.stringify(out, null, 1));
await c1.end(); await c2.end(); await admin.end();
process.exit(bad.length ? 1 : 0);
