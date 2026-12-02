import {beginLocal,consumeCallback,edge} from "./client.mjs";
const fragment=location.hash;
history.replaceState(null,"","/ftm-connect/");
const start=document.querySelector("#start"),open=document.querySelector("#open"),text=document.querySelector("#status");
async function run(){
  if(localStorage.getItem("fg_env")==="review") throw Error("審査用環境ではこの接続を利用できません。");
  if(fragment && fragment!=="#pilot"){consumeCallback(sessionStorage,fragment);location.replace("/#ftm-session");return;}
  const r=await fetch("./status.json",{cache:"no-store",redirect:"error"});
  if(!r.ok || (!(await r.json()).enabled && fragment!=="#pilot")) throw Error("本部で連携を準備しています。現在のログイン方法は引き続き使えます。");
  text.textContent="招待された社員本人のFTMアカウントで確認します。";
  start.hidden=false;
}
start.addEventListener("click",async()=>{
  start.disabled=true;
  try { const result=await edge({action:"begin"}); open.href=beginLocal(sessionStorage,result);
    start.hidden=true;open.hidden=false;text.textContent="FTMで本人の名前を確認して続けてください。";open.focus(); }
  catch {text.textContent="接続できませんでした。時間をおいてお試しください。";start.disabled=false;}
});
run().catch(e=>text.textContent=e.message);
