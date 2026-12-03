const appOrigin = "https://funergy-plus.com";
const ftmOrigin = "https://ftm-crew.m-kubota1984.chatgpt.site";
const opaque = /^[A-Za-z0-9_-]{43}$/;
const flowMs = 5 * 60_000;
const markSeconds = 180;
const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const newSecret = () => encode(crypto.getRandomValues(new Uint8Array(32)));
const digest = async value => encode(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)));
function fail(status, kind) { throw Object.assign(new Error(kind),{status,kind}); }
function valid(value) { if (typeof value !== "string" || !opaque.test(value)) fail(400,"invalid_request"); return value; }
const out = (data,status=200) => Response.json(data,{status,headers:{
  "Access-Control-Allow-Origin":appOrigin,"Vary":"Origin","Cache-Control":"private, no-store",
  "Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff",
}});
async function requestBody(req) {
  if (!req.headers.get("content-type")?.startsWith("application/json")) fail(415,"invalid_request");
  const r=req.body?.getReader(); if(!r) fail(400,"invalid_request");
  const parts=[]; let bytes=0;
  while(true) { const chunk=await r.read(); if(chunk.done) break;
    bytes+=chunk.value.byteLength; if(bytes>2200){await r.cancel();fail(413,"invalid_request");} parts.push(chunk.value); }
  let body; try {body=JSON.parse(await new Blob(parts).text());} catch {fail(400,"invalid_request");}
  if(!body || Array.isArray(body) || typeof body!=="object") fail(400,"invalid_request");
  return body;
}
async function activeBinding(ftm, binding, expected, now) {
  const r=await ftm("check",{binding});
  if(r.active!==true || r.subject!==expected.subject || r.employee!==expected.employee ||
    !Number.isSafeInteger(r.expires) || r.expires<=now) fail(403,"unavailable_identity");
  return r.expires;
}

// Called by already-authenticated business endpoints after their normal signature and scope check.
// Only marks the private signer issued for an FTM sign-in carry via:"ftm" (a separate signed prefix, so a
// verifier that was not updated refuses them). Those need a live session record, the same employee, a still
// active FTM invitation and a current staff record on every use; other marks were already verified as before.
// The FTM answer is reused for at most cacheMs; logout, an ended session or a changed employee take effect at once.
export async function assertFtmStaffMark(rawMark, verifiedClaims, {store,ftm,enabled,now=Date.now,cache=null,cacheMs=30000}) {
  // verifiedClaims must come from the private signature validator, never decoded browser JSON.
  if(!verifiedClaims || typeof verifiedClaims!=="object") fail(403,"unavailable_identity");
  if(verifiedClaims.via!=="ftm") return; // Existing non-FTM mark, already independently verified.
  if(!enabled || typeof rawMark!=="string" || !opaque.test(verifiedClaims.jti||"")) fail(403,"unavailable_identity");
  const link = await store("mark_lookup",{mark:await digest(rawMark)});
  if(!link || String(verifiedClaims.emp_id)!==link.employee) fail(403,"unavailable_identity");
  if(!link.active || link.expires<=now()) fail(403,"unavailable_identity");
  const hit = cache && cache.get(link.binding);
  if(!(hit && hit.until>now() && hit.employee===link.employee && hit.subject===link.subject)) {
    const until=await activeBinding(ftm,link.binding,link,now());
    if(cache){ if(cache.size>500) cache.clear(); cache.set(link.binding,{until:Math.min(until,now()+cacheMs),employee:link.employee,subject:link.subject}); }
  }
  const account=await store("employee",{employee:link.employee});
  if(account?.kind!=="staff") fail(403,"unavailable_identity");
}

