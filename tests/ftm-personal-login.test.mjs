import assert from "node:assert/strict";
import test from "node:test";
import { createHandler,assertFtmStaffMark } from "../supabase/functions/ftm-login/core.mjs";
import {beginLocal,consumeCallback,flowKey,handoffKey} from "../ftm-connect/client.mjs";
const origin="https://funergy-plus.com", binding="b".repeat(43);
const sha=async s=>Buffer.from(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))).toString("base64url");
function fixture(){
  const tx=new Map(),sessions=new Map(),marks=new Map();let checker=true,role="staff",now=1700000000000;
  const emp="emp-fixture",identity={subject:"fixture-subject",employee:emp,binding,expires:now+7200000};
  let challenge="";
  const ftm=async (op,p)=>{
    if(op==="token"){
      assert.equal(p.code,"c".repeat(43));assert.equal(await sha(p.verifier),challenge);
      return identity;
    }
    assert.equal(p.binding,binding);
    return {...identity,active:checker};
  };
  const store=async(op,p)=>{
    if(op==="begin")tx.set(p.state,{...p});
    else if(op==="take"){
      const a=tx.get(p.state); if(!a||a.receipt!==p.receipt||a.expires<=now)return null;
      tx.delete(p.state);return a;
    }else if(op==="employee")return p.employee===emp?{name:"Test employee",kind:role}:null;
    else if(op==="session_new")sessions.set(p.hash,{...p,active:true});
    else if(op==="session")return sessions.get(p.hash);
    else if(op==="mark")marks.set(p.mark,p.hash);
    else if(op==="mark_lookup")return sessions.get(marks.get(p.mark));
    else if(op==="logout"&&sessions.has(p.hash))sessions.get(p.hash).active=false;
    return true;
  };
  const signed=new Map();
  const deps={store,ftm,signMark:async claims=>{const token="test-only-"+claims.jti;signed.set(token,claims);return token;},
    verifyMark:async token=>signed.get(token),enabled:true,now:()=>now};
  const call=async (input,opts={})=>{const r=await createHandler({...deps,...opts})(new Request("https://private.invalid",{
    method:"POST",headers:{origin,"Content-Type":"application/json"},body:JSON.stringify(input)}));
    const body=await r.json();if(input.action==="begin"&&body.authorizeUrl)challenge=new URLSearchParams(new URL(body.authorizeUrl).hash.split("?")[1]).get("challenge");
    return {s:r.status,b:body};};
  return {call,deps,tx,sessions,setRole:x=>role=x,setAccess:x=>checker=x,advance:s=>now+=s};
}
const fin=b=>({action:"finish",state:b.state,receipt:b.receipt,code:"c".repeat(43)});
test("unconfigured signer, origin and expiring single-use browser-bound finish",async()=>{
  const f=fixture();
  assert.equal((await f.call({action:"begin"},{signMark:null})).s,503);
  const {b}=await f.call({action:"begin"});
  assert.equal(b.state.length,43);assert.equal(b.receipt.length,43);
  assert.equal((await f.call({...fin(b),receipt:"x".repeat(43)})).s,409);
  const {b:grant}=await f.call(fin(b));assert.equal(grant.kind,"staff");
  assert.equal((await f.call(fin(b))).s,409);
  const first=await f.call({action:"session",session:grant.session});assert.equal(first.b.emp_id,"emp-fixture");assert.ok(first.b.token);assert.equal(first.b.binding,undefined);
  const verified=await f.deps.verifyMark(first.b.token);
  await assertFtmStaffMark(first.b.token,verified,f.deps);
  await assert.rejects(assertFtmStaffMark(first.b.token,verified,{...f.deps,enabled:false}));
  await assert.rejects(assertFtmStaffMark("unknown-ftm-mark",verified,f.deps));
  await assertFtmStaffMark("regular-signed-mark",{emp_id:"emp-fixture"},f.deps);
  assert.equal((await f.call({action:"session",session:grant.session},{verifyMark:async()=>({via:"lost"})})).s,503);
  f.setAccess(false);
  await assert.rejects(assertFtmStaffMark(first.b.token,verified,f.deps));
  assert.equal((await f.call({action:"session",session:grant.session})).s,403);
  f.setAccess(true);await f.call({action:"logout",session:grant.session});
  await assert.rejects(assertFtmStaffMark(first.b.token,verified,f.deps));
  const {b:other}=await f.call({action:"begin"});f.advance(300001);assert.equal((await f.call(fin(other))).s,409);
});
test("manager receives only a reference to existing independent manager authentication",async()=>{
  const f=fixture();f.setRole("manager");
  const {b}=await f.call({action:"begin"});
  assert.deepEqual((await f.call(fin(b))).b,{kind:"manager",emp_id:"emp-fixture"});
});
test("receiver clears one-time state and rejects callback in unrelated tab and external destinations",async()=>{
  const mk=()=>{const m=new Map();return {getItem:k=>m.get(k),setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)};};
  const f=fixture(),s=mk(),{b}=await f.call({action:"begin"});
  assert.throws(()=>beginLocal(s,{...b,authorizeUrl:b.authorizeUrl.replace("ftm-crew.m-kubota1984.chatgpt.site","evil.invalid")}));
  beginLocal(s,b);
  const fragment="#code="+"c".repeat(43)+"&state="+b.state;
  assert.throws(()=>consumeCallback(mk(),fragment));
  assert.throws(()=>consumeCallback(s,fragment+"&state="+b.state));
  consumeCallback(s,fragment);assert.equal(s.getItem(flowKey),undefined);
  assert.deepEqual(JSON.parse(s.getItem(handoffKey)).receipt,b.receipt);
  assert.throws(()=>consumeCallback(s,fragment));
});

