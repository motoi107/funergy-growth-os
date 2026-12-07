import { createHandler } from './handler.mjs';

const url = Deno.env.get('SUPABASE_URL')!;
const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
Deno.serve(createHandler({
  token: Deno.env.get('FTM_BENEFITS_TOKEN'),
  rpc: (body: unknown) => fetch(new URL('/rest/v1/rpc/ftm_benefits_op', url), {
    method: 'POST',
    headers: {apikey: service, Authorization: 'Bearer ' + service, 'Content-Type': 'application/json'},
    body: JSON.stringify({body}),
    redirect: 'error',
  }),
}));
