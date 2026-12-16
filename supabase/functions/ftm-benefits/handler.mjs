// The FTM server supplies its own secret. A Supabase anon or user JWT is insufficient.
const errors = new Set(['identity_unavailable','ineligible','paid_holiday_conflict','date_conflict','request_conflict']);
const reply = (status, body) => Response.json(body, {status, headers:{'Cache-Control':'no-store'}});
async function equalSecret(provided, expected) {
  if (!expected || expected.length < 32 || !provided || provided.length > 1024) return false;
  const hash = s => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  const [left, right] = await Promise.all([hash(provided), hash(expected)]);
  const a = new Uint8Array(left), b = new Uint8Array(right);
  let different = 0;
  for (let i = 0; i < a.length; i++) different |= a[i] ^ b[i];
  return different === 0;
}
async function readBody(request) {
  const reader = request.body?.getReader();
  if (!reader) throw Error('empty');
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let total = 0, text = '';
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > 65536) { await reader.cancel(); throw Error('too_large'); }
    text += decoder.decode(value, {stream:true});
  }
  return JSON.parse(text + decoder.decode());
}
export function createHandler({token, rpc}) {
  return async request => {
    if (request.method !== 'POST') return reply(405, {error:'method'});
    if (!token || token.length < 32) return reply(503,{error:'unavailable'});
    const header = request.headers.get('authorization') || '';
    if (!header.startsWith('Bearer ') || !(await equalSecret(header.slice(7),token))) return reply(401,{error:'unauthorized'});
    if (!request.headers.get('content-type')?.toLowerCase().includes('application/json')) return reply(415,{error:'content_type'});
    let body;
    try { body = await readBody(request); } catch { return reply(400,{error:'invalid_request'}); }
    if (!body || !['balance','validate','recordApproval','workCenter'].includes(body.operation)) return reply(400,{error:'invalid_request'});
    try {
      const result = await rpc(body);
      if (!result.ok) {
        const e = await result.json();
        if (e.code === 'P0001' && errors.has(e.message)) return reply(409,{error:e.message});
        if ((e.code==='P0001' && e.message==='invalid_request') || e.code==='22008' || e.code==='22007') return reply(400,{error:'invalid_request'});
        return reply(503,{error:'unavailable'});
      }
      return reply(200, await result.json());
    } catch { return reply(503,{error:'unavailable'}); }
  };
}
