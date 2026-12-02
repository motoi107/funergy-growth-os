// v1247 の入れる一式（deploy/career-fixes-v1247/）：1 ファイルの secure-state が今の部品から作ったもの・新しい頼みと印が入っている・
// 鍵や PIN の確かめの中身を含まない・手順が関数の 1 ファイルと戻し方（v1246 の 1 ファイル）を書いている。SQL は無い（v1246 の SQL は入れたもの）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const rd = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const D = 'deploy/career-fixes-v1247/';

test('the v1247 deploy folder: the one-file function is up to date and the steps name it and the way back', () => {
  // v1248 から build() は deploy/career-tab-acct-v1248/ に書く。v1247 の 1 ファイルは作ったときのまま（sha256 で固定）
  const one = rd(D + '1_関数_secure-state_index.ts');
  assert.equal(crypto.createHash('sha256').update(one).digest('hex'), '5547b48c1af9d969631124cb3740c4c44a03045e29c5c2eb19293b8c0961a1ee', 'the v1247 one file is as built');
  for (const a of ['cs_set_preview', 'csSetPreview', 'careerGhPlan', 'cs4LogOut', 'replaced', 'csset2: 1', 'cs_set_migrate', 'csset: 1', 'cs4self: 1']) assert.ok(one.includes(a), a);
  assert.ok(!/verifyPin/.test(one), 'no PIN check source in the public file');
  assert.ok(!/SUPABASE_SERVICE_ROLE_KEY\s*=\s*['"]/.test(one), 'no key in the file');
  const files = fs.readdirSync(new URL('../' + D, import.meta.url)).sort();
  assert.deepEqual(files, ['1_関数_secure-state_index.ts', '手順.md'], 'no SQL in this release');
  const h = rd(D + '手順.md');
  assert.match(h, /1_関数_secure-state_index\.ts/);
  assert.match(h, /deploy\/career-q4-v1246\/3_関数_secure-state_index\.ts/, 'the rollback names the previous one file');
  assert.match(h, /SQL はありません/);
});
