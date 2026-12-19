import { createHandler } from './handler.mjs';

// usage-beat（v1267・UI案116 の段階①）：アプリの使われ方の区間を、名前を残さずに受け取る。仕様：docs/USAGE_RECORD_V1267_JA.md
// Verify JWT は OFF（関数の中で確かめる）。PIN のログインの印は work-requests の whoami に確かめてもらう（PIN を確かめるコードは入れない）。
// 鍵は入っていない（Supabase が入れる SUPABASE_URL・SUPABASE_SERVICE_ROLE_KEY・SUPABASE_ANON_KEY だけ）。このファイルのまま貼ってよい。
Deno.serve(createHandler({ env: (key: string) => Deno.env.get(key) }));
