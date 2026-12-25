import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { createHandler } from '../supabase/functions/work-requests/handler.mjs';

const source = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const functions = ['benefitElig','ftmLegacyBenefitElig','ftmLegacyNotice','ftmManagerRequest','ftmOldPinServer','ftmHrTotals','renderHR','openBenefitManualModal'];
const script = functions.map(name => {
  const start = source.indexOf('function ' + name + '(');
  assert.notEqual(start, -1);
  const async = source.slice(start-6,start)==='async ' ? 'async ' : '';
  return async + source.slice(start,source.indexOf('\n}',start)+2);
}).join('\n');
const err = code => Object.assign(new Error(code),{code});
const settle = () => new Promise(resolve=>setImmediate(resolve));
const yr = 2027;
const dt = '2027-01-02';
const grade = {id:'ID01',name:'Staff Fixture',grade:'G4',role:'test',status:'在籍'};
function ui() {
  const status={}, hint={}, input={value:'0.5',previousElementSibling:{querySelector:()=>hint}};
  const start={isConnected:true,value:dt,addEventListener(type,fn){this.onchange=fn;}};
  const nodes={'v-start':start,'ftm-benefit-status':status,'v-bd-有給休暇':input};
  const ctx={
    document:{getElementById:id=>nodes[id]},t:(ja)=>ja,console,Response,
    _ftmHr:null, _hrYear:yr,curPage:'hr',curRole:'gm',SUPABASE_URL:'https://test.invalid',
    supaHeaders:x=>x,managerSessionAllowed:()=>true,
    ghToday:()=>dt,getEmployees:()=>[grade],_curEmp:()=>grade,benefitGradeOn:(e)=>({g:e.grade,src:'master'}),
    gradeNum:g=>Number(g.slice(1)),benefitMinGradeOn:()=>3,benefitAdjust:()=>0, benefitUsed:()=>1, benefitManualUsed:()=>0,
    getBenefitManual:()=>({}), escapeHtml:String, renderPage:()=>{}, vacBreakdownPreview:()=>{},
    BENEFITS:[{key:'paid',type:'有給休暇',label:'有給休暇',days:5}], STORES:[], window:{_hwSession:'test-pin'},
  };
  vm.createContext(ctx); vm.runInContext(script,ctx);
  return {ctx,start,input,hint,status};
}
const missing=(fn)=>Response.json({code:'PGRST202',message:'Could not find the function public.'+fn+'(p_year) in the schema cache'},{status:404});
test('old HR totals keep real local rows, known account conflicts hide numbers, tagged errors show no false empty list',async()=>{
  const {ctx}=ui();ctx.window._authSession={access_token:'fixture'};
  ctx.fetch=async()=>missing('ftm_benefits_hr_year');
  assert.equal(ctx.ftmHrTotals(yr).state,'loading');await settle();
  assert.equal(ctx.ftmHrTotals(yr).state,'legacy');
  let html=ctx.renderHR();assert.match(html,/Staff Fixture/);assert.match(html,/未反映/);assert.match(html,/消化状況 — G3・S3以上 1名/);
  ctx._ftmHr=null;ctx.fetch=async()=>Response.json({code:'42501',message:'denied'},{status:403});
  ctx.ftmHrTotals(yr);await settle();html=ctx.renderHR();assert.doesNotMatch(html,/0名|Staff Fixture|手動消化の入力/);assert.match(html,/取得できません/);
  ctx._ftmHr=null;ctx.fetch=async()=>Response.json([{employee_id:grade.id,kind:'identity_review'}]);
  ctx.ftmHrTotals(yr);await settle();html=ctx.renderHR();
  assert.match(html,/社員IDと氏名の照合が必要/);assert.equal(html.match(/Staff Fixture/g).length,1);
  ctx.openModal=s=>{html=s;};ctx.getBenefitManual=()=>({[yr]:{[grade.name]:{paid:{d:123.5,memo:'hidden'}}}});
  ctx.openBenefitManualModal();assert.doesNotMatch(html,/Staff Fixture|123.5|hidden/);
});
test('work-requests exposes the feature and maps only the target missing SQL RPC to benefits_old',async()=>{
  const messages={missing:{code:'PGRST202',message:'Could not find the function public.wr_ftm_benefits_self(p) in the schema cache'},denied:{code:'P0001',message:'identity_unavailable'}};
  let mode='missing';
  const handler=createHandler({env:key=>({SUPABASE_URL:'https://test.invalid',SUPABASE_SERVICE_ROLE_KEY:'test'})[key],
    fetch:async url=>String(url).endsWith('/wr_ftm_benefits_self') ? Response.json(messages[mode],{status:mode==='missing'?404:400}) : Response.json({me:{emp:grade.id}}),
    verifyPin:async tok=>tok==='fixture'?{emp_id:grade.id,name:grade.name}:null});
  const api=async action=>{let r=await handler(new Request('https://test.invalid/api',{method:'POST',body:JSON.stringify({pin_session:'fixture',action,year:yr})}));return r.json();};
  assert.equal((await api('whoami')).ftm_benefits,true);
  assert.equal((await api('benefits_self')).error,'benefits_old');mode='denied';
  assert.notEqual((await api('benefits_self')).error,'benefits_old');
});

test('only a verified older HR PIN role can display the legacy totals, and signing out clears the prior snapshot', async()=>{
  const {ctx}=ui();
  ctx.window.wrAPI=async()=>({me:{emp:grade.id,role:'gm'},fn:14});ctx.ftmHrTotals(yr);await settle();
  assert.equal(ctx.ftmHrTotals(yr).state,'legacy');assert.match(ctx.renderHR(),/Staff Fixture/);
  ctx.window._hwSession='different-fixture';ctx.window.wrAPI=async()=>({me:{emp:'fixture-other',role:'crew'},fn:14});
  ctx.ftmHrTotals(yr);await settle();assert.equal(ctx.ftmHrTotals(yr).state,'signin');assert.doesNotMatch(ctx.renderHR(),/Staff Fixture/);
  ctx.window._hwSession=null;assert.equal(ctx.ftmHrTotals(yr).state,'signin');
});

test('v1281: the leave form of Funergy+ is gone (leave is asked for in FTM); the HR totals and the manual use stay',()=>{
  for(const n of ['ftmVacationHints','ftmPinBalance','openVacationModal','submitVacation','renderVacation']) assert.ok(!source.includes('function '+n+'('),n);
  for(const n of ['renderHR','openBenefitManualModal','ftmHrTotals','leaveLogHtml']) assert.ok(source.includes('function '+n+'('),n);
});
