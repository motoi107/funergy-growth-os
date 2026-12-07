import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from './runtime/node_modules/@electric-sql/pglite/dist/index.js';
import {createHandler} from '../supabase/functions/ftm-benefits/handler.mjs';

const migration=readFileSync(new URL('../supabase/migrations/20261227110000_ftm_benefits.sql',import.meta.url),'utf8');
const employeeId='fixture-a';
const day=(date,type='pto',units=1)=>({date,type,units});
const envelope=(id,days)=>({operation:'recordApproval',employeeId,requestId:id,approvedAt:'2026-12-01T10:00:00Z',days});
async function fixture() {
  const db=new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('fixture.uid',true),'')::uuid $$;
    create table employees(id text primary key,name text,title text,role text,status text,data jsonb);
    create table wr_people(emp_id text primary key,name text,grade integer);
    create table employee_field_log(emp_id text,field text,old_value jsonb,new_value jsonb);
    create table app_state(key text primary key,value jsonb);
    create table career_settings(emp_id text,starts date,ends date,system text,grade text,status text default 'active',needs_check bool default false);
    create table career_settings_migrated(emp_id text primary key);
    create table csq4_assign(emp_id text,period text,system text,grade text);
    create table manager_auth(user_id uuid,emp_id text,role text);
    create function wr_emp_out(e employees) returns boolean language sql immutable as $$ select e.status='退職' or coalesce(e.data->>'osDisabled','')='true' $$;
    create function wr_grade(title text,r text) returns int language sql immutable as $$ select case when title='General Manager' or r='gm' then 6 when title='Store Leader' or r='sl' then 3 else 1 end $$;
    insert into employees values ('fixture-a','Fixture A','Store Leader','sl','在籍','{}'),('fixture-b','Fixture B','Crew','crew','在籍','{}');
    insert into wr_people select id,name,case when role='sl' then 3 else 1 end from employees;
    insert into manager_auth values ('12547124-a32a-4679-9238-b93a613e159f','fixture-a','gm');`);
  await db.exec(migration);
  return db;
}
const op=async(db,body)=>(await db.query('select public.ftm_benefits_op($1::jsonb) result',[JSON.stringify(body)])).rows[0].result;
const balance=(db,id=employeeId,year=2026)=>op(db,{operation:'balance',employeeId:id,year});
const write=async(db,key,value)=>db.query('insert into app_state values($1,$2::jsonb) on conflict(key) do update set value=excluded.value',[key,JSON.stringify(value)]);
const vac=(id,start,end,status,extra={})=>({id,employee:'Fixture A',startDate:start,endDate:end,status,type:'有給休暇',...extra});
test('per-person balances match source merges, tombstones, pending, adjustments, manual use, grade history',async()=>{
  const db=await fixture();
  try {
    await write(db,'my_vacations',[vac('old','2026-03-01','2026-03-02','承認'),vac('deleted','2026-04-01','2026-04-01','承認'),
      vac('changed','2026-04-02','2026-04-02','申請中'),vac('other','2026-09-01','2026-09-08','承認',{employee:'Fixture B'})]);
    await write(db,'spl_my_vacations_Fixture A',[vac('deleted','2026-04-01','2026-04-01','承認',{_deleted:true}),
      vac('changed','2026-04-02','2026-04-02','申請中',{breakdown:{'有給休暇':0.5}})]);
    await write(db,'benefit_adjust',{'2026':{'Fixture A':{paid:20}}});
    await write(db,'spl_benefit_adjust_2026',{__st:1,v:{'Fixture A':{paid:2}}});
    await write(db,'benefit_manual',{'2026':{'Fixture A':{paid:{d:0.5,memo:'private'}}}});
    const ans=await balance(db); assert.equal(ans.balances.length,7);
    assert.deepEqual(ans.balances.find(x=>x.key==='paid'),{key:'paid',granted:7,used:2.5,pending:0.5,remaining:4.5});
    assert.equal(JSON.stringify(ans).includes('private'),false);
    assert.deepEqual((await balance(db,'fixture-b')).balances,[{key:'paid',granted:0,used:8,pending:0,remaining:-8}]);
    await write(db,'grade_hist',{'fixture-a':{recs:[{d:'2026-10-31',g:'G3',from:'G2',start:false}]}});
    await assert.rejects(op(db,{operation:'validate',employeeId,days:[day('2026-10-31')]}),/ineligible/);
    assert.equal((await op(db,{operation:'validate',employeeId,days:[day('2026-11-01')]})).valid,true);
  } finally {await db.close();}
});
test('atomic per-day approval, idempotent receipts, year, duplicates and bidirectional adjacency',async()=>{
  const db=await fixture();
  try {
    const a=envelope('a'.repeat(64),[day('2026-12-30','regular_off'),day('2026-12-31','sick',0.5),day('2027-01-01','pto')]);
    await op(db,a); assert.deepEqual(await op(db,{...a,days:[...a.days].reverse()}),{recorded:true,requestId:a.requestId,employeeId});
    assert.equal((await balance(db)).balances.find(x=>x.key==='sick').used,0.5);
    assert.equal((await balance(db,employeeId,2027)).balances.find(x=>x.key==='paid').used,1);
    await assert.rejects(op(db,{...a,approvedAt:'2026-12-01T10:00:01Z'}),/request_conflict/);
    await assert.rejects(op(db,envelope('clash',[day('2027-01-10'),day('2026-12-31','sick')])),/date_conflict/);
    assert.equal((await db.query('select count(*)::int n from ftm_benefits_private.days')).rows[0].n,3);
    await assert.rejects(op(db,envelope('ph',[day('2027-01-02','holiday')])),/paid_holiday_conflict/);
    await assert.rejects(write(db,'spl_my_vacations_Fixture A',[vac('legacy','2027-01-02','2027-01-02','申請中',{type:'祝日休暇'})]),/date_conflict/);
    await write(db,'my_vacations',[vac('legacy','2027-04-14','2027-04-16','申請中')]);
    await assert.rejects(op(db,envelope('direct',[day('2027-04-15','regular_off')])),/date_conflict/);
    await assert.rejects(op(db,envelope('ph2',[day('2027-04-17','holiday')])),/paid_holiday_conflict/);
  } finally {await db.close();}
});
test('stable IDs and privileged read endpoints, no name-only matches or private raw rows',async()=>{
  const db=await fixture();
  try {
    await assert.rejects(balance(db,'Fixture A'),/identity_unavailable/);
    await write(db,'grade_hist',{});
    await db.exec("insert into employee_field_log values ('fixture-a','name','\"Old\"','\"Fixture A\"')");
    await assert.rejects(balance(db),/identity_unavailable/);
    await db.exec("delete from employee_field_log; update employees set name='Fixture A' where id='fixture-b'");
    await assert.rejects(balance(db),/identity_unavailable/);
    await db.exec("update employees set name='Fixture B' where id='fixture-b'");
    await op(db,envelope('approved',[day('2026-12-15','sick',0.5)]));
    await db.exec('set role authenticated');
    await assert.rejects(db.query('select * from public.ftm_benefits_hr_year(2026)'),/insufficient_privilege|insufficient privilege/i);
    await assert.rejects(db.query("select * from ftm_benefits_private.days"),/permission denied/);
    await assert.rejects(op(db,envelope('forged',[day('2026-12-20')])),/permission denied/);
    await assert.rejects(db.query("select public.wr_ftm_benefits_self('{}')"),/permission denied/);
    await db.exec("set fixture.uid='12547124-a32a-4679-9238-b93a613e159f'");
    assert.equal(Number((await db.query("select used from public.ftm_benefits_hr_year(2026) where kind='sick'")).rows[0].used),0.5);
    const self=(await db.query('select public.ftm_benefits_manager_self(2026) r')).rows[0].r;
    assert.equal(self.balances.find(x=>x.key==='sick').used,0.5);
    await db.exec("reset role; update employees set status='退職' where id='fixture-a'");
    await assert.rejects(balance(db),/identity_unavailable/);
  } finally {await db.close();}
});
test('bridge rejects wrong credential before RPC, bounds input, and filters upstream errors',async()=>{
  const token='fixture-only-'.repeat(4); let calls=0;
  const handler=createHandler({token,rpc:async()=>{calls++;return Response.json({code:'P0001',message:'identity_unavailable',details:'private'},{status:400});}});
  const req=(auth,body)=>new Request('https://fixture.invalid',{method:'POST',headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await handler(req('wrong',{operation:'balance'}))).status,401);
  assert.equal((await handler(req(token,{operation:'balance',long:'x'.repeat(66000)}))).status,400);
  assert.equal(calls,0);
  const r=await handler(req(token,{operation:'balance'}));assert.equal(r.status,409);assert.deepEqual(await r.json(),{error:'identity_unavailable'});
});
test('Plus form updates the signed-in balance on year change without losing entered values',async()=>{
  const vm=await import('node:vm');
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const snippet=html.slice(html.indexOf('function ftmVacationHints(){'),html.indexOf('var _hrYear ='));
  const label={textContent:''}, input={previousElementSibling:{querySelector:()=>label},value:'0.5'};
  let change, respond;
  const start={value:'2026-12-30',isConnected:true,addEventListener:(_,cb)=>{change=cb;}};
  const win={_hwSession:'signed-fixture',wrAPI:async({year})=>new Promise(r=>{respond=()=>r({year,eligible:true,balances:[{key:'paid',remaining:year===2027?3:4.5}]});})};
  const scope={window:win,document:{getElementById:id=>id==='v-start'?start:input},BENEFITS:[{key:'paid',type:'有給休暇'}],t:j=>j};
  vm.runInNewContext(snippet,scope);scope.ftmVacationHints();
  assert.match(label.textContent,/確認中/);
  const tick=()=>new Promise(r=>setImmediate(r));
  await tick();respond();await tick();assert.equal(label.textContent,'残4.5日');
  start.value='2027-01-01';change();await tick();respond();await tick();assert.equal(label.textContent,'残3日');
  assert.equal(input.value,'0.5');
  win.wrAPI=()=>Promise.reject(new Error('offline'));start.value='2028-04-01';change();await tick();assert.match(label.textContent,/確認できません/);
});
test('PIN route uses verified employee ID only, ignoring browser supplied names and IDs',async()=>{
  const {createHandler:workRequests}=await import('../supabase/functions/work-requests/handler.mjs');
  let called;
  const handler=workRequests({env:()=>'',verifyPin:async token=>token==='fixture-pin'?{emp_id:employeeId}:null,
    db:{rpc:async(name,payload)=>{called={name,payload};return {year:2026,balances:[]};}}});
  const request=async(pin)=>handler(new Request('https://fixture.invalid',{method:'POST',body:JSON.stringify({action:'benefits_self',
      pin_session:pin,employeeId:'fixture-b',emp_id:'fixture-b',year:2026})}));
  assert.equal((await request('wrong')).status,401);
  assert.equal((await request('fixture-pin')).status,200);
  assert.deepEqual(called,{name:'wr_ftm_benefits_self',payload:{emp_id:employeeId,year:2026}});
});
test('career dates supersede flattened G history, including S tracks, Prep, overlaps, gaps and unconfirmed grades',async()=>{
  const db=await fixture();
  try {
    await write(db,'grade_hist',{[employeeId]:{recs:[{d:'2000-01-01',start:true,g:'G6'}]}});
    await db.query(`insert into career_settings(emp_id,starts,ends,system,grade,status,needs_check) values
      ($1,'2000-01-01','2003-12-31','S_CHEF','S3','active',false),
      ($1,'2004-01-01','2006-12-31','S_OFFICE','S2','active',false),
      ($1,'2007-01-01','2008-12-31','PREP','P6','active',false),
      ($1,'2010-01-01','2011-12-31','S_OFFICE','S6','active',false),
      ($1,'2012-01-01','2013-12-31','G','G2','active',false),
      ($1,'2014-01-01','2015-12-31','G','G3','active',false),
      ($1,'2014-01-01','2014-12-31','G','G6','active',false),
      ($1,'2016-01-01','2016-12-31','G','G6','active',true),
      ($1,'2017-01-01',null,'S_OFFICE','S4','active',false)`,[employeeId]);
    const validate=days=>op(db,{operation:'validate',employeeId,days});
    for(const date of ['2000-01-01','2003-12-31','2010-01-01','2011-12-31','2015-06-01','2017-01-01']){
      assert.equal((await validate([day(date,'regular_off')])).valid,true);
    }
    for(const date of ['2004-01-01','2007-01-01','2008-12-31','2009-01-01','2012-08-01','2014-04-01','2016-06-01']){
      await assert.rejects(validate([day(date,'regular_off')]),/ineligible/);
      await assert.rejects(validate([day(date,'sick')]),/ineligible/);
    }
    await assert.rejects(op(db,envelope('multi-period',[day('2003-12-31','pto'),day('2004-01-01','regular_off')])),/ineligible/);
    assert.equal((await db.query("select count(*)::int n from ftm_benefits_private.days")).rows[0].n,0);
    // An empty/stale quarter assignment cannot override a dated gap.
    await db.query("insert into csq4_assign values($1,'2009-Q1','S_CHEF','S6')",[employeeId]);
    await assert.rejects(validate([day('2009-02-01')]),/ineligible/);
    const saved=envelope('before-downgrade',[day('2026-03-06')]);await op(db,saved);
    await db.query("update career_settings set grade='S2' where emp_id=$1 and starts='2017-01-01'",[employeeId]);
    await assert.rejects(validate([day('2002-05-06','regular_off')]),/ineligible/);
    assert.equal((await op(db,saved)).recorded,true);
    const hist=await balance(db);assert.equal(hist.eligible,false);assert.equal(hist.balances.find(b=>b.key==='paid').used,1);
    // Plus's own regular/unpaid forms remain available outside the FTM form.
    await write(db,'my_vacations',[vac('own-off','2026-06-10','2026-06-10','申請中',{type:'公休'})]);
  } finally{await db.close();}
});
test('unmigrated assignment is scoped to its quarter; deleted or migrated-only periods never fall back to titles',async()=>{
  const db=await fixture();
  try{
    const effective=async d=>(await db.query('select ftm_benefits_private.grade(ftm_benefits_private.person($1),$2::date) g',[employeeId,d])).rows[0].g;
    await db.query("insert into csq4_assign values($1,'2026-Q4','S_CHEF','S5')",[employeeId]);
    assert.equal(await effective('2026-12-31'),'S5');assert.equal(await effective('2027-01-01'),null);
    await db.query("insert into career_settings_migrated values($1)",[employeeId]);assert.equal(await effective('2026-12-31'),null);
    await db.query("insert into career_settings values($1,'2026-01-01',null,'G','G6','deleted',false)",[employeeId]);
    assert.equal(await effective('2026-12-31'),null);
    await db.query("insert into career_settings values($1,'2026-01-01',null,'S_CHEF','S3','active',false)",[employeeId]);
    await db.exec("set role authenticated; set fixture.uid='12547124-a32a-4679-9238-b93a613e159f'");
    assert.equal((await db.query("select grade from public.ftm_benefits_hr_year(2026) where kind='grade' and employee_id=$1",[employeeId])).rows[0].grade,'S3');
  }finally{await db.close();}
});
test('same-year transitions in the Plus form use the selected day and ignore reversed responses',async()=>{
  const vm=await import('node:vm');
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const snippet=html.slice(html.indexOf('function ftmVacationHints(){'),html.indexOf('var _hrYear ='));
  const label={}, status={}, field={value:'0.5',previousElementSibling:{querySelector:()=>label}};
  let changed;
  const start={value:'2026-02-01',isConnected:true,addEventListener:(_,f)=>{changed=f;}};
  const requests=new Map();
  const win={_hwSession:'fixture-session',wrAPI:({day})=>new Promise(res=>requests.set(day,res))};
  const ctx={window:win,document:{getElementById:id=>id==='v-start'?start:id==='ftm-benefit-status'?status:field},
     BENEFITS:[{key:'sick',type:'傷病休暇'}],t:s=>s};
  const tick=()=>new Promise(r=>setImmediate(r));
  const result=eligible=>({year:2026,eligible,balances:eligible?[{key:'sick',remaining:3}]:[]});
  vm.runInNewContext(snippet,ctx);ctx.ftmVacationHints();await tick();
  assert.equal(field.disabled,true);
  start.value='2026-02-02';changed();await tick();
  requests.get(start.value)(result(true));await tick();
  assert.equal(field.disabled,false); assert.equal(field.value,'0.5');
  requests.get('2026-02-01')(result(false));await tick();
  assert.equal(start.ftmEligibility.day,'2026-02-02');assert.equal(field.disabled,false);
  start.value='2026-03-01';changed();await tick();requests.get(start.value)(result(false));await tick();
  assert.equal(start.ftmEligibility.eligible,false);assert.equal(field.disabled,true);assert.equal(field.value,'');
  assert.match(status.textContent,/公休・無給休暇/);
});
