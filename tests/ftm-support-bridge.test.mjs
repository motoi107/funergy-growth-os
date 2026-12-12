// Funergy+ side of the FTM case bridge (supabase/migrations/20261212090000_ftm_support_bridge.sql).
// Synthetic data only. pg_net and Vault are replaced by tables in PGlite; FTM is a fake that answers requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {PGlite} from './runtime/node_modules/@electric-sql/pglite/dist/index.js';

const gm='00000000-0000-4000-8000-000000000001';
const BRIDGE=fs.readFileSync(new URL('../supabase/migrations/20261212090000_ftm_support_bridge.sql',import.meta.url),'utf8');
const ORIGINAL=fs.readFileSync(new URL('../integrations/ftm-plus/support.sql',import.meta.url),'utf8');
const uuid=()=>crypto.randomUUID();

async function setup(sql=BRIDGE){
  const db=new PGlite();
  const q=async(s,p=[])=>(await db.query(s,p)).rows;
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);
    create table store_config(store_id text primary key,name text,active boolean default true);create table manager_auth(user_id uuid primary key,role text);
    insert into store_config values('F05','Synthetic Marujuu',true),('F01','Synthetic ToriTon',true),('OLD','Closed store',false);
    insert into manager_auth values('${gm}','gm');grant select on store_config,manager_auth to service_role;`);
  for(const f of ['ops-bot','ops-bot-all-stores','ops-bot-monitor','ops-bot-mentions','ops-bot-daily-range','ops-bot-auth','ops-bot-morning-summary','ops-bot-morning-summary-details'])
    await db.exec(fs.readFileSync(new URL('../db/'+f+'.sql',import.meta.url),'utf8'));
  for(const f of ['20260910184520_bot_case_closure','20260911205005_bot_simple_completion','20260912220724_bot_full_morning_report','20260912224146_bot_report_responsibility','20260920024342_bot_report_routes_cash_tips'])
    await db.exec(fs.readFileSync(new URL('../supabase/migrations/'+f+'.sql',import.meta.url),'utf8'));
  // pg_net and Vault stand-ins.
  await db.exec(`create schema net;create table net.sent(id bigserial primary key,url text,headers jsonb,body jsonb);
    create table net._http_response(id bigint primary key,status_code int,content text);
    create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds int) returns bigint language sql as $$ insert into net.sent(url,headers,body) values(url,headers,body) returning id $$;
    create schema vault;create table vault.decrypted_secrets(name text,decrypted_secret text);
    insert into vault.decrypted_secrets values('ftm_support_transport_v1','synthetic-transport-secret');`);
  await db.exec(sql);
  const write=async(op,c,data={},actor=gm)=>(await q('select bot_case_write($1,$2,$3,$4,$5) v',[op,actor,c?.id||null,c?.version||null,JSON.stringify(data)]))[0].v;
  const find=async(key,kind='labor',store='F05',fp='a')=>write('finding',null,{source_key:key,kind,store_id:store,business_date:'2026-12-09',subject:'Synthetic finding',payload:{fingerprint:fp,amount:48.6,scope:'payment'}});
  const get=async id=>(await q('select * from bot_cases where id=$1',[id]))[0];
  const respond=async(c,action,note)=>(await q('select bot_case_respond($1,$2,$3,$4,$5) v',[c.id,c.version,action,note,gm]))[0].v;
  const tick=()=>q('select ftm_support_int.tick()');
  const lastSent=async()=>(await q('select * from net.sent order by id desc limit 1'))[0];
  // Fake FTM: answer the most recent request, acknowledging every event it carried.
  const answer=async(reports=[],status=200,content)=>{
    const r=await lastSent();
    const body=content??JSON.stringify({accepted:(r.body.events||[]).map(e=>e.key),reports});
    await q('insert into net._http_response(id,status_code,content) values($1,$2,$3)',[r.id,status,body]);
    return r;
  };
  const report=(c,extra={})=>({id:c.id,room:'support-labor',reportedRoom:'support-labor',storeRoom:'store-marujuu',report:'OUT 23:31 を入れました',reporter:'ftm-person-1',actor_name:'Synthetic manager',key:uuid(),...extra});
  const outbox=async()=>q('select event_key,body,delivered_at from ftm_support_int.outbox order by created_at,event_key');
  const receipts=async()=>(await outbox()).filter(o=>o.body.kind==='receipt');
  return {db,q,find,get,write,respond,tick,lastSent,answer,report,outbox,receipts};
}
const enable=async t=>{await t.q('select ftm_support_int.set_enabled(true)');};

test('standby: installing does nothing until enabled', async()=>{
  const t=await setup();
  await t.find('standby-1');
  await t.tick();
  assert.equal((await t.q('select count(*)::int n from net.sent'))[0].n,0,'no HTTP request in standby');
  assert.equal((await t.outbox()).length,0,'no events in standby');
  assert.doesNotMatch(BRIDGE,/cron\.schedule|net\.http_post\(url:='https:\/\/[^']*\/api\/support\/tick/,'no cron job and no FTM clock call');
  assert.equal((await t.q('select enabled,activated_at from ftm_support_int.settings'))[0].enabled,false);
});

test('enabled: only new cases go out, with the Bearer from Vault; acknowledgements mark delivery', async()=>{
  const t=await setup();
  const old=await t.find('before-cutoff');
  await enable(t);
  const c=await t.find('after-cutoff');
  await t.tick();
  const r=await t.lastSent();
  assert.equal(r.url,'https://ftm-crew.m-kubota1984.chatgpt.site/api/support/bridge');
  assert.equal(r.headers.Authorization,'Bearer synthetic-transport-secret');
  const ids=r.body.events.map(e=>e.id);
  assert.deepEqual(ids,[c.id],'the case created before activation is not sent');
  assert.ok(!ids.includes(old.id));
  const ev=r.body.events[0];
  assert.equal(ev.kind,'case');assert.equal(ev.lane,'labor');assert.equal(ev.caseType,'labor');assert.equal(ev.storeRoom,'store-marujuu');
  assert.equal(ev.key,`case:${c.id}:${(await t.get(c.id)).status_version}`);
  await t.answer();
  await t.tick();
  assert.ok((await t.outbox()).every(o=>o.delivered_at),'acknowledged events are delivered');
  assert.ok((await t.q('select verified_at from ftm_support_int.settings'))[0].verified_at,'authenticated round trip recorded');
});

test('a labor report does not close the case; the receipt waits for the Toast re-check', async()=>{
  const t=await setup();await enable(t);
  let c=await t.find('labor-report');
  await t.tick();await t.answer();await t.tick();
  const rep=t.report(c);
  await t.answer([rep]);await t.tick();
  c=await t.get(c.id);
  assert.equal(c.status,'verify','report moves the case to the re-check, not to done');
  assert.equal(c.closed_at,null);
  assert.equal(c.payload.response.via,'ftm');
  assert.equal((await t.receipts()).length,0,'no receipt while the outcome is unknown');
  const v=c.version;
  // FTM presents the same report again on every call until it gets a receipt.
  await t.answer([rep]);await t.tick();
  await t.answer([rep]);await t.tick();
  assert.equal((await t.get(c.id)).version,v,'repeated report changes nothing');
  assert.equal((await t.q("select count(*)::int n from bot_events where kind='ftm_completion_received'"))[0].n,1);
  // The monitor re-checks Toast and finds it fixed.
  c=await t.write('verified',c,{clean:true,checked_at:new Date().toISOString()},null);
  assert.equal(c.status,'done');
  await t.answer();await t.tick();
  const rc=await t.receipts();
  assert.equal(rc.length,1);
  assert.equal(rc[0].body.result,'done');assert.equal(rc[0].body.reportKey,rep.key);assert.equal(rc[0].body.id,c.id);
  const sentKinds=(await t.lastSent()).body.events.map(e=>e.kind);
  assert.ok(sentKinds.includes('done'),'the closed case is sent as done');
  assert.ok(sentKinds.includes('receipt'));
});

test('Unpaid and Payment Void reports wait for HQ approval', async()=>{
  const t=await setup();await enable(t);
  let u=await t.find('unpaid-1','unpaid');
  let v=await t.find('void-1','void','F01');
  await t.tick();await t.answer();await t.tick();
  const ru=t.report(u,{room:'support-finance',reportedRoom:'support-finance'});
  const rv=t.report(v,{room:'support-finance',reportedRoom:'support-finance',storeRoom:'store-toriton',report:'お客様の依頼で取消'});
  await t.answer([ru,rv]);await t.tick();
  u=await t.get(u.id);v=await t.get(v.id);
  assert.equal(u.status,'hq_review');assert.equal(v.status,'hq_review');
  assert.equal((await t.receipts()).length,0);
  u=await t.respond(u,'hq_approve','Synthetic approval');
  assert.equal(u.status,'done');
  await t.answer();await t.tick();
  const rc=await t.receipts();
  assert.deepEqual(rc.map(r=>[r.body.reportKey,r.body.result]),[[ru.key,'done']],'only the approved case gets its receipt');
});

test('an HQ return sends invalid so the store can report again', async()=>{
  const t=await setup();await enable(t);
  let v=await t.find('void-return','void','F01');
  await t.tick();await t.answer();await t.tick();
  const r1=t.report(v,{room:'support-finance',reportedRoom:'support-finance',storeRoom:'store-toriton'});
  await t.answer([r1]);await t.tick();
  v=await t.get(v.id);assert.equal(v.status,'hq_review');
  v=await t.respond(v,'hq_return','理由を詳しく');
  assert.equal(v.status,'correction');
  await t.answer();await t.tick();
  assert.deepEqual((await t.receipts()).map(r=>r.body.result),['invalid']);
  const r2=t.report(v,{room:'support-finance',reportedRoom:'support-finance',storeRoom:'store-toriton',report:'2 回目の説明'});
  await t.answer([r2]);await t.tick();
  v=await t.get(v.id);
  assert.equal(v.status,'hq_review','the new report goes back to HQ');
  assert.equal((await t.receipts()).length,1,'the second report waits');
});

test('new evidence that reopens the case answers invalid', async()=>{
  const t=await setup();await enable(t);
  let c=await t.find('changed');
  await t.tick();await t.answer();await t.tick();
  const r=t.report(c);
  await t.answer([r]);await t.tick();
  assert.equal((await t.get(c.id)).status,'verify');
  c=await t.find('changed','labor','F05','b');
  assert.equal(c.status,'review');
  await t.answer();await t.tick();
  assert.deepEqual((await t.receipts()).map(x=>x.body.result),['invalid']);
});

test('HQ asking the store again while the re-check waits answers invalid', async()=>{
  const t=await setup();await enable(t);
  let c=await t.find('ask-again');
  await t.tick();await t.answer();await t.tick();
  await t.answer([t.report(c)]);await t.tick();
  c=await t.get(c.id);assert.equal(c.status,'verify');
  c=await t.write('correction',c,{});
  assert.equal(c.status,'correction');
  await t.answer();await t.tick();
  assert.deepEqual((await t.receipts()).map(x=>x.body.result),['invalid']);
});

test('closed, malformed and unknown reports', async()=>{
  const t=await setup();await enable(t);
  let a=await t.find('closed-a');const b=await t.find('bad-b');
  await t.tick();await t.answer();await t.tick();
  a=await t.write('verified',a,{clean:true},null);
  assert.equal(a.status,'done');
  await t.answer();await t.tick();
  const closed=t.report(a);
  const bad=t.report(b,{reportedRoom:'somewhere-else',storeRoom:null});
  const unknown=t.report({id:uuid()});
  await t.answer([closed,bad,unknown]);await t.tick();
  const rc=Object.fromEntries((await t.receipts()).map(r=>[r.body.reportKey,r.body.result]));
  assert.equal(rc[closed.key],'already_closed');
  assert.equal(rc[bad.key],'invalid','a malformed report is answered and does not stop the tick');
  assert.equal(rc[unknown.key],undefined,'a report for a case never sent is ignored');
  assert.equal((await t.get(b.id)).status,'review');
});

test('a failed request is not processed and is sent again', async()=>{
  const t=await setup();await enable(t);
  const c=await t.find('retry');
  await t.tick();
  await t.answer([],403,JSON.stringify({error:'forbidden'}));
  await t.tick();
  assert.ok((await t.outbox()).every(o=>!o.delivered_at),'nothing delivered after 403');
  assert.equal((await t.q('select verified_at from ftm_support_int.settings'))[0].verified_at,null);
  const again=await t.lastSent();
  assert.ok(again.body.events.some(e=>e.id===c.id),'the event goes again');
});

test('trial: only the listed cases go out, including one older than the cutoff', async()=>{
  const t=await setup();
  const old=await t.find('trial-old');
  await enable(t);
  await t.find('trial-new');
  await t.q('select ftm_support_int.set_trial_cases($1::uuid[])',[[old.id]]);
  await t.tick();
  assert.deepEqual((await t.lastSent()).body.events.map(e=>e.id),[old.id]);
  await assert.rejects(()=>t.q('select ftm_support_int.set_trial_cases($1::uuid[])',[[]]),/invalid_case_ids/);
  await t.q('select ftm_support_int.set_trial_cases(null)');
  await t.answer();await t.tick();
  assert.ok((await t.lastSent()).body.events.some(e=>e.caseType==='labor'&&e.id!==old.id),'after the trial new cases go out');
});

test('the shared FTM copy closes the case on the report (why this version changes it)', async()=>{
  const t=await setup(ORIGINAL);await enable(t);
  let c=await t.find('original');
  await t.tick();await t.answer();await t.tick();
  await t.answer([t.report(c)]);await t.tick();
  c=await t.get(c.id);
  assert.equal(c.status,'done','the original closes without a Toast re-check');
  assert.deepEqual((await t.receipts()).map(r=>r.body.result),['done']);
});

test('no access for browser roles', async()=>{
  const t=await setup();
  const rows=await t.q(`select r.rolname, has_schema_privilege(r.rolname,'ftm_support_int','usage') u,
    has_function_privilege(r.rolname,'ftm_support_int.tick()','execute') f
    from pg_roles r where r.rolname in ('anon','authenticated','service_role')`);
  for(const r of rows){assert.equal(r.u,false,r.rolname);assert.equal(r.f,false,r.rolname);}
});
