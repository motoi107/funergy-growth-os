// UI案118 FTM連携管理（v1270）：supabase/migrations/20270105090000_ftm_link.sql
// 合成データだけ。pg_net・Vault・auth.uid() は PGlite の中の代わり。FTM は「最後の要求に答える」偽物。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {PGlite} from './runtime/node_modules/@electric-sql/pglite/dist/index.js';

const read=f=>fs.readFileSync(new URL('../'+f,import.meta.url),'utf8');
const SQL=read('supabase/migrations/20270105090000_ftm_link.sql');
const GM='00000000-0000-4000-8000-0000000000a1', OFFICE='00000000-0000-4000-8000-0000000000a2', STRANGER='00000000-0000-4000-8000-0000000000a3';
const iso=(minAgo=0)=>new Date(Date.now()-minAgo*60000).toISOString();

async function setup(){
  const db=new PGlite();
  const q=async(s,p=[])=>(await db.query(s,p)).rows;
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
    create schema auth;create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
    create table public.employees(id text primary key,name text not null,emp_code text,role text,perms text,title text,store text,support jsonb default '[]'::jsonb,
      status text default '在籍',emp_type text,email text,phone text,data jsonb not null default '{}'::jsonb,created_at timestamptz not null default now(),updated_at timestamptz not null default now());
    -- 本番の「止めた ID は入れさせない」見張りの代わり（BEFORE で null を返す）
    create function public.refuse_ins() returns trigger language plpgsql as $$ begin if NEW.name='Refused Person' then return null; end if; return NEW; end $$;
    create trigger refuse_ins before insert on public.employees for each row execute function public.refuse_ins();
    create function public.emp_blocked_of(p_status text, d jsonb) returns boolean language sql immutable as $$ select coalesce(nullif(d->>'status',''),p_status)='退職' or coalesce((d->>'osDisabled')::boolean,false) $$;
    create table public.stores(id text primary key,name text not null,active boolean default true,data jsonb not null default '{}'::jsonb);
    insert into public.stores values('F01','Synthetic ToriTon',true,'{}'),('F02','Synthetic Tenkichi',true,'{}');
    create table public.app_state(key text primary key,value jsonb,updated_at timestamptz not null default now());
    create table public.manager_auth(user_id uuid primary key,emp_id text,role text,created_at timestamptz default now());
    create table public.wr_requests(id uuid primary key default gen_random_uuid(),kind text not null,status text not null,store_id text not null,requester_emp text,
      approved_at timestamptz,checked_at timestamptz,paid_at timestamptz,submitted_at timestamptz not null default now(),updated_at timestamptz not null default now());
    create table public.wr_ftm(ftm_id text primary key,kind text not null,wr_id uuid,state text not null default 'received');
    create table public.invoice_ftm_receipts(evidence_id text primary key,emp_id text not null,store_id text not null,state text not null default 'received',
      drive_id text,file_id uuid,last_error text,created_at timestamptz not null default now(),updated_at timestamptz not null default now());
    create schema ftm_benefits_private;create table ftm_benefits_private.inbox(ticket text primary key,rev bigint not null default 1,employee text not null,kind text not null,state text not null,changed_ms bigint not null);
    create table ftm_benefits_private.receipts(request_id text primary key);
    create schema net;create table net.sent(id bigserial primary key,url text,headers jsonb,body jsonb);
    create table net._http_response(id bigint primary key,status_code int,content text,error_msg text,timed_out boolean,created timestamptz default now());
    create function net.http_post(url text,body jsonb default '{}'::jsonb,params jsonb default '{}'::jsonb,headers jsonb default '{}'::jsonb,timeout_milliseconds int default 5000)
      returns bigint language sql as $$ insert into net.sent(url,headers,body) values(url,headers,body) returning id $$;
    create schema vault;create table vault.decrypted_secrets(name text,decrypted_secret text);
    insert into vault.decrypted_secrets values('ftm_master_sync_v1','synthetic-master-key');
    insert into public.employees(id,name,role,store,status,data,created_at) values
      ('e100','Sample Existing','crew','F01','在籍','{"id":"e100","name":"Sample Existing","status":"在籍","store":"F01"}',now()-interval '30 days'),
      ('e101','Sample Leave','crew','F02','休職','{"id":"e101","name":"Sample Leave","status":"休職","store":"F02"}',now()-interval '30 days'),
      ('e102','Sample Gone','crew','F01','退職','{"id":"e102","name":"Sample Gone","status":"退職","store":"F01"}',now()-interval '30 days'),
      ('e900','Sample Manager','gm','F01','在籍','{"id":"e900","name":"Sample Manager","status":"在籍","store":"F01"}',now()-interval '300 days'),
      ('e901','Sample Office','office','F01','在籍','{"id":"e901","name":"Sample Office","status":"在籍","store":"F01"}',now()-interval '300 days'),
      ('tst_1','Test Row','crew','F01','在籍','{"id":"tst_1","name":"Test Row","status":"在籍"}',now()-interval '30 days');
    insert into public.manager_auth values('${GM}','e900','gm'),('${OFFICE}','e901','office');`);
  await db.exec(SQL);
  const tick=async(force=false)=>(await q('select ftm_link.tick($1) v',[force]))[0].v;
  const last=async()=>(await q('select * from net.sent order by id desc limit 1'))[0];
  const answer=async(body,status=200)=>{const r=await last();await q('insert into net._http_response(id,status_code,content) values($1,$2,$3)',[r.id,status,typeof body==='string'?body:JSON.stringify(body)]);return r;};
  // 1 回の往復：送る → FTM が答える → 読む
  const round=async(body,status=200)=>{await tick(true);const r=await answer(body,status);await tick();return r;};
  const as=async(uid,sql,p=[])=>{await db.exec(`set test.uid='${uid}'`);await db.exec('set role authenticated');try{return await q(sql,p);}finally{await db.exec('reset role');await db.exec(`set test.uid=''`);}};
  const view=()=>as(GM,'select public.ftm_link_view() v').then(r=>r[0].v);
  const acc=async k=>(await q('select * from ftm_link.accounts where ftm_user=$1',[k]))[0];
  const emp=async id=>(await q('select * from public.employees where id=$1',[id]))[0];
  const notes=async()=>{const r=(await q(`select value from public.app_state where key='notifications'`))[0];return r?r.value:[];};
  return {db,q,tick,last,answer,round,as,view,acc,emp,notes};
}
const reg=(o={})=>({ftmUserId:'u1',inviteId:'i1',state:'registered',storeId:'F01',name:'Sample Newcomer',inviterName:'Sample Lead',invitedAt:iso(120),registeredAt:iso(5),...o});
const sync=(accounts,extra={})=>({v:1,snapshotAt:iso(),complete:true,accounts,requests:[],...extra});

test('FTM がまだ答えない（404）あいだは何も書かず「確認不能」・知らせない', async()=>{
  const t=await setup();
  const r=await t.round({error:'not found'},404);
  assert.equal(r.url,'https://ftm-crew.m-kubota1984.chatgpt.site/api/plus/link/sync');
  assert.equal(r.headers.Authorization,'Bearer synthetic-master-key');
  assert.deepEqual(r.body.returns,[]);
  const run=(await t.q('select * from ftm_link.runs order by id desc limit 1'))[0];
  assert.equal(run.ok,false); assert.equal(run.error,'ftm_not_ready');
  const v=await t.view();
  assert.equal(v.link.fresh,false);
  for(const p of v.link.people) assert.equal(p.link,'unknown');   // 未連携とは数えない
  assert.ok(!v.link.people.some(p=>p.empId==='tst_1'));           // 試しの行は出さない
  assert.deepEqual(await t.notes(),[]);
  assert.equal((await t.q('select count(*)::int n from ftm_link.alerts'))[0].n,0);
});

test('新入社員：登録 → 検知 → マスター（crew・在籍・招待の店・給与などなし）→ ID を返す → 同じ ID の保存で連携完了', async()=>{
  const t=await setup();
  await t.round(sync([reg()]));
  const a=await t.acc('u1');
  assert.equal(a.state,'returned'); assert.equal(a.created_emp,true); assert.ok(a.emp_id.startsWith('e'));
  const e=await t.emp(a.emp_id);
  assert.equal(e.role,'crew'); assert.equal(e.status,'在籍'); assert.equal(e.store,'F01'); assert.equal(e.perms,'crew'); assert.equal(e.title,'');
  for(const k of ['wage','monthlySalary','hireDate','coef','grade','email']) assert.ok(!(k in e.data)||e.data[k]==='', k);
  assert.equal(e.data.via,'ftm');
  // 次の要求で ID を返す
  await t.tick(true);
  const sent=await t.last();
  assert.deepEqual(sent.body.returns,[{ftmUserId:'u1',inviteId:'i1',empId:a.emp_id,created:true}]);
  // FTM が別の ID を保存したと言うあいだは完了にしない（下の別の試験）。ここでは同じ ID
  await t.answer(sync([{...reg(),state:'linked',empId:a.emp_id,linkedAt:iso(1)}],{results:[{ftmUserId:'u1',empId:a.emp_id,saved:true,linkedAt:iso(1)}]}));
  await t.tick();
  assert.equal((await t.acc('u1')).state,'linked');
  // 同じ答えをもう一度：社員は 1 人のまま
  await t.round(sync([{...reg(),state:'linked',empId:a.emp_id}]));
  assert.equal((await t.q(`select count(*)::int n from public.employees where name='Sample Newcomer'`))[0].n,1);
  const v=await t.view();
  const p=v.link.people.find(x=>x.empId===a.emp_id);
  assert.equal(p.link,'linked'); assert.ok(p.registeredAt&&p.detectedAt&&p.masterAt&&p.returnedAt&&p.linkedAt);
  const h=await t.as(GM,'select public.ftm_link_history($1) v',[a.emp_id]);
  assert.deepEqual(h[0].v.map(x=>x.what).reverse(),['master_created','linked']);
});

test('ID を返しても FTM の保存の答えが無いあいだは「紐付け待ち」・送り直す・保存の失敗も完了にしない', async()=>{
  const t=await setup();
  await t.round(sync([reg()]));
  const a=await t.acc('u1');
  await t.round(sync([reg()],{results:[{ftmUserId:'u1',empId:a.emp_id,saved:false,error:'busy'}]}));
  let b=await t.acc('u1'); assert.equal(b.state,'returned'); assert.equal(b.error,'busy');
  await t.q(`update ftm_link.accounts set next_try=now()-interval '1 minute'`);
  await t.tick(true); assert.equal((await t.last()).body.returns.length,1);     // 送り直す（同じ ID）
  assert.equal((await t.last()).body.returns[0].empId,a.emp_id);
});

test('FTM が別の ID を保存した：要確認（連携完了にしない）', async()=>{
  const t=await setup();
  await t.round(sync([reg()]));
  await t.round(sync([reg()],{results:[{ftmUserId:'u1',empId:'e100',saved:true}]}));
  const a=await t.acc('u1'); assert.equal(a.state,'review'); assert.equal(a.review,'link_mismatch');
});

test('名前だけでは結ばない：同じ名前の在籍者 → 要確認 → GM が選ぶ／新規を確定', async()=>{
  const t=await setup();
  await t.round(sync([reg({name:'Sample Existing'}),reg({ftmUserId:'u2',inviteId:'i2',name:'sample  gone'})]));
  assert.equal((await t.acc('u1')).review,'same_name_active');
  assert.equal((await t.acc('u2')).review,'same_name_resigned');
  assert.equal((await t.q(`select count(*)::int n from public.employees`))[0].n,6);   // 増えていない
  // 経理は決められない
  await assert.rejects(t.as(OFFICE,`select public.ftm_link_resolve('u1','link','e100')`),/ftm_link_forbidden/);
  // 退職の人には結べない
  await assert.rejects(t.as(GM,`select public.ftm_link_resolve('u1','link','e102')`),/ftm_link_bad_emp/);
  await t.as(GM,`select public.ftm_link_resolve('u1','link','e100')`);
  const a=await t.acc('u1'); assert.equal(a.state,'returned'); assert.equal(a.emp_id,'e100');
  // ほかの人がもう結んだ社員は選べない
  await assert.rejects(t.as(GM,`select public.ftm_link_resolve('u2','link','e100')`),/ftm_link_emp_taken/);
  const r=await t.as(GM,`select public.ftm_link_resolve('u2','new') v`);
  assert.equal(r[0].v.status,'id_issued'); assert.equal(r[0].v.created,true);
  assert.equal((await t.emp(r[0].v.empId)).role,'crew');
});

test('招待に社員 ID（今いる社員・復職）：その人に結ぶ・新しく作らない。退職者なら要確認', async()=>{
  const t=await setup();
  await t.round(sync([reg({inviteEmpId:'e101',name:'Whatever'}),reg({ftmUserId:'u3',inviteId:'i3',inviteEmpId:'e102'})]));
  const a=await t.acc('u1'); assert.equal(a.state,'returned'); assert.equal(a.emp_id,'e101'); assert.equal(a.created_emp,false);
  assert.equal((await t.acc('u3')).review,'invite_emp_resigned');
  assert.equal((await t.q(`select count(*)::int n from public.employees`))[0].n,6);
});

test('自動登録 OFF・店の無い招待・マスターが断った：要確認で止める', async()=>{
  const t=await setup();
  await t.as(GM,`select public.ftm_link_settings_save(false,true,7)`);
  await t.round(sync([reg(),reg({ftmUserId:'u4',inviteId:'i4',storeId:'ZZ'}),reg({ftmUserId:'u5',inviteId:'i5',storeId:null})]));
  assert.equal((await t.acc('u1')).review,'auto_off');
  assert.equal((await t.acc('u4')).review,'unknown_store');
  assert.equal((await t.acc('u5')).review,'missing_required');
  await t.as(GM,`select public.ftm_link_settings_save(true,true,7)`);
  await t.round(sync([reg({ftmUserId:'u6',inviteId:'i6',name:'Refused Person'})]));
  assert.equal((await t.acc('u6')).review,'master_refused');
});

test('招待だけの人は招待 ID で覚え、登録したら同じ行に付け替える', async()=>{
  const t=await setup();
  await t.round(sync([{inviteId:'i7',state:'invited',storeId:'F02',name:'Sample Invitee',inviterName:'Sample Lead',invitedAt:iso(60*24*10),expiresAt:iso(60*24*3)}]));
  assert.equal((await t.acc('invite:i7')).state,'invited');
  let v=await t.view();
  const fo=v.link.ftmOnly.find(x=>x.key==='invite:i7'); assert.equal(fo.overdue,true);
  await t.round(sync([reg({ftmUserId:'u7',inviteId:'i7',storeId:'F02',name:'Sample Invitee'})]));
  assert.equal(await t.acc('invite:i7'),undefined);
  const a=await t.acc('u7'); assert.equal(a.state,'returned'); assert.ok(a.invited_at);
});

test('前から FTM で結ばれている人は取り込む・名簿から消えたら連携解除', async()=>{
  const t=await setup();
  await t.round(sync([{ftmUserId:'u8',state:'linked',empId:'e100',linkedAt:iso(60*24*40)}]));
  assert.equal((await t.acc('u8')).state,'linked');
  let v=await t.view(); assert.equal(v.link.people.find(p=>p.empId==='e100').link,'linked');
  assert.equal(v.link.people.find(p=>p.empId==='e101').link,'not_invited');
  await t.round(sync([]));
  assert.equal((await t.acc('u8')).state,'unlinked');
  v=await t.view(); assert.equal(v.link.people.find(p=>p.empId==='e100').link,'unlinked');
});

test('形の合わない答え（金額・理由・知らない状態）は何も書かない', async()=>{
  const t=await setup();
  for(const bad of [
    sync([reg()],{requests:[{ftmId:'r1',kind:'gas',amountCents:1200}]}),
    sync([reg()],{requests:[{ftmId:'r1',kind:'leave',reason:'x'}]}),
    sync([reg({state:'weird'})]),
    {v:2,complete:true,accounts:[]},
    'not json'
  ]){
    await t.round(bad);
    const run=(await t.q('select * from ftm_link.runs order by id desc limit 1'))[0];
    assert.equal(run.ok,false); assert.match(run.error,typeof bad==='string'?/bad_answer: invalid input syntax/:/bad_answer: ftm_link_bad_sync/);
  }
  assert.equal((await t.q('select count(*)::int n from ftm_link.accounts'))[0].n,0);
  assert.equal((await t.q('select count(*)::int n from public.employees'))[0].n,6);
});

test('申請 4 種：FTM にあって＋に無いものは「＋未着」・支払済みは支払の記録だけ・同じ証憑は dup・申請に回したガソリン代は 1 つ', async()=>{
  const t=await setup();
  const w=(await t.q(`insert into public.wr_requests(kind,status,store_id,requester_emp,approved_at,checked_at) values('reimburse','checked','F01','e100',now(),now()) returning id`))[0].id;
  await t.q(`insert into public.wr_ftm values('r-reim','reimburse',$1,'received')`,[w]);
  await t.q(`insert into public.invoice_ftm_receipts(evidence_id,emp_id,store_id) values('ev1','e100','F01')`);
  const g=(await t.q(`insert into public.wr_requests(kind,status,store_id,requester_emp) values('mileage','pending','F01','e100') returning id`))[0].id;
  await t.q(`insert into public.wr_ftm values('r-gas','mileage',$1,'received')`,[g]);
  await t.q(`insert into ftm_benefits_private.inbox values('r-gas',1,'e100','gas','forwarded',${Date.now()})`);
  await t.round(sync([],{requests:[
    {ftmId:'r-reim',kind:'reimburse',empId:'e100',storeId:'F01',submittedAt:iso(600),state:'approved',evidenceIds:['ev1']},
    {ftmId:'r-miss',kind:'gas',empId:'e100',storeId:'F01',submittedAt:iso(60),state:'submitted'},
    {ftmId:'ev1',kind:'receipt',empId:'e100',storeId:'F01',submittedAt:iso(600),state:'submitted'}
  ]}));
  const v=await t.view(), it=v.requests.items;
  const reim=it.find(x=>x.ftmId==='r-reim'); assert.equal(reim.sys,'synced'); assert.equal(reim.steps.paid,false); assert.equal(reim.steps.checked,true); assert.equal(reim.dup,true);
  assert.equal(it.find(x=>x.ftmId==='r-miss').sys,'missing');
  assert.equal(it.filter(x=>x.ftmId==='r-gas').length,1);
  assert.equal(it.find(x=>x.ftmId==='ev1').dup,true);
  assert.ok(!JSON.stringify(v.requests).match(/amount|reason/i));
});

test('GM への知らせ：件数と店だけ・同じ未解決は 1 回・解消して再発したら新しく・休職と退職は知らせない', async()=>{
  const t=await setup();
  await t.round(sync([reg({name:'Sample Existing'})],{requests:[{ftmId:'r-miss',kind:'gas',empId:'e100',storeId:'F01',submittedAt:iso(60),state:'submitted'}]}));
  let n=await t.notes(); assert.equal(n.length,1);
  assert.deepEqual(n[0].toRoles,['gm']); assert.equal(n[0].page,'hiring'); assert.equal(n[0].ftmTab,'alert');
  assert.ok(!/Sample|\$|証憑|理由/.test(n[0].title+n[0].text), n[0].title+n[0].text);
  const keys=(await t.q('select key from ftm_link.alerts where resolved_at is null order by key')).map(r=>r.key);
  assert.ok(keys.includes('p:e100:not_invited')); assert.ok(keys.includes('f:u1:review')); assert.ok(keys.includes('q:r-miss'));
  assert.ok(!keys.some(k=>k.includes('e101')||k.includes('e102')));   // 休職・退職
  await t.round(sync([reg({name:'Sample Existing'})],{requests:[{ftmId:'r-miss',kind:'gas',empId:'e100',storeId:'F01',submittedAt:iso(60),state:'submitted'}]}));
  assert.equal((await t.notes()).length,1);                           // 同じ未解決は送らない
  await t.round(sync([reg({name:'Sample Existing'}),{ftmUserId:'u8',state:'linked',empId:'e100'}],{requests:[]}));
  assert.ok((await t.q(`select resolved_at from ftm_link.alerts where key='p:e100:not_invited'`))[0].resolved_at);
  await t.round(sync([reg({name:'Sample Existing'})],{requests:[]}));   // e100 が外れた：また未連携
  assert.equal((await t.notes()).length,2);
});

test('権限：表は読めない・画面は CEO・GM・経理・事務Crew（メール）・決めるのと設定は CEO・GM', async()=>{
  const t=await setup();
  await assert.rejects(t.as(GM,'select * from ftm_link.accounts'),/permission denied/);
  await assert.rejects(t.as(STRANGER,'select public.ftm_link_view()'),/ftm_link_forbidden/);
  await t.as(OFFICE,'select public.ftm_link_view()');
  await assert.rejects(t.as(OFFICE,'select public.ftm_link_settings_save(true,false,7)'),/ftm_link_forbidden/);
  await t.db.exec('set role anon');
  await assert.rejects(t.q('select public.ftm_link_view()'),/permission denied/);
  await t.db.exec('reset role');
  // 退職にした GM は使えない
  await t.q(`update public.employees set status='退職', data=data||'{"status":"退職"}' where id='e900'`);
  await assert.rejects(t.as(GM,'select public.ftm_link_view()'),/ftm_link_forbidden/);
});

test('今すぐ照合：送って、2 回目で答えを読む。答え待ちのあいだは重ねて送らない', async()=>{
  const t=await setup();
  const r1=await t.as(OFFICE,'select public.ftm_link_sync_now() v'); assert.equal(r1[0].v.sent,true);
  const r2=await t.as(OFFICE,'select public.ftm_link_sync_now() v'); assert.equal(r2[0].v.sent,false);
  await t.answer(sync([reg()]));
  const r3=await t.as(OFFICE,'select public.ftm_link_sync_now(true) v'); assert.equal(r3[0].v.read,1); assert.equal(r3[0].v.sent,false);
  assert.equal((await t.acc('u1')).state,'returned');
});

test('答えが 10 分来ない要求は失敗として閉じ、次を送る。鍵が無ければ送らない', async()=>{
  const t=await setup();
  await t.tick(true);
  await t.q(`update ftm_link.http set sent_at=now()-interval '11 minutes'`);
  const r=await t.tick();
  assert.equal(r.sent,true);
  assert.equal((await t.q(`select error from ftm_link.runs order by id desc limit 1`))[0].error,'no_answer');
  await t.q(`delete from vault.decrypted_secrets`); await t.q(`update ftm_link.http set state='ok'`); await t.q(`update ftm_link.http set sent_at=now()-interval '2 minutes'`);
  const r2=await t.tick(true); assert.equal(r2.sent,false);
  assert.equal((await t.q(`select error from ftm_link.runs order by id desc limit 1`))[0].error,'no_key');
});