test("only FTM marks reach the session store; the FTM answer is reused briefly, logout and an ended session apply at once",async()=>{
  const f=fixture();const calls=[];const store=f.deps.store;const counted={...f.deps,store:async(op,p)=>{calls.push(op);return store(op,p);},cache:new Map(),cacheMs:30000};
  const {b}=await f.call({action:"begin"});const {b:grant}=await f.call(fin(b));
  const {b:mark}=await f.call({action:"session",session:grant.session});
  const verified=await f.deps.verifyMark(mark.token);
  // An existing PIN / device mark: verified elsewhere, no lookup at all
  await assertFtmStaffMark("v1.regular.mark",{emp_id:"emp-fixture",name:"x"},counted);
  assert.deepEqual(calls,[]);
  let ftmChecks=0;const ftm=counted.ftm||f.deps.ftm;const withCount={...counted,ftm:async(op,p)=>{if(op==="check")ftmChecks++;return f.deps.ftm(op,p);}};
  await assertFtmStaffMark(mark.token,verified,withCount);await assertFtmStaffMark(mark.token,verified,withCount);
  assert.equal(ftmChecks,1,"the FTM answer is reused within the window");
  f.advance(31000);await assertFtmStaffMark(mark.token,verified,withCount);assert.equal(ftmChecks,2);
  f.setAccess(false);await assertFtmStaffMark(mark.token,verified,withCount);   // still within the short window
  f.advance(31000);await assert.rejects(assertFtmStaffMark(mark.token,verified,withCount),"an ended invitation is refused after the window");
  f.setAccess(true);
  await f.call({action:"logout",session:grant.session});
  await assert.rejects(assertFtmStaffMark(mark.token,verified,withCount),"logout is refused at once, even within the window");
  await assert.rejects(assertFtmStaffMark(mark.token,{...verified,emp_id:"someone-else"},withCount),"another employee is refused");
  await assert.rejects(assertFtmStaffMark(mark.token,{...verified,jti:"short"},withCount));
  await assert.rejects(assertFtmStaffMark(mark.token,verified,{...withCount,enabled:false}));
});
test("connection check: only an email-signed-in CEO or GM, sent by the server to FTM",async()=>{
  const f=fixture();const sent=[];
  const ftm=async(op,p)=>{if(op==="ready"){sent.push(p);return {ok:true};}return f.deps.ftm(op,p);};
  const as=role=>({who:async auth=>auth==="Bearer good-session-token"?(role?{role,emp:"e1"}:null):null,ftm});
  const ready=async(opts,auth)=>{const r=await createHandler({...f.deps,...opts})(new Request("https://private.invalid",{method:"POST",
    headers:{origin,"Content-Type":"application/json",...(auth?{authorization:auth}:{})},body:JSON.stringify({action:"ready"})}));return r.status;};
  assert.equal(await ready(as("gm"),"Bearer good-session-token"),200);
  assert.equal(await ready(as("ceo"),"Bearer good-session-token"),200);
  assert.equal(sent.length,2);assert.deepEqual(sent[0],{});
  for(const role of ["office","am","staff",null]) assert.equal(await ready(as(role),"Bearer good-session-token"),403);
  assert.equal(await ready(as("gm"),undefined),403);
  assert.equal(await ready(as("gm"),"Bearer other-token"),403);
  assert.equal(await ready({...as("gm"),enabled:false},"Bearer good-session-token"),503);
  assert.equal(sent.length,2);
  const pre=await createHandler(f.deps)(new Request("https://private.invalid",{method:"OPTIONS",headers:{origin}}));
  assert.match(pre.headers.get("access-control-allow-headers"),/Authorization/);
});
test("connection key: the Edge secret when set, else the Vault key read by the service role; read again after a while",async()=>{
  const {runtimeLoader,serveHandler}=await import("../supabase/functions/ftm-login/core.mjs");
  const hex="0123456789abcdef".repeat(4), other="fedcba9876543210".repeat(4);
  const base={SUPABASE_URL:"https://db.invalid",SUPABASE_SERVICE_ROLE_KEY:"service-fixture",SUPABASE_ANON_KEY:"anon-fixture",FTM_PROTECTED_ROUTES_READY:"1"};
  const realFetch=globalThis.fetch;let vault={status:200,body:{key:hex}};const rpc=[],sentKeys=[];
  globalThis.fetch=async(url,init)=>{
    if(String(url)==="https://db.invalid/rest/v1/rpc/ftm_login_op"){rpc.push(JSON.parse(init.body));
      assert.equal(init.headers.authorization,"Bearer service-fixture");
      return new Response(JSON.stringify(vault.body),{status:vault.status});}
    if(String(url).startsWith("https://ftm-crew.m-kubota1984.chatgpt.site/api/plus/")){sentKeys.push(init.headers.authorization);return Response.json({ok:true});}
    throw new Error("unexpected "+url);
  };
  try{
    const sign=async()=>"x",verify=async()=>null;let t=1000;
    const env=o=>n=>o[n];
    // 1. An Edge secret wins; Vault is not read.
    let d=await runtimeLoader(env({...base,FTM_PLUS_CLIENT_SECRET:other}),sign,verify)();
    assert.equal(d.enabled,true);assert.equal(rpc.length,0);
    await d.ftm("ready",{});assert.deepEqual(sentKeys,["Bearer "+other]);
    // 2. No Edge secret: the Vault key, read once and again after keyMs.
    const load=runtimeLoader(env(base),sign,verify,{keyMs:600000,now:()=>t});
    d=await load();assert.equal(d.enabled,true);assert.deepEqual(rpc,[{op:"client_key",p:{}}]);
    await d.ftm("ready",{});assert.equal(sentKeys.at(-1),"Bearer "+hex);
    await load();t+=599000;await load();assert.equal(rpc.length,1,"kept within keyMs");
    vault.body={key:other};t+=2000;d=await load();assert.equal(rpc.length,2);
    await d.ftm("ready",{});assert.equal(sentKeys.at(-1),"Bearer "+other,"a new key takes effect without a redeploy");
    // 3. No key, a malformed key, an unreachable database or no ready switch: not_ready, and the next request tries again.
    const status=async load=>(await serveHandler(load)(new Request("https://x.invalid",{method:"POST",
      headers:{origin:"https://funergy-plus.com","content-type":"application/json"},body:"{}"}))).status;
    for(const body of [{key:null},{key:"ABC"},{}]){vault={status:200,body};assert.equal(await status(runtimeLoader(env(base),sign,verify)),503);}
    vault={status:500,body:{}};const failing=runtimeLoader(env(base),sign,verify);
    assert.equal(await status(failing),503);vault={status:200,body:{key:hex}};
    assert.equal((await failing()).enabled,true,"a failed read is tried again");
    assert.equal((await runtimeLoader(env({...base,FTM_PROTECTED_ROUTES_READY:""}),sign,verify)()).enabled,false);
    assert.equal((await runtimeLoader(env(base),null,null)()).enabled,true,"the key loads; the handler still needs the private signer");
    assert.equal(await status(runtimeLoader(env(base),null,null)),503);
    // Preflight works before anything is ready.
    const pre=await serveHandler(async()=>{throw new Error("down");})(new Request("https://x.invalid",{method:"OPTIONS",headers:{origin:"https://funergy-plus.com"}}));
    assert.equal(pre.status,204);
  } finally {globalThis.fetch=realFetch;}
});
