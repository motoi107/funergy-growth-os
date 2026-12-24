import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {PGlite} from './runtime/node_modules/@electric-sql/pglite/dist/index.js';
import {createHandler as receive} from '../supabase/functions/ftm-benefits/handler.mjs';
import {createHandler} from '../supabase/functions/work-requests/handler.mjs';
const file=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const leave={kind:'leave',ticket:'a'.repeat(64),employee:'fixture-a',rev:1,state:'pending',at:Date.now()};
const entry=(kind,state)=>({...leave,kind,state,ticket:crypto.randomUUID()});
test('work center accepts committed states only, handles retries and protects staff data',async()=>{
 const db=new PGlite();
 try{
  await db.exec(file('fixtures/ftm-benefits-schema.sql'));
  await db.exec(file('../supabase/migrations/20261227110000_ftm_benefits.sql'));
  await db.exec(`alter role service_role bypassrls;
    create table wr_ftm(ftm_id text,wr_id uuid);
    create function wr_actor(p jsonb) returns jsonb language sql stable as $$select jsonb_build_object('role',p->>'emp_id')$$;
    grant select on employees,wr_ftm to service_role;`);
  await db.exec(file('../deploy/ftm-benefits/work-center.sql'));
  const query=async (name,payload)=>(await db.query('select public.'+name+'($1::jsonb) val',[JSON.stringify(payload)])).rows[0].val;
  const put=(...items)=>query('wr_ftm_notices_put',{operation:'workCenter',items});
  const get=(emp_id,tab='todo')=>query('wr_ftm_notices',{emp_id,tab});
  for(const r of ['anon','authenticated']){
   await db.exec('set role '+r);
   await assert.rejects(put(leave),/permission denied/);
   await assert.rejects(get('gm'),/permission denied/);
   await db.exec('reset role');
  }
  await db.exec('set role service_role');
  const gas=entry('gas','pending'),pay=entry('reimburse','pending'),receipt=entry('receipt','sending');
  const secret=crypto.randomUUID();
  const handler=receive({token:secret,rpc:async body=>Response.json(await query('wr_ftm_notices_put',body))});
  const call=token=>handler(new Request('https://server.invalid',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({operation:'workCenter',items:[leave,gas,pay,receipt]})}));
  assert.equal((await call('invalid')).status,401);
  assert.equal((await get('gm')).rows.length,0);
  assert.deepEqual(await (await call(secret)).json(),{accepted:4});
  assert.equal((await get('gm')).todo,3);
  assert.equal((await get('gm')).rows.length,4);
  assert.deepEqual((await get('office')).rows.map(x=>x.kind),['receipt']);
  assert.deepEqual((await get('staff')).rows,[]);
  assert.deepEqual((await get('gm','mine')).rows,[]);
  await put({...leave,rev:3,state:'approved'}, {...gas,rev:2,state:'forwarded'},{...pay,rev:2,state:'returned'},{...receipt,rev:2,state:'received'});
  await put(leave,gas,pay,receipt);
  assert.deepEqual((await get('gm')).rows.map(x=>x.kind),['receipt']);
  assert.equal((await get('gm','history')).rows.length,2);
  assert.equal((await get('gm','team')).rows.length,3);
  assert.equal((await get('gm')).todo,0);
  await assert.rejects(put({...leave,employee:'x',rev:4}),/request_conflict/);
  assert.equal((await get('gm','team')).rows.find(x=>x.kind==='leave').state,'approved');
  await put({...pay,rev:3,state:'pending'});
  assert.equal((await get('gm')).todo,1);
 } finally { await db.close(); }
});
test('only authenticated reviewer sees notices and only signed identity goes to SQL',async()=>{
 let role='gm',payload;
 const api=createHandler({env:()=>'',verifyPin:async pin=>pin==='ok'?{emp_id:'verified'}:null,db:{rpc:async(n,p)=>{
  if(n==='wr_list') return {rows:[],me:{role}};
  assert.equal(n,'wr_ftm_notices');payload=p;return {todo:2,rows:[]};
 }}});
 const call=async(pin='ok')=>api(new Request('https://example.invalid',{method:'POST',body:JSON.stringify({action:'list',ftm:true,pin_session:pin,emp_id:'forged',role:'gm',scope:'team',state:'closed'})}));
 assert.equal((await call('wrong')).status,401);
 assert.equal((await (await call()).json()).ftm.todo,2);
 assert.deepEqual(payload,{emp_id:'verified',tab:'history'});
 role='staff'; assert.equal((await (await call()).json()).ftm,undefined);
});
test('v1278: the list only says how many wait in FTM (GM only, never counted here); the past log lists decided ones, in both languages, escaping names',()=>{
 const src=file('../index.html');
 const code=src.slice(src.indexOf("  var FTM_KIND = {"),src.indexOf('  async function loadList(g){'))+src.slice(src.indexOf('  function ftmLog(){'),src.indexOf('  function logItems(rows){'));
 const S={me:{role:'gm'},ftm:{wait:2,stuck:1,rows:[{...leave,at:leave.at,lane:'log',state:'approved',requester_name:'<img>',code:'aaa'},{...entry('gas','pending'),lane:'wait'}]},flt:{}};
 const ctx=i=>({W:{},S,T:(...a)=>a[i],esc:x=>String(x).replace(/</g,'&lt;'),kindL:k=>k,hstYm:x=>x.slice(0,7)});
 const line=i=>vm.runInNewContext(code+';elseLines(S.me,{acct_open:3})',ctx(i)),log=i=>vm.runInNewContext(code+';ftmLog()',ctx(i));
 assert.match(line(0),/FTM で承認する申請<\/span><b>2 件/);assert.match(line(0),/review-receipts/);assert.match(line(0),/経理に届いていない）<\/span><b>1 件/);assert.match(line(1),/Requests to approve in FTM/);assert.match(line(0),/経理の処理（確認・支払い）<\/span><b>3 件/);
 S.me.role='office';assert.doesNotMatch(line(0),/FTM で承認する申請/);S.me.role='staff';assert.doesNotMatch(line(0),/経理の処理/);S.me.role='gm';
 S.ftm.wait=0;S.ftm.stuck=0;assert.doesNotMatch(line(0),/FTM/);
 assert.equal(log(0).length,1);assert.equal(log(0)[0].ftm.state,'approved');
 S.flt.kind='mileage';assert.equal(log(0).length,0);S.flt={store:'F01'};assert.equal(log(0).length,0,'FTM の行は店が分からないので、店で絞ったら出さない');
 S.flt={};S.ftm={unavailable:true};assert.match(line(0),/読めませんでした/);assert.equal(log(0).length,0);
});
test('automatic refresh is scoped to an idle reviewer and drops stale responses',async()=>{
 const src=file('../index.html');
 const code=src.slice(src.indexOf('  var ftmPolling='),src.indexOf('  /* v1278（UI案121）：FTM で承認するもの'));
 let calls=0,reloads=0,auth='a';
 const S={me:{role:'gm'},view:'todo',gen:2,load:'done',live:true,ftm:{todo:0},authKey:'a',sel:{}};
 const scope={W:{},S,onWrTab:()=>true,document:{hidden:false,querySelector:()=>null,getElementById:()=>null},authKey:()=>auth,reloadList:()=>reloads++,api:async p=>{assert.equal(p.action,'ftm_notices');calls++;return {todo:1}}};
 const run=vm.runInNewContext(code+';pollFtm',scope);
 S.form={};await run();S.form=null;
 S.sel={x:true};await run();S.sel={};
 S.me.role='staff';await run();S.me.role='gm';assert.equal(calls,0);
 await run();assert.equal(reloads,1);
 const pending=run();auth='b';await pending;assert.equal(reloads,1);
});
