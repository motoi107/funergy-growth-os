export const flowKey="funergy.ftm.flow.v1", handoffKey="funergy.ftm.handoff.v1";
export const issuer="https://ftm-crew.m-kubota1984.chatgpt.site/";
export const endpoint="https://tgbhgxzehzeouopklhje.supabase.co/functions/v1/ftm-login";
const opaque=value=>typeof value==="string" && /^[A-Za-z0-9_-]{43}$/.test(value);

export function beginLocal(storage,response,now=Date.now()) {
  if(!opaque(response.state) || !opaque(response.receipt)) throw Error("接続先を確認できませんでした。");
  const url=new URL(response.authorizeUrl);
  const fragment=url.hash.match(/^#plus-login\?(.+)$/);
  const q=new URLSearchParams(fragment?.[1] || "");
  if(url.origin+"/"!==issuer || url.pathname!=="/" || url.search || url.username || url.password ||
    q.size!==2 || q.get("state")!==response.state || !opaque(q.get("challenge"))) throw Error("接続先を確認できませんでした。");
  storage.removeItem(handoffKey);
  storage.setItem(flowKey,JSON.stringify({state:response.state,receipt:response.receipt,expires:now+300000}));
  return url.href;
}

export function consumeCallback(storage,fragment,now=Date.now()) {
  const q=new URLSearchParams(fragment.slice(1));
  const flow=JSON.parse(storage.getItem(flowKey)||"null");
  if(q.size!==2 || !flow || !opaque(flow.receipt) || !opaque(q.get("state")) ||
    !opaque(q.get("code")) || flow.expires<=now || q.get("state")!==flow.state) {
    throw Error("本人確認を始めたタブで開いてください。別の端末やタブで開いた場合は、Funergy＋からもう一度始めてください。");
  }
  storage.removeItem(flowKey);
  storage.setItem(handoffKey,JSON.stringify({state:flow.state,receipt:flow.receipt,code:q.get("code"),expires:Math.min(flow.expires,now+90000)}));
}

export async function edge(data) {
  const r=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
    credentials:"omit",cache:"no-store",redirect:"error",referrerPolicy:"no-referrer",body:JSON.stringify(data),signal:AbortSignal.timeout(12000)});
  const body=await r.json();
  if(!r.ok) throw Object.assign(Error("FTMの接続を確認できませんでした。"),{status:r.status,kind:body?.error});
  return body;
}
