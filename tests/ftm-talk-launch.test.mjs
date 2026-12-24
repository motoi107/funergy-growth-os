import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const script = html.split('/* ==== FUNERGY_FTM_TALK ==== */')[1].split('/* ==== FUNERGY_FTM_TALK end')[0];
const target = 'https://ftm-crew.m-kubota1984.chatgpt.site/?from=funergy-plus#talk';
const own = 'https://funergy-plus.com/';
function setup({desktop=false,blocked=false,store=false,review=false,href=own,sub=null,fetch=undefined,activation=undefined,capacitor=undefined,pilot=false,origin=undefined}={}) {
  const els = new Map(), opens=[], requests=[], links=[], warnings=[], dialogs=[];
  let serviceEvent, replaced, stop;
  function dom(scope) {
    const make = tag => ({
      tag, children:[], style:{}, setAttribute(k,v){this[k]=v;}, removeAttribute(k){delete this[k];},
      appendChild(n){this.children.push(n);if(n.id)els.set(n.id,n);return n;},
      insertBefore(n){return this.appendChild(n);},   // v1280: the button is in the top bar, not over the page
      remove(){els.delete(this.id);}, click(){if(!this.onclick || this.onclick({button:0})!==false)links.push({href:this.href,rel:this.rel,target:this.target,scope});},
      querySelector(){return make('button');}, addEventListener(){}, showModal(){dialogs.push(this);}
    });
    return {body:make('body'),createElement:make,getElementById:id=>els.get(id)??null};
  }
  const document=dom('plus'),shell=document.createElement('section');shell.id='app-shell';document.body.appendChild(shell);
  const window = {_hwSession:'test-personal-proof', Capacitor:capacitor, localStorage:{getItem:k=>pilot&&k==='_ftm_embed_pilot'?'1':null,setItem(){},removeItem(){}}, navigator:{userActivation:activation,serviceWorker:{getRegistration:async()=>({pushManager:{getSubscription:async()=>sub}}),addEventListener(_,cb){serviceEvent=cb;}}},
    location:Object.defineProperty(new URL(href),'origin',{value:origin??new URL(href).origin}),history:{state:{},replaceState(_s,_t,url){replaced=url;}},matchMedia:()=>({matches:desktop}),
    open(url,name,features){if(blocked)return null;const w={opener:window,closed:false,document:dom('popup'),location:{replace(to){w.navigated=to;}},
      close(){w.closed=true;},focus(){w.focused=true;},features};opens.push(w);return w;},
    wrAPI:async msg=>{requests.push(msg);if(msg.action==='wr_receipt_url')return await new Promise(resolve=>{stop=resolve;});}
  };
  const ctx=vm.createContext({window,document,URL,fgReviewDemo:()=>review,curRole:'staff',curStoreLogin:store,t:ja=>ja,escapeHtml:x=>x,
    SUPABASE_URL:'https://example.supabase.co',openModal:markup=>dialogs.push(markup),showToast:msg=>warnings.push(msg),
    setTimeout,clearTimeout,setInterval,clearInterval,AbortController,...(fetch?{fetch}:{})});
  vm.runInContext(script,ctx);
  return {window,els,opens,requests,links,warnings,dialogs,notify:()=>serviceEvent({data:{type:'funergy-chat-open'}}),
    replaced:()=>replaced,respond:r=>stop(r),ctx};
}
test('personal desktop opens isolated reusable popup; work context, drafts, and identity never cross',()=>{
  const x=setup({desktop:true});
  x.window.chatStart();
  const fab=x.els.get('ftm-talk-fab');
  assert.equal(fab.href,target);fab.click();
  assert.equal(x.opens.length,1);assert.equal(x.opens[0].opener,null);assert.match(x.opens[0].features,/width=450/);
  assert.equal(x.links.at(-1).href,target);assert.equal(x.links.at(-1).scope,'popup');
  x.window.chatOpenCase('private-case-id');assert.equal(x.opens.length,1);assert.equal(x.opens[0].focused,true);
  assert.equal(x.window.location.href,own);assert.deepEqual(x.requests,[]);
  x.window.chatReset();assert.equal(x.opens[0].closed,true);assert.equal(x.els.has('ftm-talk-fab'),false);
});
test('mobile, blocked desktop window, and multiple entrypoints use fixed no-opener link',()=>{
  for(const config of [{},{desktop:true,blocked:true}]) {
    const x=setup(config);x.window.chatStart();
    for(const open of [x.window.ftmOpenTalk,x.window.chatOpenCase,x.window.chatOpenLatest,x.window.chatGo]) open('private-id');
    assert.equal(x.links.length,4);
    for(const link of x.links){assert.deepEqual(link,{href:target,rel:'noopener noreferrer',target:'_blank',scope:'plus'});}
    assert.match(x.window.chatWorkTab(),/FTM/);assert.ok(!x.window.chatCaseButton({id:'private-request'}).includes('private-request'));
    assert.equal(x.window.chatUnreadThreads(),null);assert.equal(x.window.chatTabBadge(),'');
  }
});
test('shared store login and review have no production Talk launcher',()=>{
  const x=setup({store:true});x.window.chatStart();x.window.ftmOpenTalk();assert.equal(x.links.length,0);assert.equal(x.els.has('ftm-talk-fab'),false);
  assert.equal(x.window.chatCaseButton({id:'test'}),'');
  const reviewer=setup({review:true});assert.equal(reviewer.window.ftmOpenTalk,undefined);
});
test('legacy link and worker messages offer a user-initiated launch, preserving unrelated URL and form state',()=>{
  const x=setup({href:own+'?chat=1&view=roster#shift'});
  assert.equal(x.replaced(),own+'?view=roster#shift');assert.equal(x.dialogs.length,1);assert.equal(x.opens.length,0);assert.equal(x.links.length,0);
  x.notify();assert.equal(x.dialogs.length,1);
});
test('only old Chat push subscription is removed, even when signout races cleanup',async()=>{
  let revocations=0;
  const x=setup({sub:{endpoint:'https://webpush.example/legacy',unsubscribe:async()=>{revocations++;return true;}}});
  x.window.chatStart();x.window.chatStart();
  await new Promise(r=>setImmediate(r));assert.equal(revocations,1);
  assert.equal(x.requests[0].action,'chat_push_unsub');assert.equal(x.requests[0].endpoint,'https://webpush.example/legacy');
  x.window.chatStart();await new Promise(r=>setImmediate(r));assert.equal(revocations,1);
});
test('legacy receipt remains subject to work-request access; response is discarded after identity changes',async()=>{
  const id='aaaa0000-0000-0000-0000-000000000000',file='https://example.supabase.co/storage/v1/object/sign/chat-files/example';
  const x=setup();const done=x.window.chatReceiptOpen(id);assert.equal(x.requests[0].action,'wr_receipt_url');x.window.chatReset();x.respond({url:file});await done;assert.equal(x.opens[0].closed,true);assert.equal(x.opens[0].navigated,undefined);
  const y=setup();const pass=y.window.chatReceiptOpen(id);y.respond({url:file});await pass;assert.equal(y.opens[0].navigated,file);
});
test('normal app navigation and push click reach FTM without relaying a source identifier',async()=>{
  assert.match(html,/function go\(page\) \{\s*if \(page === 'chat' && typeof window.ftmOpenTalk/);
  assert.match(html,/function ncSetFlt\(f\)\{ if \(f === 'chat' && typeof window.ftmOpenTalk/);
  assert.match(html,/if \(typeof fgReviewDemo === 'function' && !fgReviewDemo\(\)\) return;\s*var FN/);
  assert.match(html,/typeof chatStart==='function'\) chatStart\(\)/);
  const events={},urls=[];
  vm.runInNewContext(sw,{self:{addEventListener:(k,f)=>events[k]=f},clients:{openWindow:url=>{urls.push(url);return Promise.resolve();}}});
  let closed=false;events.notificationclick({notification:{tag:'funergy-chat',data:{chat:1,secret:'unused'},close(){closed=true;}},waitUntil(){}});
  assert.equal(closed,true);assert.deepEqual(urls,[target]);
});

test('SSO entry, readiness and callbacks always bypass the service worker cache',()=>{
  const events={};
  vm.runInNewContext(sw,{self:{registration:{scope:own},addEventListener:(k,f)=>events[k]=f},location:new URL(own),URL});
  for (const pathname of ['/ftm-connect','/ftm-connect/','/ftm-connect/status.json','/ftm-connect/app-session.mjs','/ftm-connect/callback/?code=example']) {
    events.fetch({request:{method:'GET',url:new URL(pathname,own).href,mode:'navigate'},respondWith(){assert.fail('cached SSO path');}});
  }
});

// v1250（Codex 12/2 の事前レビュー）
const flush = () => new Promise(r => setTimeout(r, 0));
const flag = embed => ({ok:true,headers:{get:()=> 'application/json'},json:async()=>({version:1,embed})});
test('v1250: a tap while the embed flag is loading opens nothing, then exactly one correct screen (slow network)',async()=>{
  for (const desktop of [false,true]) {
    let release, asked=0; const x=setup({desktop,fetch:()=>{asked++;return new Promise(r=>{release=r;});}});
    x.window.chatStart();
    const fab=x.els.get('ftm-talk-fab');
    fab.click(); fab.click(); x.window.ftmOpenTalk();
    assert.equal(x.opens.length,0); assert.equal(x.links.length,0); assert.equal(asked,1);
    assert.equal(fab['aria-busy'],'true');
    release(flag(false)); await flush(); await flush();
    if (desktop) { assert.equal(x.opens.length,1); assert.equal(x.links.length,1); assert.equal(x.links[0].scope,'popup'); }
    else { assert.equal(x.opens.length,0); assert.deepEqual(x.links,[{href:target,rel:'noopener noreferrer',target:'_blank',scope:'plus'}]); }
    // 旗が決まったあとは今まで（v1249）のまま
    fab.click(); assert.equal(desktop ? x.opens.length : x.links.length, desktop ? 1 : 2);
  }
});
test('v1250: when the wait used up the tap, the browser would block a window, so offer a tap-to-open dialog instead',async()=>{
  let release; const x=setup({desktop:true,activation:{isActive:false},fetch:()=>new Promise(r=>{release=r;})});
  x.window.chatStart(); x.els.get('ftm-talk-fab').click();
  release(flag(false)); await flush(); await flush();
  assert.equal(x.opens.length,0); assert.equal(x.links.length,0); assert.equal(x.dialogs.length,1);
});
test('v1250: sign-out while waiting for the flag opens nothing for the next person',async()=>{
  let release; const x=setup({desktop:true,fetch:()=>new Promise(r=>{release=r;})});
  x.window.chatStart(); x.els.get('ftm-talk-fab').click(); x.window.chatReset();
  release(flag(false)); await flush(); await flush();
  assert.equal(x.opens.length,0); assert.equal(x.links.length,0); assert.equal(x.dialogs.length,0);
});
test('v1250: the installed app never uses the embedded window (web only), even with the pilot mark',()=>{
  for (const capacitor of [{isNativePlatform:()=>true}]) {
    let asked=0; const x=setup({desktop:true,pilot:true,capacitor,fetch:()=>{asked++;return new Promise(()=>{});}});
    x.window.chatStart(); x.els.get('ftm-talk-fab').click();
    assert.equal(asked,0); assert.equal(x.opens.length,1); assert.equal(x.links[0].scope,'popup');
  }
  for (const href of ['capacitor://localhost/','https://localhost/']) {
    const x=setup({href,origin:href.slice(0,-1),pilot:true,fetch:()=>{throw Error('no fetch');}}); x.window.chatStart(); x.els.get('ftm-talk-fab').click();
    assert.deepEqual(x.links,[{href:target,rel:'noopener noreferrer',target:'_blank',scope:'plus'}]);
  }
  assert.match(script,/frame-ancestors|installed\(\)/);
});
