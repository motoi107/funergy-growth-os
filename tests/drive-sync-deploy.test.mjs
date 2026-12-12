// deploy/drive-sync-guard: the one-file function is the bundle of today's sources; the steps name the version before and how to go back.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const rd = f => fs.readFileSync(new URL('../' + f, import.meta.url));
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const D = 'deploy/drive-sync-guard/';

test('deploy/drive-sync-guard: the bundle of today\'s sources, the steps in order, the way back', () => {
  assert.deepEqual(fs.readdirSync(new URL('../' + D, import.meta.url)).sort(), ['1_関数_drive-sync_index.ts', 'source.json', '手順.md'].sort());
  const src = JSON.parse(rd(D + 'source.json'));
  assert.equal(sha(rd(D + '1_関数_drive-sync_index.ts')), src.bundle_sha256);
  assert.deepEqual(Object.keys(src.sources).sort(), ['supabase/functions/drive-sync/handler.mjs', 'supabase/functions/drive-sync/index.ts']);
  // Any source edited after the bundle was made fails here: build again (esbuild 0.28.2, the options in source.json's note).
  for (const [f, h] of Object.entries(src.sources)) assert.equal(sha(rd(f)), h, `${f} changed after the bundle was built`);
  const b = rd(D + '1_関数_drive-sync_index.ts').toString();
  assert.deepEqual(b.match(/^\s*import\s.*$/gm), null, 'nothing imported: one file');
  for (const k of ['bucket_not_allowed', 'not_drive_sync_file', 'fg_drive_sync', 'email_required', '/rest/v1/manager_auth', 'Deno.serve(createHandler']) assert.ok(b.includes(k), k);
  assert.equal(src.before.sha256, '96002dfe19f9fe1a314aaf0c5917bfc7a0d0e51bb60787cd364fdd8eaeb117cb');
  const steps = rd(D + '手順.md').toString();
  for (const k of ['Verify JWT は OFF のまま', src.before.source, '戻す：', '試しのファイルは作らない', 'アプリ 1266 を先に公開']) assert.ok(steps.includes(k), k);
  assert.ok(steps.indexOf('0. **アプリ 1266 を先に公開**') < steps.indexOf('1. **Edge Functions → drive-sync**'));
});
