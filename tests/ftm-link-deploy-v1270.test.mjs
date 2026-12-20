// v1270 FTM連携管理：入れる一式（SQL がリポジトリと同じ・確認の SQL・cron・戻す）を PGlite で流す。合成データだけ。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {PGlite} from './runtime/node_modules/@electric-sql/pglite/dist/index.js';
const read=f=>fs.readFileSync(new URL('../'+f,import.meta.url),'utf8');
const D='deploy/ftm-link-v1270/';
test('入れる SQL は migration と同じ', ()=>{ assert.equal(read(D+'1_SQL_20270105090000_ftm_link.sql'), read('supabase/migrations/20270105090000_ftm_link.sql')); });
test('入れる → cron → 確認（1〜10 true）→ 戻す（cron と入り口が閉じる）', async()=>{
  const db=new PGlite(); const q=async s=>(await db.query(s)).rows;
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    create table public.employees(id text primary key,name text not null,role text,perms text,title text,store text,support jsonb default '[]',status text,data jsonb not null default '{}',created_at timestamptz not null default now());
    create function public.emp_blocked_of(p_status text, d jsonb) returns boolean language sql immutable as $$ select false $$;
    create table public.stores(id text primary key,name text not null);create table public.app_state(key text primary key,value jsonb,updated_at timestamptz not null default now());
    create table public.manager_auth(user_id uuid,emp_id text,role text);
    create schema net;create table net._http_response(id bigint,status_code int,content text,error_msg text,timed_out boolean);create function net.http_post(url text,body jsonb default '{}',params jsonb default '{}',headers jsonb default '{}',timeout_milliseconds int default 1) returns bigint language sql as $$ select 1::bigint $$;
    create schema vault;create table vault.decrypted_secrets(name text,decrypted_secret text);insert into vault.decrypted_secrets values('ftm_master_sync_v1','x');
    create schema cron;create table cron.job(jobid serial,jobname text unique,schedule text,command text);
    create function cron.schedule(n text,s text,c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values(n,s,c) on conflict(jobname) do update set schedule=excluded.schedule,command=excluded.command returning jobid $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ delete from cron.job where jobname=n returning true $$;`);
  const before=await q(read(D+'2_確認_読むだけ.sql')).catch(e=>e);
  assert.ok(before instanceof Error, '入れる前は止まる（表が無い）');
  await db.exec(read(D+'1_SQL_20270105090000_ftm_link.sql'));
  await db.exec(read(D+'1_SQL_20270105090000_ftm_link.sql'));   // 2 回流しても同じ
  await db.exec(read(D+'3_照合を始める_cron.sql'));
  await db.exec(read(D+'3_照合を始める_cron.sql'));
  const rows=await q(read(D+'2_確認_読むだけ.sql'));
  for(const r of rows.slice(0,10)) assert.equal(r.ok,'true',r.item);
  assert.equal(rows[10].ok,'0 / 0 / 0'); assert.equal(rows[11].ok,'none');
  await db.exec(read(D+'戻す.sql'));
  const after=await q(read(D+'2_確認_読むだけ.sql'));
  assert.equal(after[9].ok,'false'); assert.equal(after[6].ok,'false');
});