export function createHandler({store,ftm,who=null,staffWho=null,signMark,verifyMark,enabled,now=Date.now}) {
  return async req=>{
    try {
      if(req.headers.get("origin")!==appOrigin) return out({error:"forbidden"},403);
      if(req.method==="OPTIONS") return new Response(null,{status:204,headers:{
        "Access-Control-Allow-Origin":appOrigin,"Access-Control-Allow-Methods":"POST, OPTIONS",
        "Access-Control-Allow-Headers":"Content-Type, Authorization","Vary":"Origin","Cache-Control":"no-store",
      }});
      if(req.method!=="POST") return out({error:"method"},405);
      if(!enabled || typeof signMark!=="function" || typeof verifyMark!=="function") return out({error:"not_ready"},503);
      const d=await requestBody(req);
      if(d.action==="ready") {
        // Connection check to FTM, sent from this server with the shared secret (never from a browser).
        // Only a CEO or GM signed in by email (manager_auth, employee in service) may send it.
        const m = typeof who==="function" ? await who(req.headers.get("authorization")) : null;
        if(!m || !["ceo","gm"].includes(m.role)) fail(403,"forbidden");
        await ftm("ready",{});
        return out({ok:true});
      }
      if(d.action==="embed") {
        // v1250：Funergy＋ の小窓の中の FTM へ（docs/FTM_EMBED_SPEC_JA.md の 3）。いまログインしている本人の印を
        // work-requests の whoami で確かめ（PIN・端末・FTM の印。店舗の共用ログイン・退職は断られる）、その社員 ID で
        // FTM に使い切りのコードを頼む。返すのはコードだけ（社員 ID・名前は返さない）。
        if(typeof d.pin_session!=="string" || d.pin_session.length>4000 || !/^(v1|f1)\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(d.pin_session)) fail(400,"invalid_request");
        valid(d.nonce);
        const me = typeof staffWho==="function" ? await staffWho(d.pin_session) : null;
        if(!me || typeof me.emp!=="string" || !/^[A-Za-z0-9_.:-]{1,64}$/.test(me.emp)) fail(403,"unavailable_identity");
        const r=await ftm("embed-code",{employee:me.emp,via:d.pin_session.startsWith("f1.")?"ftm":"pin",nonce:d.nonce});
        if(!r || !opaque.test(r.code||"") || !Number.isSafeInteger(r.expires) || r.expires<=now()) fail(503,"service_unavailable");
        return out({code:r.code,expires:Math.min(r.expires,now()+60000)});
      }
      if(d.action==="begin") {
        const state=newSecret(), receipt=newSecret(), verifier=newSecret();
        const challenge=await digest(verifier);
        await store("begin",{state,receipt:await digest(receipt),verifier,expires:now()+flowMs});
        return out({state,receipt,authorizeUrl:ftmOrigin+"/#plus-login?"+new URLSearchParams({state,challenge})});
      }
      if(d.action==="finish") {
        valid(d.code);valid(d.state);valid(d.receipt);
        const tx=await store("take",{state:d.state,receipt:await digest(d.receipt)});
        if(!tx) fail(409,"restart");
        const identity=await ftm("token",{code:d.code,verifier:tx.verifier});
        if(!opaque.test(identity.binding||"") || typeof identity.subject!=="string" || !identity.subject ||
          typeof identity.employee!=="string" || !identity.employee || !Number.isSafeInteger(identity.expires) || identity.expires<=now()) fail(403,"unavailable_identity");
        const exp=await activeBinding(ftm,identity.binding,identity,now());
        const account=await store("employee",{employee:identity.employee});
        if(!account) fail(403,"unavailable_identity");
        if(account.kind==="manager") return out({kind:"manager",emp_id:identity.employee});
        if(account.kind!=="staff") fail(403,"unavailable_identity");
        const session=newSecret(), hash=await digest(session);
        const expires=Math.min(identity.expires,exp,now()+8*3600000);
        await store("session_new",{hash,subject:identity.subject,employee:identity.employee,binding:identity.binding,expires});
        return out({kind:"staff",session});
      }
      const hash=await digest(valid(d.session));
      if(d.action==="logout"){await store("logout",{hash});return out({ok:true});}
      if(d.action!=="session") fail(400,"invalid_request");
      const link=await store("session",{hash});
      if(!link?.active || link.expires<=now()) fail(403,"unavailable_identity");
      const until=await activeBinding(ftm,link.binding,link,now());
      const emp=await store("employee",{employee:link.employee});
      if(emp?.kind!=="staff" || !emp.name) fail(403,"unavailable_identity");
      const iat=Math.floor(now()/1000), exp=Math.min(iat+markSeconds,Math.floor(Math.min(until,link.expires)/1000));
      if(exp<=iat) fail(403,"unavailable_identity");
      const claims={emp_id:link.employee,name:emp.name,iat,exp,via:"ftm",jti:newSecret()};
      const token=await signMark(claims);
      if(typeof token!=="string" || !token) fail(503,"not_ready");
      const verified=await verifyMark(token);
      if(!verified || Object.entries(claims).some(([k,v])=>verified[k]!==v)) fail(503,"not_ready");
      await store("mark",{hash,mark:await digest(token),expires:exp*1000});
      return out({kind:"staff",emp_id:link.employee,name:emp.name,token,token_exp:exp});
    } catch(e){return out({error:e.kind||"service_unavailable"},e.status||503);}
  };
}

