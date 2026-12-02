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
