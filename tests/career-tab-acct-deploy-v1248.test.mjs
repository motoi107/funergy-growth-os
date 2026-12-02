// v1248 の入れる一式（deploy/career-tab-acct-v1248/）：1 ファイルの secure-state が今の部品から作ったもの・cs_tab_cfg と cstab:1 が入っている・
// 鍵や PIN の確かめの中身を含まない・SQL は migrations と同じ・確認の SQL は読むだけ・手順が順番と戻し方（v1247 の 1 ファイル・戻す SQL）を書いている
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build, OUT } from '../scripts/build-secure-state-one.mjs';

const rd = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const D = 'deploy/career-tab-acct-v1248/';

test('the v1248 deploy folder: SQL, the one-file function (up to date), a read-only check and the steps with the way back', () => {
  assert.equal(OUT, D + '2_関数_secure-state_index.ts');
  const one = rd(OUT);
  assert.equal(one, build(), 'run node scripts/build-secure-state-one.mjs');
  for (const a of ["CT_KEYS = ['cs_tab_cfg']", 'csTabEntryOk', 'cstab: 1', 'cs_set_preview', 'csset2: 1']) assert.ok(one.includes(a), a);
  assert.ok(!/verifyPin/.test(one), 'no PIN check source in the public file');
  assert.ok(!/SUPABASE_SERVICE_ROLE_KEY\s*=\s*['"]/.test(one), 'no key in the file');
  assert.equal(rd(D + '1_SQL_20261223090000_cs_tab_cfg.sql'), rd('supabase/migrations/20261223090000_cs_tab_cfg.sql'));
  const chk = rd(D + '3_確認_読むだけ.sql');
  assert.ok(!/\b(insert|update|delete|create|drop|alter|grant|revoke)\b/i.test(chk.replace(/--[^\n]*/g, '')), 'the check only reads');
  assert.deepEqual(fs.readdirSync(new URL('../' + D, import.meta.url)).sort(), ['1_SQL_20261223090000_cs_tab_cfg.sql', '2_関数_secure-state_index.ts', '3_確認_読むだけ.sql', '手順.md']);
  const h = rd(D + '手順.md');
  assert.match(h, /① SQL → ② 関数 → アプリ/);
  assert.match(h, /deploy\/career-fixes-v1247\/1_関数_secure-state_index\.ts/);
  assert.match(h, /db\/cs-tab-cfg-rollback\.sql/);
});
