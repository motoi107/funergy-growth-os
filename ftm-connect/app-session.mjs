import {edge,handoffKey} from "./client.mjs";

let closed=false, current=null, timer=null, refreshing=false;
function notice(ja,en) {
  const el=document.querySelector("#login-step-sub");
  if(el) el.textContent=t(ja,en);
}
function findEmployee(id) { return getEmployees().find(e=>String(e.id)===String(id)); }
async function employee(id) {
  let emp=findEmployee(id);
  if(!emp){ await loginBootstrapPull(); emp=findEmployee(id); }
  if(!emp || empBlocked(emp)) throw Error("employee");
  return emp;
}
function locked(message, canRetry) {
  let panel=document.querySelector("#ftm-session-message");
  if(!panel){panel=document.createElement("section");panel.id="ftm-session-message";panel.setAttribute("role","alert");document.body.prepend(panel);}
  const shell=document.querySelector("#app-shell"); if(shell){shell.inert=true;shell.style.visibility="hidden";}
  const text=document.createElement("p");text.textContent=message;
  panel.replaceChildren(text);
  if(canRetry){const retry=document.createElement("button");retry.textContent=t("再接続","Reconnect");retry.onclick=renew;panel.append(retry);}
  const back=document.createElement("a");back.href="/";back.textContent=t("ログイン画面に戻る","Back to sign-in");panel.append(back);
}
function unlocked(){
  if(!document.querySelector("#ftm-session-message"))return;
  document.querySelector("#ftm-session-message").remove();
  const shell=document.querySelector("#app-shell"); if(shell){shell.inert=false;shell.style.removeProperty("visibility");}
}
async function stop() {
  closed=true; clearTimeout(timer);
  document.removeEventListener("visibilitychange",wake);
  const session=current; current=null;
  window._ftmSignedIn=false;
  if(session) { window._hwSession=null; await edge({action:"logout",session}).catch(()=>{}); }
}
function wake(){if(document.visibilityState==="visible") void renew();}
async function renew() {
  if(closed || !current || refreshing || document.visibilityState==="hidden") return;
  const sess=current;
  refreshing=true; clearTimeout(timer);
  try {
    const r=await edge({action:"session",session:sess});
    if(closed || current!==sess) return;
    if(!loginPerson || String(r.emp_id)!==String(loginPerson.id) || !r.token || r.token_exp*1000<=Date.now()) throw Error("changed");
    window._hwSession=r.token; window._hwSessionWarned=false; unlocked();
    timer=setTimeout(renew,Math.max(1000,r.token_exp*1000-Date.now()-45000));
  } catch(err){
    if(!closed && current===sess) {
      window._hwSession=null;
      if(err.status===403){void stop();locked(t("連携が解除されています。もう一度ログインしてください。","Access has ended. Please sign in again."),false);}
      else {locked(t("本人確認の接続を再確認してください。入力中の内容を保っています。","Please reconnect to verify your account. Your form is still open."),true);}
    }
  } finally {refreshing=false;}
}
export async function boot(){
  if(location.hash!=="#ftm-session") return false;
  history.replaceState(null,"",location.pathname);
  const raw=sessionStorage.getItem(handoffKey);sessionStorage.removeItem(handoffKey);
  const screen=document.querySelector("#login-screen");
  if(screen) screen.inert=true;
  window.FUNERGY_FTM={onLogout:stop};
  try {
    if(fgReviewDemo() || curRole || window._authSession || window._hwSession || window._uxLoginBusy || loginPerson) throw Error("existing_session");
    const pending=JSON.parse(raw||"null");
    if(!pending || pending.expires<=Date.now()) throw Error("restart");
    const result=await edge({action:"finish",code:pending.code,state:pending.state,receipt:pending.receipt});
    if(closed) return true;
    if(result.kind==="manager"){
      const emp=await employee(result.emp_id);
      if(closed || curRole || loginPerson || window._authSession || !["ceo","gm","office"].includes(emp.role)) throw Error("manager");
      loginPerson=emp; loginStoreMode=false; loginLocation=empLoginLoc(emp);
      // Existing manager login verifies manager_auth + exact emp_id on the server.
      window.FUNERGY_ML.fromPin();
      return true;
    }
    if(result.kind!=="staff" || !/^[A-Za-z0-9_-]{43}$/.test(result.session||"")) throw Error("restart");
    current=result.session;
    const r=await edge({action:"session",session:current});
    const emp=await employee(r.emp_id);
    if(closed || curRole || loginPerson || window._authSession || !r.token || r.token_exp*1000<=Date.now() ||
      ["ceo","gm","office"].includes(emp.role)) throw Error("inactive");
    loginPerson=emp; loginStoreMode=false; loginLocation=empLoginLoc(emp);
    window._sessionPin=null;window._hwSession=r.token;window._hwSessionWarned=false;window._ftmSignedIn=true;
    finishStaffLogin();
    timer=setTimeout(renew,Math.max(1000,r.token_exp*1000-Date.now()-45000));
    document.addEventListener("visibilitychange",wake);
  } catch {
    await stop();
    notice("FTMでの本人確認を完了できませんでした。同じタブで最初からお試しください。","FTM sign-in could not finish. Please restart in this tab.");
  } finally {if(screen)screen.inert=false;}
  return true;
}
