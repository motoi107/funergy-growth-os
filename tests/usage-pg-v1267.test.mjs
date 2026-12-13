// v1267（UI案116 の段階①）：使われ方の記録の SQL を本物の PostgreSQL で（2 つのつなぎ）。合成データだけ（名前は架空）。
// PGlite は 1 つのつなぎしか持てないので、同じ人の 2 つの受け取りが重なったときに 1 週 6,000 区間をこえないこと（Codex #284 の 4 回目の P2）を、
// 一時フォルダの PostgreSQL と psql の 2 つのつなぎで確かめる（sync-save-cost-pg と同じ作り）。PostgreSQL が無い環境では理由を出して飛ばす。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const rd = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const MIG = rd('supabase/migrations/20270102090000_usage_beat.sql');
const WR = rd('supabase/migrations/20261104090000_work_requests.sql');
const pick = name => { const m = WR.match(new RegExp('create or replace function public\\.' + name + '\\([\\s\\S]*?\\n\\$\\$;')); if (!m) throw new Error('no ' + name); return m[0]; };

const findBin = () => {
  const dirs = [];
  try { dirs.push(execFileSync('pg_config', ['--bindir'], { encoding: 'utf8' }).trim()); } catch { /* no pg_config */ }
  try { for (const v of fs.readdirSync('/usr/lib/postgresql').sort().reverse()) dirs.push(`/usr/lib/postgresql/${v}/bin`); } catch { /* not debian */ }
  dirs.push('/usr/local/pgsql/bin', '/opt/homebrew/bin', '/usr/bin');
  return dirs.find(d => d && ['initdb', 'postgres', 'pg_ctl', 'psql'].every(f => fs.existsSync(path.join(d, f)))) || null;
};
const findRunAs = () => {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return {};
  const passwd = fs.readFileSync('/etc/passwd', 'utf8').split('\n').map(l => l.split(':'));
  for (const name of ['postgres', 'nobody']) {
    const row = passwd.find(p => p[0] === name);
    if (row) return { uid: Number(row[2]), gid: Number(row[3]), name };
  }
  return null;
};
const BIN = findBin(), RUN_AS = BIN ? findRunAs() : null;
const SKIP = !BIN ? 'no PostgreSQL server binaries (initdb / postgres / pg_ctl / psql) on this machine'
  : !RUN_AS ? 'running as root and neither the postgres nor the nobody account exists to run the server as' : false;

