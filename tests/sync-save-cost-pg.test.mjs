// 2026-12-03（財務の保存・同期のタイムアウト）・Codex の再レビュー（2ac2bb9）の高 1：入れる・戻す・片づけの SQL が別のつなぎから重なったとき。
// PGlite は 1 つのつなぎしか持てないので、一時フォルダで本物の PostgreSQL を動かし、psql の 2 つのつなぎで順番を決める（secure-pii-pg と同じ作り）。
// 合成データだけ（本番・ネットワークに触れない。一時フォルダの外に書かない）。PostgreSQL が無い環境では理由を出して飛ばす（CI は skipped 0 を確かめる）。
//   A. 片づけが先にロックを持つ → 入れ直しは待ち、片づけのあとで全部を作り直す。一覧は動く
//   B. 片づけが確かめを終えた直後に入れ直しが来る（Codex が模擬した順）→ 入れ直しは片づけを待つ。一覧は 42P01 にならない
//      （2ac2bb9 の片づけは確かめたあとでロックを取ったので、入れ直しが先に終わり、片づけが表を消し、一覧が 42P01 になった）
//   C. 入れ直しが先にロックを持つ → 片づけは待ち、入れ直しが終わってから確かめて止まる（STOP）
//   D. 入れ直しと戻すが重なる → あとのほうは待ち、どちらで終わっても一覧は動く
// env FUNERGY_SYNC_COST_CLEANUP：片づけの SQL の別の写し（直す前の版で B が失敗することを確かめるため）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { probeSql, probeKey, checkWrite } from './perf/fin-sync/write-probe.mjs';

const rd = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const FILES = {
  index: rd('supabase/migrations/20261027090000_app_state_index.sql'),
  secure: rd('supabase/migrations/20261117090000_secure_grade_bonus_read.sql'),
  signal: rd('supabase/migrations/20261118090000_change_signal.sql'),
  mig: rd('supabase/migrations/20261225090000_sync_save_cost.sql'),
  rollback: rd('db/sync-save-cost-rollback.sql'),
  cleanup: process.env.FUNERGY_SYNC_COST_CLEANUP ? fs.readFileSync(process.env.FUNERGY_SYNC_COST_CLEANUP, 'utf8') : rd('db/sync-save-cost-cleanup.sql'),
  check: rd('db/sync-save-cost-check.sql'),
};
const noCommit = sql => { const s = sql.replace(/^\s*commit\s*;\s*$/gim, ''); assert.notEqual(s, sql, 'the file has its own commit'); return s; };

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-cost-pg-'));
  if (RUN_AS.uid != null) { fs.chownSync(dir, RUN_AS.uid, RUN_AS.gid); fs.chmodSync(dir, 0o700); }
  const data = path.join(dir, 'data'), port = String(5620 + Math.floor(Math.random() * 90));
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