export function runtimeDeps(env,signMark,verifyMark) {
  const base=env("SUPABASE_URL"), service=env("SUPABASE_SERVICE_ROLE_KEY"), secret=env("FTM_PLUS_CLIENT_SECRET");
  const store=async (op,p)=>{
    const r=await fetch(base+"/rest/v1/rpc/ftm_login_op",{method:"POST",redirect:"error",
      headers:{apikey:service,authorization:"Bearer "+service,"content-type":"application/json"},body:JSON.stringify({op,p}),signal:AbortSignal.timeout(7000)});
    if(!r.ok) fail(503,"service_unavailable");
    return r.json();
  };
  const ftm=async (op,p)=>{
    if(!["token","check","ready","embed-code"].includes(op)) fail(500,"invalid_operation");
    const r=await fetch(ftmOrigin+"/api/plus/"+op,{method:"POST",redirect:"error",
      headers:{authorization:"Bearer "+secret,"content-type":"application/json"},body:JSON.stringify(p),signal:AbortSignal.timeout(7000)});
    // FTM 側にまだ無い（v1250 の embed-code など）：無い道は 404、または FTM のふつうのログインの 401 で答える
    // （12/2 の本番で確かめた）。embed-code が断るときは 403 なので、401 は「まだ無い」と見なす。
    if(r.status===404 || (op==="embed-code" && r.status===401)) fail(503,"not_ready");
    if(!r.ok) fail(r.status>=500?503:403,r.status>=500?"service_unavailable":"unavailable_identity");
    return r.json();
  };
  const anon=env("SUPABASE_ANON_KEY");
  const who=async auth=>{
    if(typeof auth!=="string" || !/^Bearer [A-Za-z0-9._-]{20,4000}$/.test(auth) || auth==="Bearer "+anon || auth==="Bearer "+service) return null;
    const r=await fetch(base+"/auth/v1/user",{headers:{apikey:anon,authorization:auth},redirect:"error",signal:AbortSignal.timeout(7000)});
    if(!r.ok) return null;
    const u=await r.json().catch(()=>null);
    if(!u || typeof u.id!=="string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(u.id)) return null;
    return store("manager",{user:u.id});
  };
  // v1250：いまの Funergy＋ の本人の印を work-requests の whoami に確かめてもらう（secure-state・google-reviews と同じ）。
  // 断られた印（店舗の共用ログイン・期限切れ・退職・書き換え）は null。
  const staffWho=async tok=>{
    const r=await fetch(base+"/functions/v1/work-requests",{method:"POST",redirect:"error",
      headers:{apikey:anon,authorization:"Bearer "+anon,"content-type":"application/json"},body:JSON.stringify({action:"whoami",pin_session:tok}),signal:AbortSignal.timeout(7000)});
    if(r.status===401 || r.status===403){ await r.text().catch(()=>""); return null; }
    if(!r.ok) fail(503,"service_unavailable");
    const j=await r.json().catch(()=>null), me=j && j.me;
    return me && typeof me.emp==="string" ? {emp:me.emp} : null;
  };
  return {store,ftm,who,staffWho,signMark,verifyMark,cache:new Map(),enabled:Boolean(base&&service&&/^[a-f0-9]{64}$/.test(secret||"")&&env("FTM_PROTECTED_ROUTES_READY")==="1")};
}

// The client key is the Edge secret FTM_PLUS_CLIENT_SECRET when one is set; otherwise the Vault secret
// ftm_plus_login_v1, made inside the database and read by the service role through ftm_login_op('client_key')
// (it is never typed, logged or sent to a browser). It is read again after keyMs, so a new key takes effect
// without a redeploy. A failed read leaves the deps unset: the handler answers not_ready and the next request
// tries again. FTM answers stay cached across reloads (assertFtmStaffMark keeps them for 30 s at most).
export function runtimeLoader(env,signMark,verifyMark,{keyMs=10*60_000,now=Date.now}={}) {
  let deps=null, at=0, pending=null;
  const cache=new Map();
  const refresh=()=>{
    pending ||= (async()=>{
      try {
        let key=env("FTM_PLUS_CLIENT_SECRET")||"";
        if(!key && env("SUPABASE_URL") && env("SUPABASE_SERVICE_ROLE_KEY")) {
          const r=await runtimeDeps(env,null,null).store("client_key",{});
          key=typeof r?.key==="string" ? r.key : "";
        }
        const d=runtimeDeps(name=>name==="FTM_PLUS_CLIENT_SECRET" ? key : env(name),signMark,verifyMark);
        d.cache=cache; deps=d; at=now();
        return d;
      } finally { pending=null; }
    })();
    return pending;
  };
  return ()=>{
    if(deps && now()-at<keyMs) return Promise.resolve(deps);
    // v1251：読み直しの時期でも、前の鍵で答えながら裏で読み直す（10 分ごとに 1 人を待たせない）。新しい鍵は次の頼みから。
    if(deps) { refresh().catch(()=>{}); return Promise.resolve(deps); }
    return refresh();
  };
}

// Deno.serve entry: a request waits for the deps (the first one, or after keyMs); a failed read is not_ready.
export function serveHandler(load) {
  // v1251：起動したらすぐ鍵を読み始める。CORS の下見（OPTIONS）は鍵を待たずに答える（origin の確かめは同じ）。
  // 小窓を初めて開くとき、下見と本番の頼みのあいだに鍵の読み込みが進む（12/2 の本番：起動直後の下見に 3.5 秒）。
  const warm=()=>{ try { const p=load(); if(p && typeof p.catch==="function") p.catch(()=>{}); } catch {} };
  warm();
  return async req=>{
    if(req.method==="OPTIONS") { warm(); return createHandler({enabled:false})(req); }
    let d;
    try { d=await load(); } catch { d={enabled:false}; }
    return createHandler(d)(req);
  };
}
