// Creates a private Unix-socket-only cluster. No external DSN or live data is accepted.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {readFileSync, mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const bin=process.env.FTM_TEST_PG_BIN;
test('PostgreSQL serializes FTM and Plus legacy writers in either order, including the first receipt',
 {skip:!bin && 'Set FTM_TEST_PG_BIN to installed PostgreSQL binaries',timeout:45000},async()=>{
 const dir=mkdtempSync('/tmp/ftm-benefits-test-'), dbDir=join(dir,'data'), env={PATH:process.env.PATH,LANG:'C',LC_ALL:'C'};
 const args=['-X','-qAt','-v','ON_ERROR_STOP=1','-h',dir,'-U','fixture','-d','postgres','-p','57485'];
 function exec(tool,argv,input){
   const r=spawnSync(join(bin,tool),argv,{env,encoding:'utf8',input});
   assert.equal(r.status,0,r.stderr || r.stdout || String(r.error));return r.stdout;
 }
 function session(name){
   const child=spawn(join(bin,'psql'),args,{env:{...env,PGAPPNAME:name}});let out='',err='';
   child.stdout.on('data',v=>{out+=v;});child.stderr.on('data',v=>{err+=v;});
   const done=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>resolve({code,out,err}));});
   return {child,done,ready:()=>out.includes('fixture_ready')};
 }
 const clients=[];
 async function until(check){
   const untilAt=Date.now()+5000;while(!check()){assert.ok(Date.now()<untilAt,'lock observation timed out');await delay(25);}
 }
 const ftm=(id,date)=>"select public.ftm_benefits_op('"+JSON.stringify({operation:'recordApproval',requestId:id,
   employeeId:'fixture-a',approvedBy:'fixture-gm',approvedAt:'2026-10-31T10:00:00Z',days:[{date,type:'sick',units:1}]})+"'::jsonb);";
 const legacy=(id,date)=>"insert into app_state values ('spl_my_vacations_Fixture A','"+JSON.stringify([{id,employee:'Fixture A',
     startDate:date,endDate:date,status:'承認',type:'傷病休暇'}])+"'::jsonb) on conflict(key) do update set value=excluded.value;";
 let running=false;
 try{
   exec('initdb',['-D',dbDir,'-U','fixture','--auth=trust','--no-locale','-E','UTF8']);
   exec('pg_ctl',['-D',dbDir,'-l',join(dir,'server.log'),'-o',"-c listen_addresses='' -c unix_socket_directories="+dir+" -c port=57485",'-w','start']);running=true;
   const schema=readFileSync(new URL('./fixtures/ftm-benefits-schema.sql',import.meta.url),'utf8');
   const migration=readFileSync(new URL('../supabase/migrations/20261227110000_ftm_benefits.sql',import.meta.url),'utf8');
   exec('psql',args,schema+'\n'+migration);
   const races=[[ftm('first','2026-02-01'),legacy('legacy','2026-02-01')],[legacy('earlier','2026-03-01'),ftm('other','2026-03-01')]];
   for(const [winner,loser] of races){
     const a=session('fixture_winner');clients.push(a.child);
     a.child.stdin.write('begin;\n'+winner+'\n\\echo fixture_ready\n');await until(a.ready);
     const b=session('fixture_waiter');clients.push(b.child);b.child.stdin.end(loser+'\n');
     await until(()=>exec('psql',args,"select count(*) from pg_stat_activity where application_name='fixture_waiter' and lower(wait_event)='advisory'").trim()==='1');
     a.child.stdin.end('commit;\n');assert.equal((await a.done).code,0);
     const r=await b.done;assert.notEqual(r.code,0);assert.match(r.err,/date_conflict/);
   }
   assert.equal(exec('psql',args,'select count(*) from ftm_benefits_private.receipts').trim(),'1');
 }finally{
   for(const c of clients) if(c.exitCode===null) c.kill();
   if(running)exec('pg_ctl',['-D',dbDir,'-m','immediate','-w','stop']);
   rmSync(dir,{recursive:true,force:true});
 }
});
