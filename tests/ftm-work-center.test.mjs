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
// The Work Center card: the helpers (v1274) and ftmInbox, run in a VM with the app's own code.
const inboxCode=()=>{const src=file('../index.html');return src.slice(src.indexOf('  var FTM_REVIEW ='),src.indexOf('  async function loadList(g){'));};
const drawInbox=(S,lang=0)=>vm.runInNewContext(inboxCode()+';ftmInbox()',{S,byWho:x=>x,T:(...a)=>a[lang],esc:x=>String(x).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;'),Date,Number,Array,String});
test('Work Center renders requests and restricted links in both languages, escapes names',()=>{
 const S={me:{role:'gm'},ftm:{rows:[{...leave,requester_name:'<img>',code:'aaa'},entry('receipt','received'),entry('gas','pending')]},view:'todo',flt:{}};
 const draw=i=>drawInbox(S,i);
 assert.match(draw(0),/休暇申請/);assert.match(draw(0),/ガソリン代/);assert.match(draw(1),/Company receipt/);
 assert.doesNotMatch(draw(1),/<img>/);assert.match(draw(1),/review-leave/);
 assert.match(draw(1),/href="https:\/\/ftm-crew\.m-kubota1984\.chatgpt\.site\/#mypage\/review"/,'mileage and reimbursements open FTM’s current review page');
 S.flt.kind='mileage';assert.doesNotMatch(draw(0),/休暇申請/);
 S.view='mine'; assert.equal(draw(0),'');
});
test('automatic refresh is scoped to an idle reviewer and drops stale responses',async()=>{
 const src=file('../index.html');
 const code=src.slice(src.indexOf('  var ftmPolling='),src.indexOf('  function ftmInbox(){'));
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

// ---- v1274 (2026-12-20): FTM approval waits and sends to accounting are separate. Synthetic data only.
async function world(){
 const db=new PGlite();
 await db.exec(file('fixtures/ftm-benefits-schema.sql'));
 await db.exec(file('../supabase/migrations/20261227110000_ftm_benefits.sql'));
 await db.exec(`alter role service_role bypassrls;
   create table wr_ftm(ftm_id text,wr_id uuid);
   create function wr_actor(p jsonb) returns jsonb language sql stable as $$select jsonb_build_object('role',p->>'emp_id')$$;
   grant select on employees,wr_ftm to service_role;`);
 await db.exec(file('../deploy/ftm-benefits/work-center.sql'));
 await db.exec('set role service_role');
 const query=async (name,payload)=>(await db.query('select public.'+name+'($1::jsonb) val',[JSON.stringify(payload)])).rows[0].val;
 const put=(...items)=>query('wr_ftm_notices_put',{operation:'workCenter',items});
 const get=(emp_id,tab='todo')=>query('wr_ftm_notices',{emp_id,tab});
 return {db,query,put,get};
}
const at0=Date.now()-3*864e5;   // three days ago: an old pending stays pending (only a newer rev moves it)
const item=(kind,state,o={})=>({kind,state,ticket:crypto.randomUUID(),employee:'fixture-b',rev:1,at:at0,...o});
const lanes=r=>r.rows.map(x=>x.lane+':'+x.state);

test('the incident on synthetic data: 1 waiting for approval and 2 sending — To do 1 (the count and the list agree), Link status 2',async()=>{
 const {db,put,get}=await world();
 try{
  const wait=item('gas','pending'),s1=item('gas','sending',{at:at0+1000}),s2=item('gas','sending',{at:at0+2000});
  await put(wait,s1,s2);
  const g=await get('gm');
  assert.equal(g.todo,1,'the GM’s work: the one waiting for approval');
  assert.equal(g.linked,2);
  assert.deepEqual(lanes(g),['task:pending','link:sending','link:sending'],'the task first, then the link status');
  assert.equal(g.rows.filter(r=>r.lane==='task').length,g.todo,'the count is the rows in To do');
  for(const r of g.rows){ assert.match(r.key,/^[0-9a-f]{32}$/); assert.equal(r.code.length,8); assert.equal(typeof r.at,'number'); }
  assert.equal(new Set(g.rows.map(r=>r.key)).size,3);
  // the old pending stays (no move by age); a newer rev is what moves it
  await put({...wait,rev:2,state:'sending',at:Date.now()});
  let n=await get('gm'); assert.equal(n.todo,0); assert.equal(n.linked,3);
  // an older rev arriving again does not move it back (no error, no change)
  assert.deepEqual(await put(wait),{accepted:1});
  n=await get('gm'); assert.equal(n.todo,0); assert.deepEqual(n.rows.map(r=>r.state),['sending','sending','sending']);
  // the same rev with other content is refused (nothing changes)
  await assert.rejects(put({...wait,rev:2,state:'pending',at:Date.now()}),/request_conflict/);
  // accounting received one: only the existing accounting request shows (the FTM row is hidden), and forwarded rows are gone
  await db.exec('reset role'); await db.query('insert into wr_ftm values($1,gen_random_uuid())',[s1.ticket]); await db.exec('set role service_role');
  await put({...s2,rev:2,state:'forwarded',at:Date.now()});
  n=await get('gm'); assert.deepEqual(n.rows.map(r=>r.key),[(await get('gm','team')).rows.find(r=>r.state==='sending').key]);
  assert.equal(n.linked,1); assert.equal(n.todo,0);
  assert.equal((await get('gm','team')).rows.length,1,'received and forwarded requests are not shown twice');
 } finally { await db.close(); }
});

test('lanes for every kind and state; the GM and accounting see what they did before (receipts never look like a GM approval)',async()=>{
 const {db,put,get}=await world();
 try{
  const now=Date.now();
  const L=item('leave','pending',{ticket:'b'.repeat(64)}),Ls=item('leave','sending',{ticket:'c'.repeat(64)}),R=item('reimburse','attention'),
   Rr=item('reimburse','returned'),Gw=item('gas','withdrawn'),Ra=item('receipt','attention'),Rn=item('receipt','received',{at:now-3600e3}),
   Ro=item('receipt','received',{at:now-30*3600e3}),Rs=item('receipt','sending'),La=item('leave','approved',{ticket:'d'.repeat(64)}),Gr=item('gas','rejected');
  await put(L,Ls,R,Rr,Gw,Ra,Rn,Ro);
  await put(Rs,La,Gr);
  const g=await get('gm'),o=await get('office');
  assert.equal(g.todo,2,'GM: the leave waiting for approval and the flagged reimbursement');
  assert.deepEqual(g.rows.filter(r=>r.lane==='task').map(r=>r.kind+':'+r.state).sort(),['leave:pending','reimburse:attention']);
  assert.deepEqual(g.rows.filter(r=>r.lane==='link').map(r=>r.kind+':'+r.state).sort(),['leave:sending','receipt:attention','receipt:received','receipt:sending'],
   'a flagged receipt is link status for the GM, never an approval');
  assert.equal(o.todo,1,'accounting: the flagged receipt');
  assert.deepEqual(o.rows.map(r=>r.lane+':'+r.kind+':'+r.state),['task:receipt:attention','link:receipt:received','link:receipt:sending']);
  const gh=await get('gm','history'),oh=await get('office','history');
  assert.deepEqual(gh.rows.map(r=>r.kind+':'+r.state).sort(),['gas:rejected','gas:withdrawn','leave:approved','receipt:received','reimburse:returned']);
  assert.ok(gh.rows.every(r=>r.lane==='done'));
  assert.deepEqual(oh.rows.map(r=>r.kind+':'+r.state),['receipt:received'],'receipts older than 24 hours move to history, as before');
  assert.equal((await get('gm','team')).rows.length,11);
  assert.equal((await get('office','team')).rows.length,4,'accounting sees ordinary receipts only');
  assert.deepEqual((await get('staff')).rows,[]); assert.equal((await get('staff')).todo,0);
  assert.deepEqual((await get('gm','mine')).rows,[]);
  // two requests whose ids start with the same 8 characters stay two rows with two keys
  const t1='12345678-aaaa-4aaa-8aaa-aaaaaaaaaaaa',t2='12345678-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  await put(item('gas','pending',{ticket:t1}),item('gas','pending',{ticket:t2}));
  const same=(await get('gm')).rows.filter(r=>r.code==='12345678');
  assert.equal(same.length,2); assert.notEqual(same[0].key,same[1].key);
 } finally { await db.close(); }
});

test('the screen: To do (the same count as the server) and Link status are separate, in Japanese and English',async()=>{
 const {db,put,get}=await world();
 try{
  await put(item('gas','pending'),item('gas','sending',{at:at0+1000}),item('reimburse','sending',{at:at0+2000}));
  const ftm=await get('gm');
  const S={me:{role:'gm'},ftm,view:'todo',flt:{}};
  const ja=drawInbox(S,0),en=drawInbox(S,1);
  assert.match(ja,new RegExp('FTM · 要対応 \\('+ftm.todo+'\\)'),'the To do header carries the server’s count');
  assert.equal((ja.match(/data-ftm-lane="task"/g)||[]).length,ftm.todo,'and the same number of rows');
  assert.match(ja,/GM承認待ち \(1\)/); assert.match(ja,/FTM · 連携状況 \(2\)/);
  assert.equal((ja.match(/経理への送信待ち/g)||[]).length,2,'sending is a send to accounting on its way, not an approval');
  assert.doesNotMatch(ja,/承認済み/); assert.doesNotMatch(ja,/送信中/);
  assert.equal((ja.match(/最終更新（HST）/g)||[]).length,3);
  assert.equal((ja.match(/FTMで最新状況を確認/g)||[]).length,3,'every mileage and reimbursement row links to FTM');
  assert.equal((ja.match(/#mypage\/review"/g)||[]).length,3);
  assert.match(ja,/承認の作業ではありません/);
  assert.match(en,/FTM · To do \(1\)/); assert.match(en,/FTM · Link status \(2\)/); assert.match(en,/Waiting to reach accounting/);
  assert.match(en,/Last update \(HST\)/); assert.match(en,/Check the latest in FTM/); assert.doesNotMatch(en,/[ぁ-んァ-ヶ一-龯]/,'no Japanese left in the English screen');
  for(const r of ftm.rows) assert.match(ja,new RegExp('data-ftm-key="'+r.key+'"'));
  // history and team: one list, still never “approved” for a send
  S.view='team'; S.ftm=await get('gm','team'); const team=drawInbox(S,0);
  assert.match(team,/FTM · 申請 \(3\)/); assert.doesNotMatch(team,/承認済み/);
 } finally { await db.close(); }
});

test('the screen: receipts never look like a GM approval; accounting has no FTM links; same 8-character code stays two rows',()=>{
 const rows=[{key:'k1',code:'aaaaaaaa',kind:'receipt',state:'attention',lane:'link',at:Date.now(),requester_name:'Fixture B'},
   {key:'k2',code:'aaaaaaaa',kind:'receipt',state:'received',lane:'link',at:Date.now(),requester_name:'Fixture B'},
   {key:'k3',code:'bbbbbbbb',kind:'gas',state:'pending',lane:'task',at:Date.now(),requester_name:'Fixture B'}];
 const gm=drawInbox({me:{role:'gm'},ftm:{rows,todo:1},view:'todo',flt:{}},0);
 assert.match(gm,/data-ftm-key="k1"/); assert.match(gm,/data-ftm-key="k2"/);
 assert.match(gm,/連携状況を確認/); assert.match(gm,/経理受付/);
 const receiptRows=gm.split('class="ftm-row"').filter(x=>/経費レシート/.test(x));
 assert.equal(receiptRows.length,2); assert.ok(receiptRows.every(x=>!/GM承認待ち|FTMで/.test(x)),'no approval wording and no FTM link on receipts');
 const office=drawInbox({me:{role:'office'},ftm:{rows:[{...rows[0],lane:'task'},rows[1]],todo:1},view:'todo',flt:{}},0);
 assert.match(office,/FTM · 要対応 \(1\)/); assert.match(office,/要確認/); assert.doesNotMatch(office,/FTMで/); assert.doesNotMatch(office,/GM承認待ち/);
 // an answer from the SQL before v1274 (no lane): the same split on the screen
 const old=drawInbox({me:{role:'gm'},ftm:{rows:rows.map(({lane,key,...r})=>r),todo:1},view:'todo',flt:{}},0);
 assert.match(old,/FTM · 要対応 \(1\)/); assert.match(old,/FTM · 連携状況 \(2\)/);
});

test('more than 500 rows on the To do tab: the old approval wait is still on the page, so the count and the list stay the same',async()=>{
 const {db,put,get}=await world();
 try{
  const wait=item('gas','pending');   // three days old
  await put(wait);
  const sends=Array.from({length:504},(_,i)=>item('reimburse','sending',{at:Date.now()-i*1000}));
  for(let i=0;i<sends.length;i+=8) await put(...sends.slice(i,i+8));
  const g=await get('gm');
  assert.equal(g.todo,1); assert.equal(g.linked,504);
  assert.equal(g.rows.length,500,'the page is still 500 rows');
  assert.equal(g.rows[0].lane,'task'); assert.equal(g.rows[0].state,'pending');
  assert.equal(g.rows.filter(r=>r.lane==='task').length,g.todo,'every task row is on the page');
 } finally { await db.close(); }
});
