// DB の負荷を減らす 1：pg_cron の実行記録を 7 日分だけ残す migration の形を確かめる（本物の pg_cron は試験の環境に無いので、文の形だけ）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const sql = readFileSync(new URL('../supabase/migrations/20261231090000_cron_history_retention.sql', import.meta.url), 'utf8');
const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

test('予定は 1 つだけ・同じ名前で置き換える（2 回流しても同じ）', () => {
  const calls = [...code.matchAll(/cron\.schedule\(\s*'([^']+)'\s*,\s*'([^']+)'/g)];
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], 'cron-history-retention');
  const minutes = calls[0][2].split(' ')[0].split(',').map(Number);
  assert.ok(minutes.length >= 1 && minutes.every((m) => m >= 0 && m < 60));
  // 5 分ごとの取り込み・15 分ごとの通知と同じ分に走らない
  assert.ok(minutes.every((m) => m % 5 !== 0), 'minutes must not collide with */5 jobs');
});

test('消すのは終わってから 7 日より前の実行の記録だけ・1 回 5,000 行まで', () => {
  const deletes = [...code.matchAll(/delete\s+from\s+([\w.]+)/gi)].map((m) => m[1]);
  assert.deepEqual(deletes, ['cron.job_run_details']);
  assert.match(code, /end_time\s*<\s*now\(\)\s*-\s*interval\s*'7 days'/);
  assert.match(code, /order by runid limit 5000/);
  assert.doesNotMatch(code, /\b(drop|truncate|update|alter)\b/i);
  assert.doesNotMatch(code, /cron\.job\b(?!_run_details)/);
});

test('pg_cron が無い DB では止まる（何も変えない）', () => {
  assert.match(code, /extname = 'pg_cron'\) then raise exception/);
});
