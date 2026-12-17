// v1260 の入れる一式（deploy/inventory-month-v1260/）：1 ファイルの secure-state が今の部品から作ったもの（古くない）・inv_unlock と invul:1 と
// GM だけ（UI案113 の 1＝A）が入っている・鍵や PIN の確かめの中身を含まない・SQL は migrations と同じ・確認の SQL は読むだけ・
// 手順が順番・前の関数のあいだの動き・本番に今ある 12 月分・戻し方（v1248 の 1 ファイル・戻す SQL）を書いている
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { syntaxCheck } from '../scripts/build-secure-state-one.mjs';

const rd = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const D = 'deploy/inventory-month-v1260/';

test('the v1260 deploy folder: SQL, the one-file function (built from the current parts), a read-only check and the steps with the way back', () => {
  // v1269 から build() は deploy/pl-annual-v1269/ に書く。v1260 の 1 ファイルは作ったときのまま（sha256 で固定）
  const one = rd(D + '2_関数_secure-state_index.ts');
  assert.equal(crypto.createHash('sha256').update(one).digest('hex'), 'bd2cca027b35bd6de5eaa46c2511e26451df4ef47b7600f01e6191cc6ab056d4', 'the v1260 one file is as built');
  syntaxCheck(one);
  for (const a of ["IU_KEY = 'inv_unlock'", "INV_UNLOCK_ROLES = ['gm']", 'inv_unlock: invUnlock', 'invul: 1', 'cstab: 1', "CT_KEYS = ['cs_tab_cfg']"]) assert.ok(one.includes(a), a);
  assert.ok(!/INV_UNLOCK_ROLES = \[[^\]]*ceo/.test(one), 'CEO cannot open early (UI案113 の 1＝A)');
  assert.ok(!/verifyPin/.test(one), 'no PIN check source in the public file');
  assert.ok(!/SUPABASE_SERVICE_ROLE_KEY\s*=\s*['"]/.test(one), 'no key in the file');
  assert.equal(rd(D + '1_SQL_20261227090000_inv_unlock_guard.sql'), rd('supabase/migrations/20261227090000_inv_unlock_guard.sql'));
  const chk = rd(D + '3_確認_読むだけ.sql');
  assert.ok(!/\b(insert|update|delete|create|drop|alter|grant|revoke|truncate)\b/i.test(chk.replace(/--[^\n]*/g, '')), 'the check only reads');
  assert.match(chk, /ss_guard_key\('inv_unlock'\)/); assert.match(chk, /ss_guard_key\('cs_tab_cfg'\)/);
  assert.deepEqual(fs.readdirSync(new URL('../' + D, import.meta.url)).sort(), ['1_SQL_20261227090000_inv_unlock_guard.sql', '2_関数_secure-state_index.ts', '3_確認_読むだけ.sql', '手順.md']);
  const h = rd(D + '手順.md');
  assert.match(h, /① SQL → ② 関数 → アプリ/);
  assert.match(h, /v1260 になるまで前倒しできません/, 'what the app does while the function is older');
  assert.match(h, /本番に今ある 12 月分/);
  assert.match(h, /deploy\/career-tab-acct-v1248\/2_関数_secure-state_index\.ts/);
  assert.match(h, /db\/inv-unlock-guard-rollback\.sql/);
  assert.ok(fs.existsSync(new URL('../db/inv-unlock-guard-rollback.sql', import.meta.url)));
  // アプリの言葉と同じ（前の版の関数のとき）
  assert.ok(rd('index.html').includes('サーバー（関数 secure-state）が v1260 になるまで前倒しできません。'));
});
