import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {PGlite} from './runtime/node_modules/@electric-sql/pglite/dist/index.js';
import {createHandler as receive} from '../supabase/functions/ftm-benefits/handler.mjs';
import {createHandler} from '../supabase/functions/work-requests/handler.mjs';
const file=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const leave={kind:'leave',ticket:'a'.repeat(64),employee:'fixture-a',rev:1,state:'pending',at:Date.now()};
// The accounting side the notices are checked against (v1274・Codex #296 1): a received FTM claim is wr_ftm (state, updated_at)
// joined to its request (status). The same columns as supabase/migrations/20261230090000_ftm_reimburse.sql, nothing else.
const LINK_TABLES=`alter role service_role bypassrls;
  create table wr_requests(id uuid primary key,status text not null);
  create table wr_ftm(ftm_id text primary key,wr_id uuid unique references wr_requests(id),
    state text not null default 'saving' check (state in ('saving','received')),updated_at timestamptz not null default now());
  create function wr_actor(p jsonb) returns jsonb language sql stable as $$select jsonb_build_object('role',p->>'emp_id')$$;
  grant select on employees,wr_ftm,wr_requests to service_role;`;
const entry=(kind,state)=>({...leave,kind,state,ticket:crypto.randomUUID()});
test('work center accepts committed states only, handles retries and protects staff data',async()=>{
 const db=new PGlite();
 try{
  await db.exec(file('fixtures/ftm-benefits-schema.sql'));
  await db.exec(file('../supabase/migrations/20261227110000_ftm_benefits.sql'));
  await db.exec(LINK_TABLES);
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
// sql 'old'：the notices function production had before v1274 (v1268), as deploy/ftm-work-center-v1274/戻す.sql puts it back
const oldNotices=()=>{const s=file('../deploy/ftm-work-center-v1274/戻す.sql'),a=s.indexOf('create or replace function public.wr_ftm_notices(p jsonb)');return s.slice(a,s.indexOf('end $$;',a)+7);};
async function world(sql='new'){
 const db=new PGlite();
 await db.exec(file('fixtures/ftm-benefits-schema.sql'));
 await db.exec(file('../supabase/migrations/20261227110000_ftm_benefits.sql'));
 await db.exec(LINK_TABLES);
 await db.exec(file('../deploy/ftm-benefits/work-center.sql'));
 if(sql==='old') await db.exec(oldNotices());
 await db.exec('set role service_role');
 const query=async (name,payload)=>(await db.query('select public.'+name+'($1::jsonb) val',[JSON.stringify(payload)])).rows[0].val;
 const put=(...items)=>query('wr_ftm_notices_put',{operation:'workCenter',items});
 const get=(emp_id,tab='todo',more={})=>query('wr_ftm_notices',{emp_id,tab,...more});
 // what accounting holds (as the owner, the way ftm-expense writes it): one claim per FTM request, its state and when it was last saved
 const claim=async (ticket,{status='approved',state='received',at=Date.now()}={})=>{
  await db.exec('reset role');
  const id=(await db.query('insert into wr_requests values(gen_random_uuid(),$1) returning id',[status])).rows[0].id;
  await db.query(`insert into wr_ftm(ftm_id,wr_id,state,updated_at) values($1,$2,$3,to_timestamp($4::bigint/1000.0))
    on conflict(ftm_id) do update set state=excluded.state,updated_at=excluded.updated_at`,[ticket,id,state,at]);
  await db.exec('set role service_role');
  return id;
 };
 // later changes to the same claim (accounting returns it, FTM's next version is saved or received, the withdrawal reaches it)
 const change=async (ticket,{status,state,at})=>{
  await db.exec('reset role');
  if(status) await db.query('update wr_requests set status=$2 where id=(select wr_id from wr_ftm where ftm_id=$1)',[ticket,status]);
  if(state) await db.query('update wr_ftm set state=$2,updated_at=to_timestamp($3::bigint/1000.0) where ftm_id=$1',[ticket,state,at]);
  await db.exec('set role service_role');
 };
 return {db,query,put,get,claim,change};
}
const at0=Date.now()-3*864e5;   // three days ago: an old pending stays pending (only a newer rev moves it)
const item=(kind,state,o={})=>({kind,state,ticket:crypto.randomUUID(),employee:'fixture-b',rev:1,at:at0,...o});
const lanes=r=>r.rows.map(x=>x.lane+':'+x.state);

test('the incident on synthetic data: 1 waiting for approval and 2 sending — To do 1 (the count and the list agree), Link status 2',async()=>{
 const {db,put,get,claim}=await world();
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
  await claim(s1.ticket);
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

// ---- Codex #296 (comment 7895872970, head 9d059d8): the three findings, reproduced on synthetic data first.
const min=60e3, hr=3600e3;
test('Codex #296 1: a new version after accounting returned the claim stays in Link status until that version is received',async()=>{
 const {db,put,get,claim,change}=await world();
 try{
  const t=item('reimburse','pending');
  await put(t);
  await put({...t,rev:2,state:'sending',at:at0+min});                    // the GM approved version 1
  await claim(t.ticket,{at:at0+2*min});                                  // accounting received version 1
  let g=await get('gm');
  assert.equal(g.todo+g.linked,0,'received: only the existing accounting request shows');
  assert.equal((await get('gm','team')).rows.length,0);
  await change(t.ticket,{status:'returned'});                            // accounting returned it
  g=await get('gm'); assert.equal(g.linked,0,'FTM has not sent anything new: the earlier send is not shown again');
  await put({...t,rev:3,state:'returned',at:at0+hr});
  assert.deepEqual((await get('gm','history')).rows.map(r=>r.state),['returned']);
  await put({...t,rev:4,state:'pending',at:at0+2*hr});                    // fixed in FTM
  g=await get('gm'); assert.equal(g.todo,1); assert.deepEqual(lanes(g),['task:pending']);
  await put({...t,rev:5,state:'sending',at:at0+3*hr});                    // the GM approved version 2; the send fails (503) before Funergy+ saves it
  g=await get('gm');
  assert.equal(g.todo,0); assert.equal(g.linked,1,'version 2 has not reached accounting: Link status keeps it');
  assert.deepEqual(lanes(g),['link:sending']);
  assert.equal((await get('gm','team')).rows.length,1,'and Team shows it once');
  await change(t.ticket,{state:'saving',at:at0+3*hr+5e3});               // Funergy+ started saving version 2 and that try failed
  g=await get('gm'); assert.deepEqual(lanes(g),['link:sending'],'a version being saved is not received');
  await change(t.ticket,{status:'approved',state:'received',at:at0+3*hr+9e3});   // version 2 received
  g=await get('gm');
  assert.equal(g.todo+g.linked+g.done,0,'only the existing accounting request remains; no second GM approval');
  assert.equal((await get('gm','team')).rows.length,0);
  // the older rev arriving late does not bring it back
  assert.deepEqual(await put({...t,rev:4,state:'pending',at:at0+2*hr}),{accepted:1});
  assert.equal((await get('gm')).todo,0);
 } finally { await db.close(); }
});

test('Codex #296 1: a withdrawal on its way shows until it reaches accounting; a stale send after a return does not',async()=>{
 const {db,put,get,claim,change}=await world();
 try{
  const w=item('gas','pending'),r=item('reimburse','pending');
  await put({...w,rev:2,state:'sending',at:at0+min},{...r,rev:2,state:'sending',at:at0+min});
  await claim(w.ticket,{at:at0+2*min}); await claim(r.ticket,{at:at0+2*min});
  assert.equal((await get('gm')).linked,0);
  await put({...w,rev:3,state:'sending',at:at0+hr});                      // withdrawn in FTM after accounting received it
  let g=await get('gm'); assert.equal(g.linked,1); assert.equal(g.todo,0);
  assert.equal(g.rows[0].kind,'gas');
  await change(w.ticket,{status:'withdrawn'});                           // the withdrawal reached accounting (wr_ftm itself does not change)
  assert.equal((await get('gm')).linked,0);
  await change(r.ticket,{status:'returned'});                            // returned, while FTM still says sending from before the receipt
  assert.equal((await get('gm')).linked,0);
 } finally { await db.close(); }
});

// many rows at once (as the owner): n requests of one kind and state; groups of seven share the same time, so pages split ties
async function bulk(db,n,kind,state,from){
 await db.exec('reset role');
 await db.query(`insert into ftm_benefits_private.inbox(ticket,rev,employee,kind,state,changed_ms)
   select gen_random_uuid()::text,1,'fixture-b',$1,$2,$3::bigint-(g/7)*1000 from generate_series(0,$4::int-1) g`,[kind,state,from,n]);
 await db.exec('set role service_role');
}
// every row of one lane, page by page from the screen's last row, as the app asks for it
async function walk(get,tab,lane,first){
 const rows=first.slice(), sizes=[];
 for(let i=0;i<20;i++){
  const last=rows[rows.length-1];
  const p=await get('gm',tab,{lane,after_ms:last.at,after_key:last.key,...(lane==='all'?{after_lane:last.lane}:{})});
  assert.equal(p.page.lane,lane,'the page answers for the lane asked');
  sizes.push(p.rows.length);
  if(!p.rows.length) return {rows,sizes,last:p};
  rows.push(...p.rows);
 }
 throw new Error('did not end');
}
const order=(a,b)=>b.at-a.at||(a.key<b.key?1:a.key>b.key?-1:0);

test('Codex #296 3: 501 approvals waiting and 1 link — To do shows 200 with the total 501, the rest opens 200 at a time, Link status shows its 1',async()=>{
 const {db,put,get}=await world();
 try{
  await bulk(db,501,'gas','pending',at0);
  const one=item('reimburse','sending',{at:Date.now()}); await put(one);
  const g=await get('gm');
  assert.equal(g.todo,501); assert.equal(g.linked,1); assert.deepEqual(g.page,{lane:null,size:200});
  const task=g.rows.filter(r=>r.lane==='task'),link=g.rows.filter(r=>r.lane==='link');
  assert.equal(task.length,200,'the first 200 of To do'); assert.equal(link.length,1,'Link status is still on the first page');
  assert.deepEqual(g.rows.map(r=>r.lane),[...Array(200).fill('task'),'link']);
  const all=await walk(get,'todo','task',task);
  assert.deepEqual(all.sizes,[200,101,0]);
  assert.equal(all.rows.length,501); assert.equal(new Set(all.rows.map(r=>r.key)).size,501,'no row twice, none missing');
  assert.deepEqual(all.rows,all.rows.slice().sort(order),'newest first, ties by key, across pages');
  assert.ok(all.rows.every(r=>r.lane==='task'));
  assert.equal(all.last.todo,501); assert.equal(all.last.linked,1,'every page carries the same totals');
 } finally { await db.close(); }
});

test('Codex #296 3: 1 approval waiting and 504 links — To do shows its 1, Link status shows 200 of 504 and the rest opens',async()=>{
 const {db,put,get}=await world();
 try{
  await put(item('gas','pending'));
  await bulk(db,504,'reimburse','sending',Date.now());
  const g=await get('gm');
  assert.equal(g.todo,1); assert.equal(g.linked,504);
  const task=g.rows.filter(r=>r.lane==='task'),link=g.rows.filter(r=>r.lane==='link');
  assert.equal(task.length,1,'the old approval wait is on the first page'); assert.equal(link.length,200);
  const all=await walk(get,'todo','link',link);
  assert.deepEqual(all.sizes,[200,104,0]);
  assert.equal(new Set(all.rows.map(r=>r.key)).size,504);
  assert.ok(all.rows.every(r=>r.lane==='link'));
 } finally { await db.close(); }
});

test('Codex #296 3: History and Team open every row, and the totals are the same in every tab',async()=>{
 const {db,put,get}=await world();
 try{
  await bulk(db,230,'gas','approved',at0);
  await bulk(db,3,'gas','pending',at0+hr);
  await bulk(db,210,'reimburse','sending',at0+2*hr);
  const totals=async tab=>{const x=await get('gm',tab);return [x.todo,x.linked,x.done];};
  for(const tab of ['todo','team','history','mine']) assert.deepEqual(await totals(tab),[3,210,230],tab);
  const h=await get('gm','history');
  assert.equal(h.rows.length,200); assert.ok(h.rows.every(r=>r.lane==='done'));
  const hall=await walk(get,'history','done',h.rows);
  assert.equal(new Set(hall.rows.map(r=>r.key)).size,230);
  const t=await get('gm','team');
  assert.equal(t.rows.length,200);
  assert.deepEqual([...new Set(t.rows.map(r=>r.lane))],['task','link'],'Team: To do first, then Link status, then the rest');
  const tall=await walk(get,'team','all',t.rows);
  assert.deepEqual(tall.sizes,[200,43,0]);
  assert.equal(new Set(tall.rows.map(r=>r.key)).size,443,'all of them once');
  const rank={task:1,link:2,done:3};
  assert.deepEqual(tall.rows,tall.rows.slice().sort((a,b)=>rank[a.lane]-rank[b.lane]||order(a,b)));
  assert.deepEqual((await get('gm','mine')).rows,[]);
  // accounting: its own totals in every tab (ordinary receipts only)
  await put(item('receipt','attention'));
  for(const tab of ['todo','team','history']) assert.deepEqual([(await get('office',tab)).todo,(await get('office',tab)).linked],[1,0]);
 } finally { await db.close(); }
});

test('Codex #296 3: a page needs the lane of its tab and the screen’s last row; anything else is refused before reading',async()=>{
 const {db,get}=await world();
 try{
  const key='0'.repeat(32);
  const bad=[['todo',{lane:'done',after_ms:1,after_key:key}],['history',{lane:'task',after_ms:1,after_key:key}],['team',{lane:'link',after_ms:1,after_key:key}],
   ['todo',{lane:'task',after_key:key}],['todo',{lane:'task',after_ms:1}],['todo',{lane:'task',after_ms:'x',after_key:key}],
   ['todo',{lane:'task',after_ms:1,after_key:'Z'.repeat(32)}],['team',{lane:'all',after_ms:1,after_key:key}],
   ['team',{lane:'all',after_ms:1,after_key:key,after_lane:'x'}],['mine',{lane:'task',after_ms:1,after_key:key}]];
  for(const [tab,more] of bad) await assert.rejects(get('gm',tab,more),/bad_value/,tab+' '+JSON.stringify(more));
  // a reviewer outside GM and accounting gets nothing, also for a page
  assert.deepEqual((await get('staff','todo',{lane:'task',after_ms:1,after_key:key})).rows,[]);
 } finally { await db.close(); }
});

test('the handler: a lane page passes only the lane and the screen’s last row; a bad one is refused before SQL',async()=>{
 let payload=null;
 const api=createHandler({env:()=>'',verifyPin:async pin=>pin==='ok'?{emp_id:'verified'}:null,db:{rpc:async(n,p)=>{
  assert.equal(n,'wr_ftm_notices'); payload=p; return {todo:0,linked:0,done:0,rows:[],page:{lane:p.lane??null,size:200}};
 }}});
 const call=b=>api(new Request('https://example.invalid',{method:'POST',body:JSON.stringify({action:'ftm_notices',pin_session:'ok',emp_id:'forged',role:'gm',...b})}));
 const key='0123456789abcdef0123456789abcdef';
 assert.equal((await call({tab:'team'})).status,200); assert.deepEqual(payload,{emp_id:'verified',tab:'team'});
 await call({tab:'nope'}); assert.deepEqual(payload,{emp_id:'verified',tab:'todo'});
 await call({tab:'todo',lane:'link',after_ms:1766300000000,after_key:key,after_lane:'task',extra:1});
 assert.deepEqual(payload,{emp_id:'verified',tab:'todo',lane:'link',after_ms:1766300000000,after_key:key});
 await call({tab:'team',lane:'all',after_ms:0,after_key:key,after_lane:'done'});
 assert.deepEqual(payload,{emp_id:'verified',tab:'team',lane:'all',after_ms:0,after_key:key,after_lane:'done'});
 for(const b of [{lane:'x',after_ms:1,after_key:key},{lane:'task',after_ms:'1',after_key:key},{lane:'task',after_ms:-1,after_key:key},
   {lane:'task',after_ms:1.5,after_key:key},{lane:'task',after_key:key},{lane:'task',after_ms:1,after_key:key.toUpperCase()},
   {lane:'task',after_ms:1,after_key:key+'0'},{lane:'all',after_ms:1,after_key:key},{lane:'all',after_ms:1,after_key:key,after_lane:'all'}]){
  payload=null;
  const r=await call({tab:'todo',...b});
  assert.equal(r.status,400,JSON.stringify(b)); assert.equal((await r.json()).error,'bad_value'); assert.equal(payload,null,'nothing reaches SQL');
 }
});

// ---- Codex #296 2 and 3 on the screen: the app's own code (loadList, the FTM boxes, Show more, the badges) in a VM,
//      talking to the real work-requests handler and the real SQL — the v1274 SQL, or the v1268 SQL after a rollback.
const appCode=()=>{const src=file('../index.html');return src.slice(src.indexOf('  var ftmPolling='),src.indexOf('  /* ---------------------------------------------------------------- 画面 */'));};
async function screen({sql='new',role='gm',dropLane=false,lang=0}={}){
 const w=await world(sql);
 const handler=createHandler({env:()=>'',verifyPin:async pin=>pin==='ok'?{emp_id:role}:null,db:{rpc:async(n,p)=>{
  if(n==='wr_list') return {rows:[],counts:{todo:0},me:{role,name:'Fixture R'},live:true};
  // dropLane: the function before this fix (production work-requests v23) passes only emp_id and tab
  if(n==='wr_ftm_notices') return w.query('wr_ftm_notices',dropLane?{emp_id:p.emp_id,tab:p.tab}:p);
  throw new Error('unexpected '+n);
 }}});
 const calls=[];
 const api=async payload=>{
  calls.push(payload);
  const r=await handler(new Request('https://example.invalid',{method:'POST',body:JSON.stringify({...payload,pin_session:'ok'})}));
  const j=await r.json(); if(!r.ok){const e=new Error(j.error);e.code=j.error;throw e;} return j;
 };
 const S={view:'todo',gen:1,flt:{kind:'',store:'',who:''},me:{role},sel:{},authKey:'k',ftmMore:{},ftmPg:{},ftmNote:'',ftmView:'',counts:null,load:'done',live:true};
 const ctx={W:{},S,document:{hidden:false,addEventListener(){},querySelector:()=>null,getElementById:()=>null},s2Seen(){},liveSeen:()=>true,setLiveSeen(){},
  checkAuth(){},authKey:()=>'k',api,rerender(){},byWho:r=>r,T:(...a)=>a[lang],esc:x=>String(x).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;'),
  kpi:(l,v,s,c)=>[l,v,s,c].join('|'),onWrTab:()=>true,MY:{at:0},load(){},setTimeout};
 vm.runInNewContext(appCode(),ctx);
 const view=async v=>{S.view=v;S.rows=null;S.gen++;await ctx.loadList(S.gen);S.load='done';return S;};
 const settle=async()=>{for(let i=0;i<100&&(S.load==='loading'||Object.values(S.ftmPg).some(x=>x&&x.busy));i++) await new Promise(r=>setTimeout(r,10));};
 return {...w,S,ctx,calls,view,settle,draw:()=>ctx.ftmInbox(),badge:()=>ctx.W.wrTabBadge(),tile:()=>ctx.W.wrTodayTile()};
}
// objects made inside the VM have that realm’s prototypes: compare their JSON
const plain=x=>JSON.parse(JSON.stringify(x));
const titles=html=>[...html.matchAll(/<strong>(FTM · [^<]*)<\/strong>/g)].map(m=>m[1]);
const rowKeys=html=>[...html.matchAll(/data-ftm-key="([^"]*)"/g)].map(m=>m[1]);

test('Codex #296 2: after a rollback to the v1268 SQL, the GM’s count is the same in every tab, or 件数未確認 — never another number',async()=>{
 for(const sql of ['new','old']){
  const A=await screen({sql});
  try{
   await A.put(item('gas','pending'),item('receipt','attention',{at:at0+min}));
   const seen=[];
   for(const v of ['todo','team','history','mine','todo']){
    await A.view(v);
    seen.push(A.S.counts.ftmUnknown?'?':A.S.counts.todo);
   }
   if(sql==='new') assert.deepEqual(seen,[1,1,1,1,1],'v1274 SQL: the role’s total in every tab');
   else assert.deepEqual(seen,[1,1,'?','?',1],'v1268 SQL: 1 where the rows tell it, unknown where they cannot (never 2, never 0)');
   await A.view('history');
   assert.equal(A.badge().replace(/<[^>]+>/g,'').trim(),sql==='new'?'1':'0+?');
   assert.match(A.tile(),sql==='new'?/\|1件\|タップで処理へ\|/:/\|0件\|ほかに FTM（件数未確認）\|var\(--red\)/);
   await A.view('todo');
   const h=A.draw();
   assert.deepEqual(titles(h),['FTM · 要対応 (1)','FTM · 連携状況 (1)'],sql+': the receipt the GM only follows is Link status');
  } finally { await A.db.close(); }
 }
});

test('Codex #296 2: v1268 SQL with an old approval wait behind 504 newer sends — 件数未確認 and “check the rest in FTM”, not 0',async()=>{
 const A=await screen({sql:'old'});
 try{
  await A.put(item('gas','pending'));
  await bulk(A.db,504,'reimburse','sending',Date.now());
  await A.view('todo');
  assert.equal(A.S.ftm.todo,1,'the old SQL itself counts the wait'); assert.equal(A.S.ftm.rows.length,500,'and its page is full of newer sends');
  assert.equal(A.S.counts.ftmUnknown,true); assert.equal(A.S.counts.todo,0,'nothing added that cannot be told');
  assert.equal(A.badge().replace(/<[^>]+>/g,'').trim(),'0+?');
  const h=A.draw();
  assert.deepEqual(titles(h),['FTM · 要対応 (件数未確認・0 件を表示)','FTM · 連携状況 (件数未確認・500 件を表示)']);
  assert.equal((h.match(/残りは FTM で確認してください/g)||[]).length,2); assert.doesNotMatch(h,/さらに表示/);
 } finally { await A.db.close(); }
 const B=await screen({sql:'new'});
 try{
  await B.put(item('gas','pending'));
  await bulk(B.db,504,'reimburse','sending',Date.now());
  await B.view('todo');
  assert.equal(B.S.counts.todo,1); assert.equal(B.S.counts.ftmUnknown,false);
  const h=B.draw();
  assert.deepEqual(titles(h),['FTM · 要対応 (1)','FTM · 連携状況 (全 504 件中 200 件)']);
  assert.match(h,/data-ftm-more="link"[^>]*>さらに表示（残り 304 件）/);
 } finally { await B.db.close(); }
});

test('Codex #296 3 on the screen: Show more opens the rest 200 at a time, once each; no refresh underneath; English too',async()=>{
 const A=await screen();
 try{
  await A.put(item('gas','pending'));
  await bulk(A.db,504,'reimburse','sending',Date.now());
  await A.view('todo');
  assert.equal(A.ctx.canPollFtm(),true);
  await A.ctx.W.wrFtmMore('link'); await A.settle();
  assert.deepEqual(plain(A.calls.at(-1)),{action:'ftm_notices',tab:'todo',lane:'link',after_ms:A.S.ftm.rows.at(-1).at,after_key:A.S.ftm.rows.at(-1).key});
  let h=A.draw();
  assert.deepEqual(titles(h),['FTM · 要対応 (1)','FTM · 連携状況 (全 504 件中 400 件)']);
  assert.match(h,/さらに表示（残り 104 件）/);
  assert.equal(A.ctx.canPollFtm(),false,'no automatic refresh while more rows are open');
  await A.ctx.W.wrFtmMore('link'); await A.settle();
  h=A.draw();
  assert.deepEqual(titles(h),['FTM · 要対応 (1)','FTM · 連携状況 (504)']); assert.doesNotMatch(h,/さらに表示/);
  const keys=rowKeys(h); assert.equal(keys.length,505); assert.equal(new Set(keys).size,505,'every row once');
  // a change in between (one more approval wait): the totals differ, so the list starts again from the top
  await A.view('todo');
  await A.put(item('gas','pending',{at:Date.now()}));
  await A.ctx.W.wrFtmMore('link'); await A.settle();
  assert.equal(A.S.ftm.todo,2); assert.deepEqual(plain(A.S.ftmMore),{}); assert.match(A.S.ftmNote,/最初から表示し直しました/);
  assert.deepEqual(titles(A.draw()),['FTM · 要対応 (2)','FTM · 連携状況 (全 504 件中 200 件)']);
  // Team: one list, the rest across the boxes; History: done only
  await A.view('team');
  assert.deepEqual(titles(A.draw()),['FTM · 申請 (全 506 件中 200 件)']);
  for(let i=0;i<3;i++){ await A.ctx.W.wrFtmMore('all'); await A.settle(); }
  h=A.draw(); assert.deepEqual(titles(h),['FTM · 申請 (506)']); assert.equal(new Set(rowKeys(h)).size,506);
  assert.equal(A.calls.filter(c=>c.lane==='all').length,3);
  assert.ok(A.calls.filter(c=>c.lane==='all').every(c=>['task','link','done'].includes(c.after_lane)));
 } finally { await A.db.close(); }
 const E=await screen({lang:1});
 try{
  await E.put(item('gas','pending'));
  await bulk(E.db,205,'reimburse','sending',Date.now());
  await E.view('todo');
  const h=E.draw();
  assert.deepEqual(titles(h),['FTM · To do (1)','FTM · Link status (showing 200 of 205)']); assert.match(h,/Show more \(5 left\)/);
  assert.doesNotMatch(h.replace(/Fixture [A-Z]/g,''),/[ぁ-んァ-ヶ一-龯]/,'no Japanese left in the English boxes');
 } finally { await E.db.close(); }
});

test('Codex #296 3 on the screen: a server that cannot page says “check the rest in FTM”; a failed page keeps the list and can be tried again',async()=>{
 const A=await screen({dropLane:true});
 try{
  await bulk(A.db,230,'reimburse','sending',Date.now());
  await A.view('todo');
  await A.ctx.W.wrFtmMore('link'); await A.settle();
  assert.equal(A.S.ftmPg.link.nopage,true,'the answer is the first page again (page.lane null)');
  const h=A.draw();
  assert.match(h,/FTM · 連携状況 \(全 230 件中 200 件\)/); assert.match(h,/残りは FTM で確認してください/); assert.doesNotMatch(h,/さらに表示/);
  assert.equal(new Set(rowKeys(h)).size,200,'nothing added twice');
 } finally { await A.db.close(); }
 const B=await screen();
 try{
  await bulk(B.db,230,'reimburse','sending',Date.now());
  await B.view('todo');
  const real=B.ctx.api; B.ctx.api=async()=>{const e=new Error('つながりません');e.code='network';throw e;};
  await B.ctx.W.wrFtmMore('link'); await B.settle();
  let h=B.draw();
  assert.match(h,/続きを読み込めませんでした（つながりません）/); assert.equal(rowKeys(h).length,200);
  assert.match(h,/<button type="button" class="btn btn-secondary btn-sm" data-ftm-more="link" onclick="wrFtmMore\('link'\)">さらに表示（残り 30 件）<\/button>/,'the button stays, ready to try again');
  // a page that overlaps what the screen has (the last row again) or carries a row of another box: each row once, in its own box
  B.ctx.api=async p=>{const j=await real(p);const last=B.S.ftm.rows.filter(r=>r.lane==='link').at(-1);j.rows=[last,{...j.rows[0],lane:'task'},...j.rows];return j;};
  await B.ctx.W.wrFtmMore('link'); await B.settle();
  h=B.draw(); assert.match(h,/FTM · 連携状況 \(230\)/); assert.doesNotMatch(h,/読み込めませんでした/);
  assert.equal(rowKeys(h).length,230); assert.equal(new Set(rowKeys(h)).size,230);
  B.ctx.api=real;
  // an answer for another person or another list is dropped
  await B.view('todo');
  const slow=B.ctx.W.wrFtmMore('link'); B.S.gen++; await slow; await B.settle();
  assert.deepEqual(plain(B.S.ftmMore),{},'a newer list came first: the late page is not added');
  assert.equal(!!(B.S.ftmPg.link||{}).busy,false,'and its “Loading…” does not stay');
 } finally { await B.db.close(); }
});