const run = (file, args, opts = {}) => new Promise((resolve, reject) => {
  const p = spawn(path.join(BIN, file), args, { ...RUN_AS, env: { ...process.env, PGUSER: 'postgres', ...opts.env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err += d; });
  p.on('error', reject);
  p.on('close', code => (code === 0 || opts.allowFail ? resolve({ code, out, err }) : reject(new Error(`${file} exited ${code}\n${err}${out}`))));
});

async function cluster(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-pg-'));
  if (RUN_AS.uid != null) { fs.chownSync(dir, RUN_AS.uid, RUN_AS.gid); fs.chmodSync(dir, 0o700); }
  const data = path.join(dir, 'data'), port = String(5720 + Math.floor(Math.random() * 90));
  const conn = ['-h', dir, '-p', port, '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-A', '-t'];
  await run('initdb', ['-D', data, '-U', 'postgres', '--auth=trust', '-E', 'UTF8'], { env: { HOME: dir } });
  await run('pg_ctl', ['-D', data, '-l', path.join(dir, 'log.txt'), '-w', '-o',
    `-c listen_addresses='' -c unix_socket_directories=${dir} -p ${port}`, 'start'], { env: { HOME: dir } });
  let stopped = false;
  t.after(async () => {
    if (stopped) return; stopped = true;
    await run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop'], { allowFail: true, env: { HOME: dir } });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const one = async text => (await run('psql', [...conn, '-c', text])).out.trim();
  const file = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, body); if (RUN_AS.uid != null) fs.chownSync(f, RUN_AS.uid, RUN_AS.gid); return f; };
  const apply = async (name, body) => run('psql', [...conn, '-f', file(name, body)]);
  // 1 つのファイルを流す（終わるのを待たない：途中で待たされるのを外から見る）
  const bg = (name, body) => run('psql', [...conn, '-f', file(name, body)], { allowFail: true });
  // 開いたままのつなぎ（ロックを持ち続ける）
  const session = () => {
    const p = spawn(path.join(BIN, 'psql'), conn.map(x => (x === 'ON_ERROR_STOP=1' ? 'ON_ERROR_STOP=0' : x)), { ...RUN_AS, env: { ...process.env, PGUSER: 'postgres', HOME: dir }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '', waiter = null;
    const check = () => { if (waiter && out.includes('@@END@@')) { const w = waiter; waiter = null; const [body] = out.split('@@END@@'); out = out.slice(out.indexOf('@@END@@') + 7); w({ out: body.trim(), err }); err = ''; } };
    p.stdout.on('data', d => { out += d; check(); });
    p.stderr.on('data', d => { err += d; });
    t.after(() => p.kill('SIGKILL'));
    return { send: text => new Promise(res => { waiter = res; p.stdin.write(text.trim() + '\n\\echo @@END@@\n'); check(); }) };
  };
  return { one, apply, bg, session };
}

const waitFor = async (fn, why, ms = 15000) => {
  const until = Date.now() + ms;
  for (;;) { if (await fn()) return; if (Date.now() > until) throw new Error('timed out waiting for ' + why); await new Promise(r => setTimeout(r, 50)); }
};
const WAITING = `select count(*) from pg_stat_activity where wait_event_type = 'Lock' and pid <> pg_backend_pid()`;
const hst = s => Date.parse(s.replace(' ', 'T') + ':00-10:00');
const segs = (from, n, tag) => Array.from({ length: n }, (_, i) => ({ id: (tag + i.toString(16)).padStart(32, '0'), p: 'mypage', t: '', vs: 'S1',
  s: from + i * 2000, e: from + i * 2000 + 1000, how: 'nav', dv: 'pc', sh: 'web', nv: true, ns: false, pd: 1 }));
const beatSql = (list, atMs) => `select usage_private.beat_at('${JSON.stringify({ emp_id: 'E8', v: '1267', ct: atMs, segs: list })}'::jsonb, '${new Date(atMs).toISOString()}'::timestamptz);`;

test('同じ人の 2 つの受け取りが重なっても、1 週 6,000 区間をこえない（あとの受け取りは前のが終わるまで待つ）', { skip: SKIP }, async t => {
  const C = await cluster(t);
  await C.one(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create table public.manager_auth(user_id uuid primary key default gen_random_uuid(), role text, emp_id text);
create table public.employees(id text primary key, name text, role text, title text, store text, support jsonb, status text, data jsonb);
create table public.stores(id text primary key, name text, am text, active boolean);
insert into public.stores values ('S1','Store One',null,true);
insert into public.employees values ('E8','Cam Crew','crew','Crew','S1','[]','在籍','{}');`);
  await C.apply('wr.sql', pick('wr_grade') + '\n' + pick('wr_emp_out') + '\n');
  await C.apply('mig.sql', MIG);
  await C.one(`select usage_private.set_enabled(true, '2020-01-01 00:00+00');`);
  const at = hst('2027-01-06 23:00');
  // 週 2027-01-03 の E8 の区間を 5,950 に（1 つを送って週の番号を作り、残りは同じ週の番号で直に入れる）
  await C.one(beatSql(segs(hst('2027-01-06 01:00'), 1, 'a'), at));
  await C.one(`insert into usage_private.segs(id, week, wk, grp, home, vs, page, tab, s, e, how, dv, sh, nv, ns, sp, av)
    select md5('fill' || i), g.week, g.wk, g.grp, g.home, g.vs, g.page, g.tab, g.s + i * interval '1 second', g.s + i * interval '1 second' + interval '500 milliseconds', g.how, g.dv, g.sh, false, false, false, g.av
    from usage_private.segs g, generate_series(1, 5949) i;`);
  assert.equal(await C.one('select count(*) from usage_private.segs'), '5950');
  // つなぎ A：100 区間を受け取って、まだ確定しない（同じ人のロックを持ったまま）
  const A = C.session();
  const ra = await A.send(`begin; ${beatSql(segs(hst('2027-01-06 10:00'), 100, 'b'), at)}`);
  assert.doesNotMatch(ra.err, /ERROR/);
  assert.match(ra.out, /"saved": 50/, 'A は残りの 50 だけ');
  // つなぎ B：別の 100 区間。A が確定するまで待つ
  const B = C.bg('b.sql', beatSql(segs(hst('2027-01-06 12:00'), 100, 'c'), at));
  await waitFor(async () => (await C.one(WAITING)) === '1', 'B waits for A');
  await A.send('commit;');
  const rb = await B;
  assert.equal(rb.code, 0, rb.err);
  assert.match(rb.out, /"saved": 0/, 'B は 1 つも受け取らない（A の 50 を数えてから）');
  assert.equal(await C.one('select count(*) from usage_private.segs'), '6000');
  // ほかの人の受け取りは待たない（同じ人だけ 1 つずつ）
  await C.one(`insert into public.employees values ('E12','Moe Crew','crew','Crew','S1','[]','在籍','{}');`);
  await A.send(`begin; ${beatSql(segs(hst('2027-01-06 13:00'), 1, 'd'), at)}`);
  const other = await C.one(`select usage_private.beat_at('${JSON.stringify({ emp_id: 'E12', v: '1267', ct: at, segs: segs(hst('2027-01-06 14:00'), 1, 'e') })}'::jsonb, '${new Date(at).toISOString()}'::timestamptz)->>'saved';`);
  assert.equal(other, '1');
  await A.send('rollback;');
});
