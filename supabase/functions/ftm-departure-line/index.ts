import { createDeliveryHandler } from './delivery.mjs';

const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const base = Deno.env.get('SUPABASE_URL') ?? '';
const line = Deno.env.get('LINE_CHANNEL_ACCESS_TOKEN') ?? '';

Deno.serve(createDeliveryHandler({
  async rpc(name: string, args: Record<string, unknown>) {
    if (!service || !base) throw new Error('configuration');
    const result = await fetch(base + '/rest/v1/rpc/' + name, {
      method: 'POST', headers: { apikey: service, Authorization: 'Bearer ' + service, 'Content-Type':'application/json' },
      body: JSON.stringify(args), signal: AbortSignal.timeout(5000)
    });
    if (!result.ok) throw new Error('delivery record');
    return result.status===204 ? null : await result.json();
  },
  async stop(masterKey: string, stopKey: string, event: Record<string, unknown>) {
    const result = await fetch('https://ftm-crew.m-kubota1984.chatgpt.site/api/verified-offboarding', {
      method:'POST',redirect:'error',headers:{Authorization:'Bearer '+masterKey,'Content-Type':'application/json','X-FTM-Offboarding-Key':stopKey},
      body:JSON.stringify({stamp:Date.now(),offboardings:[event]}),signal:AbortSignal.timeout(8000)
    });
    if (!result.ok) throw new Error('FTM unavailable');
    return await result.json();
  },
  push(eventId: string, groupId: string, text: string) {
    if (!line) throw new Error('LINE configuration');
    return fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST', headers:{ Authorization:'Bearer '+line, 'Content-Type':'application/json','X-Line-Retry-Key':eventId },
      body:JSON.stringify({to:groupId,messages:[{type:'text',text}]}), signal:AbortSignal.timeout(6000)
    });
  }
}));
