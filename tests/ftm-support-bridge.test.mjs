// Funergy+ side of the FTM case bridge:
//   supabase/migrations/20261212184110_ftm_support_bridge.sql (installed with the switch off)
//   supabase/migrations/20261212230000_ftm_support_bridge_fixes.sql (Codex's review of PR #283)
// Synthetic data only. pg_net and Vault are replaced by tables in PGlite; FTM is a fake that answers requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {PGlite} from './runtime/node_modules/@electric-sql/pglite/dist/index.js';

const gm='00000000-0000-4000-8000-000000000001';
const read=f=>fs.readFileSync(new URL('../'+f,import.meta.url),'utf8');
const BRIDGE=read('supabase/migrations/20261212184110_ftm_support_bridge.sql');
const FIXES=read('supabase/migrations/20261212230000_ftm_support_bridge_fixes.sql');
const ORIGINAL=read('integrations/ftm-plus/support.sql');
const CHECK=read('deploy/ftm-support-bridge/2_確認_読むだけ.sql');
const uuid=()=>crypto.randomUUID();
const laborGroup='C'+'a'.repeat(32),financeGroup='C'+'b'.repeat(32);
// A synthetic name in the subject, the way ops-bot writes labor subjects.
const NAME='Sample Name';

async function setup(sqls=[BRIDGE,FIXES]){
  const db=new PGlite();
  const q=async(s,p=[])=>(await db.query(s,p)).rows;
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);
    create table store_config(store_id text primary key,name text,active boolean default true);create table manager_auth(user_id uuid primary key,role text);
    insert into store_config values('F05','Synthetic Marujuu',true),('F01','Synthetic ToriTon',true),('OLD','Closed store',false);
    insert into manager_auth values('${gm}','gm');grant select on store_config,manager_auth to service_role;`);
  for(const f of ['ops-bot','ops-bot-all-stores','ops-bot-monitor','ops-bot-mentions','ops-bot-daily-range','ops-bot-auth','ops-bot-morning-summary','ops-bot-morning-summary-details'])
    await db.exec(read('db/'+f+'.sql'));
  for(const f of ['20260910184520_bot_case_closure','20260911205005_bot_simple_completion','20260912220724_bot_full_morning_report','20260912224146_bot_report_responsibility','20260920024342_bot_report_routes_cash_tips'])
    await db.exec(read('supabase/migrations/'+f+'.sql'));
  // pg_net and Vault stand-ins. cron stand-in for the read-only check.
  await db.exec(`create schema net;create table net.sent(id bigserial primary key,url text,headers jsonb,body jsonb);
    create table net._http_response(id bigint primary key,status_code int,content text);
    create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds int) returns bigint language sql as $$ insert into net.sent(url,headers,body) values(url,headers,body) returning id $$;
    create schema vault;create table vault.decrypted_secrets(name text,decrypted_secret text);create table vault.secrets(name text);
    insert into vault.decrypted_secrets values('ftm_support_transport_v1','synthetic-transport-secret');insert into vault.secrets values('ftm_support_transport_v1');
    create schema cron;create table cron.job(jobid bigserial primary key,jobname text,command text);`);
  for(const s of sqls) await db.exec(s);
  const fixed=sqls.includes(FIXES);
  const write=async(op,c,data={},actor=gm)=>(await q('select bot_case_write($1,$2,$3,$4,$5) v',[op,actor,c?.id||null,c?.version||null,JSON.stringify(data)]))[0].v;
  const find=async(key,kind='labor',store='F05',fp='a')=>write('finding',null,{source_key:key,kind,store_id:store,business_date:'2026-12-09',
    subject:`${NAME} / missing OUT`,payload:{fingerprint:fp,amount:48.6,scope:'payment',store_name:'Synthetic store'}});
  const get=async id=>(await q('select * from bot_cases where id=$1',[id]))[0];
  const respond=async(c,action,note)=>(await q('select bot_case_respond($1,$2,$3,$4,$5) v',[c.id,c.version,action,note,gm]))[0].v;
  const tick=()=>q('select ftm_support_int.tick()');
  const lastSent=async()=>(await q('select * from net.sent order by id desc limit 1'))[0];
  const sentCount=async()=>(await q('select count(*)::int n from net.sent'))[0].n;
  // Fake FTM: answer the most recent request, acknowledging every event it carried.
  // A report made in FTM names the revision of the last case event FTM had shown for it (baseRevision).
  // It is fixed when the report is first presented and kept when FTM presents it again.
  // FTM has shown the case events of requests it took (2xx), including the one it is answering now.
  const shown=async(now)=>{const m={};
    for(const x of await q('select s.id,s.body from net.sent s left join net._http_response h on h.id=s.id where (h.status_code between 200 and 299) or s.id=$1 order by s.id',[now]))
      for(const e of x.body.events||[])if(e.kind!=='receipt'&&e.revision!=null)m[e.id]=e.revision;return m;};
  const answer=async(reports=[],status=200,content)=>{
    const r=await lastSent();
    if(fixed){const m=await shown(status>=200&&status<300?r.id:-1);for(const rep of reports)if(rep&&typeof rep==='object'&&!Object.hasOwn(rep,'baseRevision'))rep.baseRevision=m[rep.id];}
    const body=content??JSON.stringify({accepted:(r.body.events||[]).map(e=>e.key),reports});
    await q('insert into net._http_response(id,status_code,content) values($1,$2,$3)',[r.id,status,body]);
    return r;
  };
  // One round trip: FTM answers (with reports), Funergy+ processes and sends the next request.
  const round=async(reports=[])=>{await answer(reports);await tick();return lastSent();};
  const report=(c,extra={})=>({id:c.id,room:'support-labor',reportedRoom:'support-labor',storeRoom:'store-marujuu',report:'OUT 23:31 を入れました',reporter:'ftm-person-1',actor_name:'Synthetic manager',key:uuid(),...extra});
  const finance=(c,extra={})=>report(c,{room:'support-finance',reportedRoom:'support-finance',storeRoom:c.store_id==='F01'?'store-toriton':'store-marujuu',...extra});
  const outbox=async()=>q(`select event_key,body,delivered_at from ftm_support_int.outbox order by ${fixed?'seq':'created_at,event_key'}`);
  const receipts=async()=>(await outbox()).filter(o=>o.body.kind==='receipt');
  const trial=ids=>q('select ftm_support_int.set_trial_cases($1::uuid[])',[ids]);
  const enable=()=>q('select ftm_support_int.set_enabled(true)');
  // First switch-on: always a trial.
  const start=async cases=>{await trial(cases.map(c=>c.id));await enable();};
  const settings=async()=>(await q('select * from ftm_support_int.settings'))[0];
  return {db,q,find,get,write,respond,tick,lastSent,sentCount,answer,round,report,finance,outbox,receipts,trial,enable,start,settings};
}
const routes=async t=>{
  await t.q('insert into bot_groups(group_id,label,enabled,all_stores) values($1,$2,true,true),($3,$4,true,true)',[laborGroup,'Corrections',financeGroup,'HQ']);
  await t.q("insert into bot_settings(key,value) values('morning_summary',$1) on conflict(key) do update set value=excluded.value",
    [JSON.stringify({enabled:true,group_id:financeGroup,label:'HQ',routes:{labor:{group_id:laborGroup,label:'Corrections'},finance:{group_id:financeGroup,label:'HQ'}}})]);
};
const notices=async(t,id)=>t.q("select data->>'state' state,data->>'skipped_reason' reason from bot_events where kind='lifecycle_notice' and case_id=$1 order by id",[id]);

test('standby: installing does nothing until switched on', async()=>{
  const t=await setup();
  await t.find('standby-1');
  await t.tick();
  assert.equal(await t.sentCount(),0,'no HTTP request in standby');
  assert.equal((await t.outbox()).length,0,'no events in standby');
  for(const s of [BRIDGE,FIXES])
    assert.doesNotMatch(s,/cron\.schedule|net\.http_post\(url:='https:\/\/[^']*\/api\/support\/tick/,'no cron job and no FTM clock call');
  assert.equal((await t.settings()).enabled,false);
});

test('the first switch-on must be a trial', async()=>{
  const t=await setup();
  await assert.rejects(()=>t.enable(),/trial_required/);
  assert.equal((await t.settings()).activated_at,null);
  await t.q('select ftm_support_int.set_enabled(false)'); // stopping is always allowed
});

test('Payment Void must need HQ approval to switch on', async()=>{
  for(const rules of [{finance_hq:false},{finance_hq:true,finance_threshold:100}]){
    const t=await setup();
    await t.q("insert into bot_settings(key,value) values('closure_rules',$1) on conflict(key) do update set value=excluded.value",[JSON.stringify(rules)]);
    const v=await t.find('void-rules','void','F01');
    await t.trial([v.id]);
    await assert.rejects(()=>t.enable(),/void_hq_required/,JSON.stringify(rules));
  }
});

test('event titles carry no free text (no names)', async()=>{
  const t=await setup();
  const c=await t.find('title-1');
  await t.start([c]);
  await t.tick();
  const ev=(await t.lastSent()).body.events[0];
  const row=await t.get(c.id);
  assert.equal(ev.title,`Synthetic Marujuu · 2026-12-09 · 勤怠修正 · ${row.code}`);
  assert.ok(!JSON.stringify((await t.lastSent()).body).includes(NAME),'the name in the subject is not sent anywhere');
  assert.equal(ev.kind,'case');assert.equal(ev.lane,'labor');assert.equal(ev.caseType,'labor');assert.equal(ev.storeRoom,'store-marujuu');
  assert.equal(ev.key,`case:${c.id}:${row.version}`);assert.equal(ev.revision,row.version);
});

test('trial: only the listed cases go out, with the Bearer from Vault; acknowledgements mark delivery', async()=>{
  const t=await setup();
  const old=await t.find('trial-old');
  const other=await t.find('trial-other');
  await t.start([old]);
  const later=await t.find('trial-later');
  await t.tick();
  const r=await t.lastSent();
  assert.equal(r.url,'https://ftm-crew.m-kubota1984.chatgpt.site/api/support/bridge');
  assert.equal(r.headers.Authorization,'Bearer synthetic-transport-secret');
  assert.deepEqual(r.body.events.map(e=>e.id),[old.id],'a listed case older than the switch-on goes; others do not');
  assert.ok(![other.id,later.id].some(id=>r.body.events.some(e=>e.id===id)));
  await t.round();
  assert.ok((await t.outbox()).every(o=>o.delivered_at),'acknowledged events are delivered');
  assert.ok((await t.settings()).verified_at,'authenticated round trip recorded');
  await assert.rejects(()=>t.trial([]),/invalid_case_ids/);
  await assert.rejects(()=>t.trial([uuid()]),/invalid_case_ids/,'unknown case');
});

test('a labor report does not close the case; the receipt waits for the Toast re-check', async()=>{
  const t=await setup();
  let c=await t.find('labor-report');
  await t.start([c]);
  await t.tick();await t.round();
  const rep=t.report(c);
  await t.round([rep]);
  c=await t.get(c.id);
  assert.equal(c.status,'verify','report moves the case to the re-check, not to done');
  assert.equal(c.closed_at,null);
  assert.equal(c.payload.response.via,'ftm');
  assert.equal((await t.receipts()).length,0,'no receipt while the outcome is unknown');
  const v=c.version;
  // FTM presents the same report again on every call until it gets a receipt.
  await t.round([rep]);await t.round([rep]);
  assert.equal((await t.get(c.id)).version,v,'repeated report changes nothing');
  assert.equal((await t.q("select count(*)::int n from bot_events where kind='ftm_completion_received'"))[0].n,1);
  // The monitor re-checks Toast and finds it fixed.
  c=await t.write('verified',c,{clean:true,checked_at:new Date().toISOString()},null);
  assert.equal(c.status,'done');
  const sent=await t.round();
  const rc=await t.receipts();
  assert.equal(rc.length,1);
  assert.equal(rc[0].body.result,'done');assert.equal(rc[0].body.reportKey,rep.key);assert.equal(rc[0].body.id,c.id);
  assert.deepEqual(sent.body.events.map(e=>e.kind),['receipt','done'],'the receipt goes before the case event');
});

test('Unpaid and Payment Void reports wait for HQ approval', async()=>{
  const t=await setup();
  let u=await t.find('unpaid-1','unpaid');
  let v=await t.find('void-1','void','F01');
  await t.start([u,v]);
  await t.tick();await t.round();
  const ru=t.finance(u);
  const rv=t.finance(v,{report:'お客様の依頼で取消'});
  await t.round([ru,rv]);
  u=await t.get(u.id);v=await t.get(v.id);
  assert.equal(u.status,'hq_review');assert.equal(v.status,'hq_review');
  assert.equal((await t.receipts()).length,0);
  u=await t.respond(u,'hq_approve','Synthetic approval');
  assert.equal(u.status,'done');
  await t.round();
  assert.deepEqual((await t.receipts()).map(r=>[r.body.reportKey,r.body.result]),[[ru.key,'done']],'only the approved case gets its receipt');
});

test('a Payment Void report waits for HQ even if the closure rules change after switch-on', async()=>{
  const t=await setup();
  let v=await t.find('void-rules-later','void','F01');
  await t.start([v]);
  await t.tick();await t.round();
  await t.q("insert into bot_settings(key,value) values('closure_rules',$1) on conflict(key) do update set value=excluded.value",[JSON.stringify({finance_hq:false})]);
  await t.round([t.finance(v)]);
  assert.equal((await t.get(v.id)).status,'hq_review');
});

test('an HQ return sends invalid so the store can report again', async()=>{
  const t=await setup();
  let v=await t.find('void-return','void','F01');
  await t.start([v]);
  await t.tick();await t.round();
  const r1=t.finance(v);
  await t.round([r1]);
  v=await t.get(v.id);assert.equal(v.status,'hq_review');
  v=await t.respond(v,'hq_return','理由を詳しく');
  assert.equal(v.status,'correction');
  await t.round();
  assert.deepEqual((await t.receipts()).map(r=>r.body.result),['invalid']);
  const r2=t.finance(v,{report:'2 回目の説明'});
  await t.round([r2]);
  v=await t.get(v.id);
  assert.equal(v.status,'hq_review','the new report goes back to HQ');
  assert.equal((await t.receipts()).length,1,'the second report waits');
});

test('a returned report gets invalid even if another answer is approved before the next tick', async()=>{
  const t=await setup();
  let v=await t.find('void-superseded','void','F01');
  await t.start([v]);
  await t.tick();await t.round();
  const r1=t.finance(v);
  await t.round([r1]);
  v=await t.get(v.id);assert.equal(v.status,'hq_review');
  // Before FTM is called again: HQ returns it, the store answers on LINE, HQ approves that answer.
  v=await t.respond(v,'hq_return','理由を詳しく');
  v=await t.respond(v,'fixed','LINE の別の回答');
  assert.equal(v.status,'hq_review');
  v=await t.respond(v,'hq_approve','承認');
  assert.equal(v.status,'done');
  const sent=await t.round();
  assert.deepEqual((await t.receipts()).map(r=>[r.body.reportKey,r.body.result]),[[r1.key,'invalid']],'the FTM report did not lead to the close');
  assert.deepEqual(sent.body.events.map(e=>e.kind),['receipt','done'],'invalid goes before the case is sent as done');
});

// Codex 7678261305: a report that waited in FTM's response while the case changed must not change it.
const stale=async t=>(await t.receipts()).map(r=>[r.body.reportKey,r.body.result,r.body.reason]);
const ftmFixed=async(t,id)=>(await t.q("select count(*)::int n from bot_events where case_id=$1 and kind='case_fixed' and data->>'via'='ftm'",[id]))[0].n;

test('a late FTM report does not undo an HQ return made after it (Payment Void)', async()=>{
  const t=await setup();
  let v=await t.find('void-late','void','F01');
  await t.start([v]);
  await t.tick();await t.round();
  const old=t.finance(v,{report:'earlier answer'});
  await t.answer([old]); // FTM hands the report over in its answer; Funergy+ reads it on the next tick
  assert.equal(old.baseRevision,v.version);
  // Before that tick: another answer on LINE, and HQ returns it.
  v=await t.respond(v,'fixed','LINE の別の回答');
  assert.equal(v.status,'hq_review');
  v=await t.respond(v,'hq_return','please revise');
  const before=await t.get(v.id);
  await t.tick();
  const after=await t.get(v.id);
  assert.equal(after.status,'correction','still returned');
  assert.equal(after.payload.returned.note,'please revise','the return note stays');
  assert.deepEqual(after.due_date,before.due_date,'the deadline stays');
  assert.equal(after.payload.response.note,'LINE の別の回答','the old text is not taken');
  assert.equal(after.version,before.version,'the report changed nothing');
  assert.equal(await ftmFixed(t,v.id),0);
  assert.deepEqual(await stale(t),[[old.key,'invalid','stale_revision']]);
  // FTM is sent the receipt, then the current revision. A report on it is a valid answer to the return.
  const sent=await t.lastSent();
  assert.deepEqual(sent.body.events.map(e=>[e.kind,e.revision??null]),[['receipt',null],['case',after.version]]);
  const again=t.finance(v,{report:'new answer'});
  await t.round([again]);
  assert.equal(again.baseRevision,after.version);
  const now=await t.get(v.id);
  assert.equal(now.status,'hq_review','the new answer goes to HQ');
  assert.equal(now.payload.returned,undefined);
  assert.equal(now.payload.response.note,'new answer');
  assert.equal((await t.receipts()).length,1,'the new report waits for HQ');
});

test('a late FTM report does not move a case that new evidence reset (labor)', async()=>{
  const t=await setup();
  let c=await t.find('labor-late');
  await t.start([c]);
  await t.tick();await t.round();
  const old=t.report(c,{report:'earlier answer'});
  await t.answer([old]);
  // Before the next tick: answered on LINE (waiting for the Toast re-check), then new evidence resets it.
  c=await t.respond(c,'fixed','LINE で回答');
  assert.equal(c.status,'verify');
  await t.find('labor-late','labor','F05','b');
  const before=await t.get(c.id);
  assert.equal(before.status,'review');
  await t.tick();
  const after=await t.get(c.id);
  assert.equal(after.status,'review','not moved to verify by the old report');
  assert.equal(after.payload.response,undefined);
  assert.equal(after.version,before.version);
  assert.equal(await ftmFixed(t,c.id),0);
  assert.deepEqual(await stale(t),[[old.key,'invalid','stale_revision']]);
});

test('new evidence with the same state makes a new revision; the draft, the assignee and checks do not', async()=>{
  const t=await setup();
  let c=await t.find('same-state');
  let d=await t.find('same-state-other');
  await t.start([c,d]);
  await t.tick();await t.round();
  const first=(await t.get(c.id)).version;
  // The source changes while the case is still in review: the state (and status_version) stay the same.
  await t.find('same-state','labor','F05','b');
  const changed=await t.get(c.id);
  assert.equal(changed.status,'review');assert.equal(changed.status_version,c.status_version);
  const old=t.report(c);
  assert.equal((await t.round([old])).body.events.filter(e=>e.id===c.id&&e.kind==='case').map(e=>e.revision).join(),String(changed.version),'the new evidence is sent as a new revision');
  assert.equal(old.baseRevision,first);
  assert.equal((await t.get(c.id)).status,'review');
  assert.deepEqual(await stale(t),[[old.key,'invalid','stale_revision']]);
  await t.round([t.report(c)]);
  assert.equal((await t.get(c.id)).status,'verify','a report on the new revision is taken');
  // The LINE draft text, the assignee and a Toast check change the version but not what FTM was shown.
  const shownD=d.version;
  d=await t.write('draft',d,{draft:'下書き'});
  d=await t.write('assign',d,{assignee:'Someone'});
  await t.q('select bot_record_check($1,$2,$3,$4)',[d.id,d.version,gm,JSON.stringify({message:'ok'})]);
  assert.ok((await t.get(d.id)).version>shownD+2);
  assert.ok(!(await t.round()).body.events.some(e=>e.id===d.id),'no new revision for D');
  const rd=t.report(d);
  await t.round([rd]);
  assert.equal(rd.baseRevision,shownD);
  assert.equal((await t.get(d.id)).status,'verify','the report on the shown revision is taken');
});

test('a report without a usable baseRevision is held until FTM sends one; another revision is stale', async()=>{
  const t=await setup();
  let a=await t.find('rev-a');let b=await t.find('rev-b');let c=await t.find('rev-c');
  await t.start([a,b,c]);
  await t.tick();await t.round();
  const none=t.report(a,{baseRevision:undefined});
  const text=t.report(b,{baseRevision:String(b.version)});
  const other=t.report(c,{baseRevision:c.version+5});
  await t.round([none,text,other]);
  await t.round([none,text]);
  assert.equal((await t.get(a.id)).status,'review');assert.equal((await t.get(b.id)).status,'review');
  assert.deepEqual((await t.q("select case_id,reason,seen from ftm_support_int.rejected order by case_id")).map(r=>[r.case_id,r.reason,r.seen]),
    [[a.id,'revision_missing',2],[b.id,'revision_missing',2]].sort((x,y)=>x[0]<y[0]?-1:1),'held and counted, no receipt');
  assert.equal((await t.get(c.id)).status,'review');
  assert.deepEqual(await stale(t),[[other.key,'invalid','stale_revision']]);
  assert.equal((await t.q('select count(*)::int n from ftm_support_int.reports'))[0].n,0);
});

test('new evidence that reopens the case answers invalid', async()=>{
  const t=await setup();
  let c=await t.find('changed');
  await t.start([c]);
  await t.tick();await t.round();
  await t.round([t.report(c)]);
  assert.equal((await t.get(c.id)).status,'verify');
  c=await t.find('changed','labor','F05','b');
  assert.equal(c.status,'review');
  await t.round();
  assert.deepEqual((await t.receipts()).map(x=>x.body.result),['invalid']);
});

test('HQ asking the store again while the re-check waits answers invalid', async()=>{
  const t=await setup();
  let c=await t.find('ask-again');
  await t.start([c]);
  await t.tick();await t.round();
  await t.round([t.report(c)]);
  c=await t.get(c.id);assert.equal(c.status,'verify');
  c=await t.write('correction',c,{});
  assert.equal(c.status,'correction');
  await t.round();
  assert.deepEqual((await t.receipts()).map(x=>x.body.result),['invalid']);
});

test('closed, malformed, mistyped and unknown reports', async()=>{
  const t=await setup();
  let a=await t.find('closed-a');const b=await t.find('bad-b');const d=await t.find('typed-d');const e=await t.find('next-e');
  await t.start([a,b,d,e]);
  await t.tick();await t.round();
  a=await t.write('verified',a,{clean:true},null);
  assert.equal(a.status,'done');
  await t.round();
  const closed=t.report(a);
  const bad=t.report(b,{reportedRoom:'somewhere-else',storeRoom:null});
  const typed=t.report(d,{report:{text:'object, not a string'}});
  const unknown=t.report({id:uuid()});
  const noKey=t.report(e,{key:12345});
  const notObject='just a string';
  const good=t.report(e);
  await t.round([closed,bad,typed,unknown,noKey,notObject,good]);
  const rc=Object.fromEntries((await t.receipts()).map(r=>[r.body.reportKey,r.body.result]));
  assert.equal(rc[closed.key],'already_closed');
  assert.equal(rc[bad.key],'invalid','a malformed report is answered and does not stop the tick');
  assert.equal(rc[typed.key],'invalid','a report field that is not a JSON string is invalid');
  assert.equal((await t.get(d.id)).status,'review','the mistyped report did not move the case');
  assert.equal(rc[unknown.key],undefined,'a report for a case never sent gets no receipt');
  assert.equal((await t.get(b.id)).status,'review');
  assert.equal((await t.get(e.id)).status,'verify','the valid report after the bad ones is processed');
  const rej=await t.q('select reason,count(*)::int n from ftm_support_int.rejected group by reason order by reason');
  assert.deepEqual(rej,[{reason:'not_sent',n:1},{reason:'unidentifiable',n:2}]);
  // FTM presents the unmatched reports again: counted, not stored twice.
  await t.round([unknown,noKey,notObject]);
  assert.equal((await t.q('select count(*)::int n from ftm_support_int.rejected'))[0].n,3);
  assert.equal((await t.q('select sum(seen)::int n from ftm_support_int.rejected'))[0].n,6);
  assert.equal((await t.q("select count(*)::int n from ftm_support_int.rejected where report_key is not null and report_key !~ '^[0-9a-f-]{36}$'"))[0].n,0);
});

test('a failed request is not processed and is sent again', async()=>{
  const t=await setup();
  const c=await t.find('retry');
  await t.start([c]);
  await t.tick();
  await t.answer([],403,JSON.stringify({error:'forbidden'}));
  await t.tick();
  assert.ok((await t.outbox()).every(o=>!o.delivered_at),'nothing delivered after 403');
  assert.equal((await t.settings()).verified_at,null);
  assert.ok((await t.lastSent()).body.events.some(e=>e.id===c.id),'the event goes again');
});

test('more than 30 events go 30 at a time in the order made; late and repeated answers change nothing', async()=>{
  const t=await setup();
  const cs=[];
  for(let i=0;i<20;i++)cs.push(await t.find('batch-'+i));
  await t.start(cs);
  await t.tick();
  await t.answer([],503,JSON.stringify({error:'down'}));
  for(const c of cs)await t.write('correction',await t.get(c.id),{});
  await t.tick();
  const r2=await t.lastSent();
  const order=(await t.outbox()).map(o=>o.event_key);
  assert.equal(r2.body.events.length,30,'30 per request');
  assert.deepEqual(r2.body.events.map(e=>e.key),order.slice(0,30),'the oldest 30, in the order made');
  const rep=t.report(cs[0]);
  await t.answer([rep]);await t.tick();
  const r3=await t.lastSent();
  assert.deepEqual(r3.body.events.map(e=>e.key),(await t.outbox()).filter(o=>!o.delivered_at).map(o=>o.event_key),'the rest follow in order');
  assert.equal((await t.get(cs[0].id)).status,'verify');
  const v=(await t.get(cs[0].id)).version;
  // No answer for a minute: the same events go again in a new request.
  await t.q("update ftm_support_int.requests set sent_at=now()-interval '60 seconds'");
  await t.tick();
  const r4=await t.lastSent();
  assert.notEqual(r4.id,r3.id);
  assert.deepEqual(r4.body.events.map(e=>e.key),r3.body.events.map(e=>e.key));
  // The newer request is answered first, the older one late; both carry the same report again.
  await t.answer([rep]);await t.tick();
  await t.q('insert into net._http_response(id,status_code,content) values($1,200,$2)',
    [r3.id,JSON.stringify({accepted:r3.body.events.map(e=>e.key),reports:[rep]})]);
  await t.tick();
  assert.equal((await t.get(cs[0].id)).version,v,'the repeated report changed nothing');
  assert.equal((await t.q("select count(*)::int n from bot_events where kind='ftm_completion_received'"))[0].n,1);
  assert.equal((await t.receipts()).length,0);
  assert.ok((await t.outbox()).every(o=>o.delivered_at),'everything delivered once');
  assert.equal((await t.q('select count(*)::int n from ftm_support_int.requests where id=$1',[r3.id]))[0].n,0,'the late answer was taken and cleared');
});

test('trial: switching to other cases waits while anything is in flight', async()=>{
  const t=await setup();
  let a=await t.find('switch-a');const b=await t.find('switch-b');
  await t.start([a]);
  await t.tick();
  await t.answer([],403,JSON.stringify({error:'forbidden'}));
  // Codex's case: A only -> 403 -> B only. Refused while A's event is undelivered.
  await assert.rejects(()=>t.trial([b.id]),/trial_busy/);
  await assert.rejects(()=>t.trial(null),/trial_busy/);
  // Adding to the trial is always allowed.
  await t.trial([a.id,b.id]);
  await t.tick();await t.round();
  assert.ok((await t.outbox()).every(o=>o.delivered_at));
  // A is open in FTM: removing it still waits.
  await assert.rejects(()=>t.trial([b.id]),/trial_busy/);
  // A report waiting for its outcome also holds the switch.
  await t.round([t.report(a)]);
  a=await t.get(a.id);assert.equal(a.status,'verify');
  a=await t.write('verified',a,{clean:true,checked_at:new Date().toISOString()},null);
  assert.equal(a.status,'done');
  await assert.rejects(()=>t.trial([b.id]),/trial_busy/,'the done event and receipt are not delivered yet');
  await t.round();await t.round();
  assert.ok((await t.outbox()).every(o=>o.delivered_at));
  await t.trial([b.id]);
  assert.deepEqual((await t.settings()).case_ids,[b.id]);
});

test('scope is checked when sending and when reports arrive (defence if the list changes underneath)', async()=>{
  const t=await setup();
  let a=await t.find('scope-a');let b=await t.find('scope-b');
  await t.start([a,b]);
  await t.tick();await t.round();
  // A new version of A is queued while a poll is pending; the poll fails; the list is then changed
  // directly, past set_trial_cases (which would refuse).
  a=await t.write('correction',a,{});
  await t.tick();
  await t.answer([],503,JSON.stringify({error:'down'}));
  await t.q('update ftm_support_int.settings set case_ids=$1::uuid[]',[[b.id]]);
  await t.tick();
  assert.ok(!(await t.lastSent()).body.events.some(e=>e.id===a.id),'the out-of-scope event is held');
  const rep=t.report(a);
  await t.round([rep]);
  assert.equal((await t.get(a.id)).status,'correction','an out-of-scope report changes nothing');
  assert.equal((await t.receipts()).length,0);
  assert.deepEqual((await t.q("select reason from ftm_support_int.rejected"))[0],{reason:'out_of_scope'});
  // Back in scope: the same report (FTM presents it again) is checked. It was made on revision 1, before A
  // moved to correction, so it changes nothing and FTM is told to report again (Codex 7678261305).
  await t.q('update ftm_support_int.settings set case_ids=$1::uuid[]',[[a.id,b.id]]);
  assert.equal(rep.baseRevision,1);
  const sent=await t.round([rep]);
  assert.equal((await t.get(a.id)).status,'correction');
  assert.deepEqual((await t.receipts()).map(r=>[r.body.reportKey,r.body.result,r.body.reason]),[[rep.key,'invalid','stale_revision']]);
  // FTM now gets A's current revision; a report on it is processed.
  assert.ok(sent.body.events.some(e=>e.id===a.id&&e.kind==='case'&&e.revision===a.version));
  await t.round([t.report(a)]);
  assert.equal((await t.get(a.id)).status,'verify');
});

test('leaving the trial: waits for trial cases to close and sync; the full run starts then', async()=>{
  const t=await setup();
  let b=await t.find('leave-b');
  await t.start([b]);
  const during=await t.find('leave-during');
  await t.tick();await t.round();
  await assert.rejects(()=>t.trial(null),/trial_busy/,'B is open in FTM');
  b=await t.write('verified',b,{clean:true,checked_at:new Date().toISOString()},null);
  await t.round();
  assert.ok((await t.lastSent()).body.events.some(e=>e.id===b.id&&e.kind==='done'),'the trial case is sent as done');
  await t.round();
  const before=(await t.settings()).start_at;
  await t.trial(null);
  assert.ok((await t.settings()).start_at>before,'the full run starts when the trial is left');
  const after=await t.find('leave-after');
  await t.round();
  const ids=(await t.lastSent()).body.events.map(e=>e.id);
  assert.deepEqual(ids,[after.id],'only cases made after leaving the trial; not the trial case, not cases made during it');
  // A trial case is never sent in the full run, even if it changes.
  await t.find('leave-b','labor','F05','reopened');
  await t.round();await t.round();
  assert.ok(!(await t.outbox()).some(o=>o.body.id===b.id&&o.body.kind==='case'&&!o.delivered_at));
  assert.equal((await t.q("select count(*)::int n from ftm_support_int.outbox where body->>'id'=$1",[during.id]))[0].n,0);
});

test('a report on a case that left the scope after closing gets already_closed', async()=>{
  const t=await setup();
  let a=await t.find('left-a');const b=await t.find('left-b');
  await t.start([a,b]);
  await t.tick();await t.round();
  a=await t.write('verified',a,{clean:true,checked_at:new Date().toISOString()},null);
  await t.round();await t.round();
  await t.trial([b.id]);
  const late=t.report(a);
  await t.round([late]);
  assert.deepEqual((await t.receipts()).map(r=>[r.body.reportKey,r.body.result]),[[late.key,'already_closed']]);
  await t.round();
  assert.ok((await t.receipts()).every(r=>r.delivered_at),'the receipt goes out although the case is out of scope');
});

test('held reports settle by outcome: 100 waiting do not block a closed one', async()=>{
  const t=await setup();
  // Synthetic held rows (the trial is limited to 20 cases; the hold table is not).
  let c=await t.find('settle-done');
  await t.start([c]);
  await t.tick();await t.round();
  const waiting=[];
  for(let i=0;i<100;i++){
    const w=await t.find('settle-wait-'+i);
    await t.q("update bot_cases set status='verify',payload=payload||'{\"response\":{\"action\":\"fixed\"}}' where id=$1",[w.id]);
    waiting.push(w);
  }
  await t.q(`insert into ftm_support_int.reports(report_key,case_id,lane,code,received_at,response_mark)
    select gen_random_uuid()::text, c.id, 'labor', c.code, now()-interval '1 hour', ftm_support_int.response_mark(c.payload)
    from bot_cases c where c.source_key like 'settle-wait-%'`);
  const rep=t.report(c);
  await t.round([rep]);
  c=await t.get(c.id);
  c=await t.write('verified',c,{clean:true,checked_at:new Date().toISOString()},null);
  assert.equal(c.status,'done');
  await t.round();
  assert.deepEqual((await t.receipts()).map(r=>[r.body.reportKey,r.body.result]),[[rep.key,'done']]);
  assert.equal((await t.q('select count(*)::int n from ftm_support_int.reports where settled_at is null'))[0].n,100);
});

test('a report held by the installed version (no mark) follows the status alone', async()=>{
  const t=await setup();
  let c=await t.find('legacy-held');
  await t.start([c]);
  await t.tick();await t.round();
  const rep=t.report(c);
  await t.round([rep]);
  await t.q('update ftm_support_int.reports set response_mark=null');
  c=await t.write('verified',await t.get(c.id),{clean:true,checked_at:new Date().toISOString()},null);
  await t.round();
  assert.deepEqual((await t.receipts()).map(r=>[r.body.reportKey,r.body.result]),[[rep.key,'done']]);
});

test('no LINE lifecycle notice for trial cases or for changes made by an FTM report', async()=>{
  const t=await setup();
  await routes(t);
  // Outside the trial the existing LINE notice still happens.
  let outside=await t.find('notice-outside','unpaid');
  let u=await t.find('notice-trial','unpaid');
  await t.start([u]);
  await t.tick();await t.round();
  await t.round([t.finance(u)]);
  u=await t.get(u.id);assert.equal(u.status,'hq_review');
  u=await t.respond(u,'hq_approve','承認');
  assert.deepEqual((await notices(t,u.id)).map(n=>n.state),['skipped','skipped'],'hq_review and done notices are not sent');
  outside=await t.respond(outside,'fixed','LINE で回答');
  assert.equal(outside.status,'hq_review');
  assert.deepEqual((await notices(t,outside.id)).map(n=>n.state),['pending'],'other cases keep the LINE notice');
  // After the trial, a trial case that opens again is back in the LINE flow, with its notices.
  await t.round();await t.round();
  await t.trial(null);
  u=await t.find('notice-trial','unpaid','F05','new-evidence');
  assert.equal(u.status,'review');
  u=await t.respond(u,'fixed','LINE で回答');
  assert.equal((await notices(t,u.id)).at(-1).state,'pending');
  await t.round();
  assert.ok(!(await t.outbox()).some(o=>o.body.id===u.id&&!o.delivered_at),'and FTM is not sent the reopened trial case');
});

test('switched off, trial cases are back in the LINE flow', async()=>{
  const t=await setup();
  await routes(t);
  let u=await t.find('off-trial','unpaid');
  await t.trial([u.id]); // listed but not switched on yet
  u=await t.respond(u,'fixed','LINE で回答');
  assert.deepEqual((await notices(t,u.id)).map(n=>n.state),['pending']);
  await t.enable();
  u=await t.respond(u,'hq_return','もう一度');
  assert.equal((await notices(t,u.id)).at(-1).state,'skipped');
  await t.q('select ftm_support_int.set_enabled(false)');
  u=await t.respond(u,'fixed','LINE で再回答');
  assert.equal((await notices(t,u.id)).at(-1).state,'pending');
});

test('an FTM report outside a trial does not queue a LINE notice either', async()=>{
  const t=await setup();
  await routes(t);
  let a=await t.find('full-a');
  await t.start([a]);
  await t.tick();await t.round();
  a=await t.write('verified',a,{clean:true,checked_at:new Date().toISOString()},null);
  await t.round();await t.round();
  await t.trial(null);
  let u=await t.find('full-u','unpaid');
  await t.round();await t.round();
  await t.round([t.finance(u)]);
  u=await t.get(u.id);assert.equal(u.status,'hq_review');
  assert.deepEqual(await notices(t,u.id),[{state:'skipped',reason:'ftm_report'}]);
  u=await t.respond(u,'hq_approve','承認');
  assert.equal((await notices(t,u.id))[1].state,'pending','what HQ does in Funergy+ still follows the LINE rules (not decided for the full run)');
});

test('the read-only check finds every function by signature and the fixed bodies', async()=>{
  const ok=async t=>(await t.q(CHECK.split(/\n-- ON にしたあと/)[0]))[0];
  const t=await setup();
  const digest=(await t.q(`select md5(string_agg(p.oid::regprocedure::text||':'||md5(p.prosrc),',' order by p.oid::regprocedure::text)) d
     from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='ftm_support_int'`))[0].d;
  assert.ok(CHECK.includes(`'${digest}'`),`check 7 holds the digest of the two SQL files: ${digest}`);
  assert.deepEqual(await ok(t),{'1_関数がある':true,'2_止まっている':true,'3_予定なし':true,'4_外から見えない':true,'5_空':true,'6_鍵がある':true,'7_直した版':true,'8_仕掛けと列':true});
  await t.q('drop function ftm_support_int.set_trial_cases(uuid[])');
  const r=await ok(t);
  assert.equal(r['1_関数がある'],false,'a missing set_trial_cases is caught');
  // A complete_report that takes reports without the case revision is caught even next to the new one.
  const w=await setup();
  await w.q(`create function ftm_support_int.complete_report(text,text,text,text,uuid[],text,text,text,text) returns jsonb language sql as $$ select '{}'::jsonb $$`);
  assert.equal((await ok(w))['1_関数がある'],false,'the old form without the revision is caught');
  const u=await setup([BRIDGE]);
  const old=await ok(u);
  assert.equal(old['1_関数がある'],false,'the version without the fixes is caught');
  assert.equal(old['7_直した版'],false);assert.equal(old['8_仕掛けと列'],false);
});

test('the shared FTM copy closes the case on the report (why this version changes it)', async()=>{
  const t=await setup([ORIGINAL]);
  await t.enable();
  let c=await t.find('original');
  await t.tick();await t.round();
  await t.round([t.report(c)]);
  c=await t.get(c.id);
  assert.equal(c.status,'done','the original closes without a Toast re-check');
  assert.deepEqual((await t.receipts()).map(r=>r.body.result),['done']);
});

test('no access for browser roles', async()=>{
  const t=await setup();
  const rows=await t.q(`select r.rolname, has_schema_privilege(r.rolname,'ftm_support_int','usage') u,
    has_function_privilege(r.rolname,'ftm_support_int.tick()','execute') f,
    has_function_privilege(r.rolname,'ftm_support_int.hold_trial_notice()','execute') h
    from pg_roles r where r.rolname in ('anon','authenticated','service_role')`);
  for(const r of rows){assert.equal(r.u,false,r.rolname);assert.equal(r.f,false,r.rolname);assert.equal(r.h,false,r.rolname);}
});

test('removing the schema also removes the notice trigger; bot cases keep working', async()=>{
  const t=await setup();
  await routes(t);
  let u=await t.find('removed','unpaid');
  await t.start([u]);
  await t.q('select ftm_support_int.set_enabled(false)');
  await t.q('drop schema ftm_support_int cascade');
  assert.equal((await t.q("select count(*)::int n from pg_trigger where tgname='ftm_trial_notice_hold'"))[0].n,0);
  u=await t.respond(u,'fixed','LINE で回答');
  assert.deepEqual((await notices(t,u.id)).map(n=>n.state),['pending']);
});
