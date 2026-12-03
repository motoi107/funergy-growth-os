import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const html=readFileSync(new URL('../index.html', import.meta.url),'utf8');
const source=html.split('/* ==== FUNERGY_FTM_LOGIN_ENTRY ==== */')[1].split('/* ==== FUNERGY_FTM_LOGIN_ENTRY end ==== */')[0];
async function render({status=200,mime='application/json',data,offline=false,review=false,origin='https://funergy-plus.com'}={}){
  const link={style:{display:'none'},hidden:true},calls=[];
  await vm.runInNewContext(source,{
    fgReviewDemo:()=>review,window:{location:{origin}},document:{getElementById:()=>link},
    fetch:async(url,opts)=>{calls.push({url,...opts});if(offline)throw Error('offline');return new Response(JSON.stringify(data??{version:1,enabled:true}),{status,headers:{'content-type':mime}});}
  });
  return {calls,link};
}
test('ready private receiver exposes same-origin login entry; no bearer, cache or redirect',async()=>{
  const {calls,link}=await render();assert.deepEqual(calls,[{url:'/ftm-connect/status.json',cache:'no-store',credentials:'omit',redirect:'error'}]);assert.equal(link.hidden,false);
  assert.match(html,/id="ftm-personal-login"[^>]+href="\/ftm-connect\/"[^>]+hidden/);
});
test('no receiver, partial deployment, shared review or other origin leaves login options as-is',async()=>{
  for(const opts of [{status:404},{mime:'text/html'},{data:{enabled:true}},{data:{version:1,enabled:false}},{offline:true},{review:true},{origin:'https://preview.invalid'}]){
    const {link,calls}=await render(opts);assert.equal(link.hidden,true);if(opts.review||opts.origin)assert.equal(calls.length,0);
  }
});