// 本番と同じ形の表・前の版の関数（v1098 の一覧・v1151 の変更の記録）・合成の行。入れたあと戻した形（印の表は残る・一覧は v1098）から始める
async function setup(C, { state = 'rolled-back' } = {}) {
  await C.one(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
create table public.app_state(key text primary key, value jsonb, updated_at timestamptz not null default now());
create table public.app_settings(key text primary key, value jsonb, category text, updated_at timestamptz default now());
create table public.stores(id text primary key, name text, active boolean, data jsonb, updated_at timestamptz default now());
create table public.employees(id text primary key, name text, role text, store text, status text, data jsonb, updated_at timestamptz default now());
create table public.ingredients(code text primary key, name text, price numeric, data jsonb, updated_at timestamptz default now());
grant select, insert, update, delete on public.app_state, public.app_settings, public.stores, public.employees, public.ingredients to anon, authenticated, service_role;
create publication supabase_realtime;`);
  await C.apply('index.sql', FILES.index); await C.apply('secure.sql', FILES.secure); await C.apply('signal.sql', FILES.signal);
  await C.one(`insert into public.app_state(key, value, updated_at) select 'k_' || g, jsonb_build_object('n', g, 'memo', repeat('x', 200)), now() - interval '1 day' from generate_series(1, 40) g;
insert into public.app_state(key, value) values ('daily_actuals_F99', '{"2026-12-01":{"sales":{"lunch":1}}}'), ('invoice_purchase_1', '{"x":1}');`);
  await C.apply('mig.sql', FILES.mig);
  if (state === 'rolled-back') await C.apply('rollback.sql', FILES.rollback);
}
const listWorks = async (C, what) => {
  for (const role of ['postgres', 'anon']) {
    const n = await C.one(`set role ${role}; select count(*) from public.app_state_index(array['invoice_purchase_']::text[]);`);
    assert.equal(n, '41', `${what}: the list answers for ${role} (no 42P01)`);
  }
};

test('rollback permits a real anon update in a second session; a missing row never counts as success', { skip: SKIP }, async t => {
  const C = await cluster(t);
  await setup(C, { state: 'applied' });
  const holder = C.session();
  await C.one(`insert into public.app_state(key, value, updated_at)
    values ('${probeKey}', '{}'::jsonb, '2020-01-01T00:00:00Z')`);
  const held = await holder.send(noCommit(FILES.rollback));
  assert.doesNotMatch(held.err, /ERROR/);
  // psql -qAt returns one key per affected row; use the exact SQL/check of the lab probe.
  const write = async () => {
    const out = await C.one(`begin; set local lock_timeout = '300ms'; set local role anon;
      ${probeSql}; rollback;`);
    const rows = out ? out.split('\n').map(key => ({ key })) : [];
    checkWrite({ rows, rowCount: rows.length });
  };
  await write();
  assert.equal(await C.one(`select (at = '2020-01-01T00:00:00Z'::timestamptz)::int
    from app_state_private.digest where key = '${probeKey}'`), '1', 'trigger update was rolled back');
  await holder.send('rollback;');
  await C.one(`delete from public.app_state where key = '${probeKey}'`);
  await assert.rejects(write(), /exactly one fixture row/);
});
const readsDigest = async C => (await C.one(`select position('app_state_private.digest' in pg_get_functiondef('public.app_state_index(text[])'::regprocedure)) > 0`)) === 't';
const digestRows = async C => C.one(`select case when to_regclass('app_state_private.digest') is null then 'none' else (select count(*)::text from app_state_private.digest) end`);
const checkOk = async C => {
  const rows = (await C.one(`select what || '|' || ok from (${FILES.check.replace(/;\s*$/, '')}) c`)).split('\n').map(l => l.split('|'));
  return Object.fromEntries(rows.map(([w, ok]) => [w.split(' ')[0], ok]));
};

test('A: the cleanup holds the lock first, the re-apply waits and then rebuilds everything; the list keeps working', { skip: SKIP }, async t => {
  const C = await cluster(t);
  await setup(C);
  const holder = C.session();
  const held = await holder.send(noCommit(FILES.cleanup));
  assert.equal(held.err.includes('ERROR'), false, 'the cleanup passed its check (the list does not read the digest after the rollback): ' + held.err);
  const mig = C.bg('mig-a.sql', FILES.mig);
  await waitFor(async () => Number(await C.one(WAITING)) === 1, 'the re-apply to wait for the cleanup\'s lock');
  await holder.send('commit;');
  const r = await mig;
  assert.equal(r.code, 0, 'the re-apply finishes after the cleanup: ' + r.err);
  assert.equal(await readsDigest(C), true, 'the list reads the digest again');
  assert.equal(await digestRows(C), '42', 'the digest was made again for every row');
  await listWorks(C, 'after cleanup then re-apply');
  const c = await checkOk(C);
  for (const k of ['1', '2', '3', '4', '5', '6', '7', '8', '9']) assert.equal(c[k], 'OK', 'check ' + k);
});

test('B: a re-apply arrives right after the cleanup has finished its check (the order Codex simulated): the list does not fail with 42P01', { skip: SKIP }, async t => {
  const C = await cluster(t);
  await setup(C);
  // the cleanup up to the end of its check (everything before the first drop), still open
  const cut = FILES.cleanup.search(/^drop /m);
  assert.ok(cut > 0, 'the cleanup has drop statements');
  const [checkPart, dropPart] = [FILES.cleanup.slice(0, cut), FILES.cleanup.slice(cut)];
  const holder = C.session();
  const held = await holder.send(checkPart);
  assert.equal(held.err.includes('ERROR'), false, 'the cleanup passed its check (rolled back): ' + held.err);
  const mig = C.bg('mig-b.sql', FILES.mig);
  let migDone = false; mig.then(() => { migDone = true; });
  await waitFor(async () => migDone || Number(await C.one(WAITING)) === 1, 'the re-apply to finish or to wait for the cleanup');
  t.diagnostic(migDone ? 'the re-apply finished while the cleanup was between its check and its drops' : 'the re-apply waits for the cleanup\'s lock');
  const done = await holder.send(dropPart);
  const r = await mig;
  assert.equal(r.code, 0, 'the re-apply finishes: ' + r.err);
  t.diagnostic('cleanup: ' + (done.err.trim() || 'committed'));
  await listWorks(C, 'cleanup checked, then a re-apply, then the cleanup\'s drops');
  assert.equal(await readsDigest(C), true, 'the re-apply is in: the list reads the digest');
  assert.equal(await digestRows(C), '42', 'and the digest is there and full');
});

test('C: the re-apply holds the lock first, the cleanup waits, then checks and STOPs; the digest stays and the list does not fail with 42P01', { skip: SKIP }, async t => {
  const C = await cluster(t);
  await setup(C);
  assert.equal(await readsDigest(C), false, 'start: rolled back (the list does not read the digest)');
  const holder = C.session();
  const held = await holder.send(noCommit(FILES.mig));
  assert.equal(held.err.includes('ERROR'), false, 'the re-apply ran up to its commit: ' + held.err);
  const clean = C.bg('cleanup-c.sql', FILES.cleanup);
  await waitFor(async () => Number(await C.one(WAITING)) === 1, 'the cleanup to wait for the re-apply\'s lock');
  await holder.send('commit;');
  const r = await clean;
  assert.notEqual(r.code, 0, 'the cleanup must not finish: it decides after the lock, and the list reads the digest again');
  assert.match(r.err, /STOP: (public\.)?app_state_index\(text\[\]\) still reads app_state_private\.digest/);
  assert.equal(await readsDigest(C), true);
  assert.equal(await digestRows(C), '42', 'the digest table is still there and full');
  assert.equal(await C.one(`select count(*) from pg_trigger where tgname = 'app_state_digest' and not tgisinternal`), '1', 'the watcher is still there');
  await listWorks(C, 'after the re-apply won');
});

test('D: a re-apply and a rollback that overlap: the later one waits; whichever ends last, the list keeps working', { skip: SKIP }, async t => {
  const C = await cluster(t);
  await setup(C, { state: 'applied' });
  const holder = C.session();
  const held = await holder.send(noCommit(FILES.mig));
  assert.equal(held.err.includes('ERROR'), false, held.err);
  const back = C.bg('rollback-d.sql', FILES.rollback);
  await waitFor(async () => Number(await C.one(WAITING)) === 1, 'the rollback to wait for the re-apply');
  await holder.send('commit;');
  const r = await back;
  // PostgreSQL stops the later CREATE OR REPLACE with "tuple concurrently updated" (nothing of the rollback is kept),
  // or lets it through after the wait. Both leave a working list; this records which one happened.
  if (r.code === 0) assert.equal(await readsDigest(C), false, 'the rollback finished last: the list is v1098 again');
  else { assert.match(r.err, /tuple concurrently updated|could not serialize/); assert.equal(await readsDigest(C), true, 'the rollback stopped: nothing of it was kept'); }
  t.diagnostic(r.code === 0 ? 'the rollback went through after the wait' : 'the rollback stopped (' + r.err.trim().split('\n').pop() + ')');
  assert.equal(await digestRows(C), '42');
  await listWorks(C, 'after the overlap');
});
