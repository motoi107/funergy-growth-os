// v1248 の入れる一式（deploy/career-tab-acct-v1248/）：1 ファイルの secure-state が今の部品から作ったもの・cs_tab_cfg と cstab:1 が入っている・
// 鍵や PIN の確かめの中身を含まない・SQL は migrations と同じ・確認の SQL は読むだけ・手順が順番と戻し方（v1247 の 1 ファイル・戻す SQL）を書いている
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const rd = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const D = 'deploy/career-tab-acct-v1248/';

test('the v1248 deploy folder: SQL, the one-file function (up to date), a read-only check and the steps with the way back', () => {
  // v1260 から build() は deploy/inventory-month-v1260/ に書く。v1248 の 1 ファイルは作ったときのまま（sha256 で固定）
  const one = rd(D + '2_関数_secure-state_index.ts');
  assert.equal(crypto.createHash('sha256').update(one).digest('hex'), 'ae106bb717a9ac34cfb44759a9d027cdca449dfd3191549bc17c1bf42d9a18be', 'the v1248 one file is as built');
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
