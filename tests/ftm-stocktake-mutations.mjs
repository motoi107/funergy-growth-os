// わざと壊す試験：SQL（20270107090000）と関数 ftm-stocktake の大事な決まりを 1 つずつ壊した写しで、試験が「失敗」で気づくか。
// 気づいた＝少なくとも 1 つの試験が assertion で落ちる（読み込めない写しは数えない＝壊し方の誤り）。合成データだけ。
//   node tests/ftm-stocktake-mutations.mjs            すべて
//   FTM_STOCKTAKE_MUTATION_ONLY=3 node tests/ftm-stocktake-mutations.mjs   3 番だけ
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SQL = fs.readFileSync(path.join(here, '../supabase/migrations/20270107090000_ftm_stocktake.sql'), 'utf8');
const H = fs.readFileSync(path.join(here, '../supabase/functions/ftm-stocktake/handler.mjs'), 'utf8');
// [名前, 'sql'|'handler', 探す文字, 置き換える文字]
export const CASES = [
  ['実測でない行（発注など）も在庫にする', 'sql', "if coalesce(e->>'countKind', '') <> 'physical' then", 'if false then'],
  ['負の数を受け取る', 'sql', "q !~ '^\\d{1,7}(\\.\\d{1,4})?$'", "q !~ '^-?\\d{1,7}(\\.\\d{1,4})?$'"],
  ['業者違いでも名前が同じなら自動で結ぶ', 'sql', "if jsonb_array_length(others) > 0 then cands := others; reasons := reasons || 'vendor_mismatch'::text;",
    "if jsonb_array_length(others) > 0 then cands := others; kind := 'link'; code := (others->>0)::bigint; reasons := reasons || 'factor_unapproved'::text;"],
  ['手で入れた値を上書きする（競合にしない）', 'sql', "else status := 'conflict'; end if;", "else status := 'write'; end if;"],
  ['単価未設定の品を知らせずに確定する', 'sql', 'if nop is distinct from ack then return', 'if false then return'],
  ['保留・競合が残っていても確定する', 'sql', "if jsonb_array_length(blocking) > 0 then return jsonb_build_object('error', 'not_ready'", "if false then return jsonb_build_object('error', 'not_ready'"],
  ['同じ eventId の違う中身を前の答えにする', 'sql', 'if prior.body_hash = h and prior.store_id = store then', 'if prior.store_id = store then'],
  ['確かめていないスタッフも責任者', 'sql', "or (r = 'staff' and g >= 3 and coalesce((a->>'confirmed')::boolean, false) and p_store = any(s)));", "or (r = 'staff' and p_store = any(s)));"],
  ['dryRun の印を受け取る', 'sql', "if p ? 'dryRun' then return jsonb_build_object('error', 'bad_value'); end if;", ''],
  ['そろわなくなった値を外さない', 'sql', "and owned and mine.value is not null and mine.session_id = p_session then act := 'withdraw'; end if;", "and false then act := 'withdraw'; end if;"],
  ['GM の前倒しを見ない', 'sql', 'if d <> cur and ftm_stocktake.finalized(p_store, d) and ftm_stocktake.unlock_on(p_store, cur)', 'if false and ftm_stocktake.unlock_on(p_store, cur)'],
  ['手で直した時刻を見ない（FTM の値とみなす）', 'sql', 'owned := mine.cell is not null and cur_at is not distinct from mine.at_ms', 'owned := mine.cell is not null'],
  ['免許なしの店の酒を酒のまま', 'sql', "cost_cls := case when line_cls = 'liquor' and lic is false then 'food' else line_cls end;", 'cost_cls := line_cls;'],
  ['統合したカテゴリー（CAT_MERGE）を見ない', 'sql', 'if cat_code in (6100, 6200, 6300) then cat_code := 6000;', 'if false then cat_code := 6000;'],
  ['冷凍＋冷蔵を足さない', 'sql', "sums := jsonb_set(sums, array[code], to_jsonb(coalesce((sums->>code)::double precision, 0) + n));", 'sums := jsonb_set(sums, array[code], to_jsonb(n));'],
  ['試しの ID を受け取る', 'sql', " or sess ~* '^(demo|test|sample)' or ev ~* '^(demo|test|sample)' then", ' then'],
  ['セッションより前に数えた行を使う', 'sql', "if cat is not null and cat <= p_as_of - interval '6 hours' then", 'if false then'],
  ['古い版の行を使う', 'sql', "if rev < prev.line_revision then st := 'stale_line';", "if false then st := 'stale_line';"],
  ['見た金額と違っても確定する', 'sql', "(p->'confirm'->>'grandCents')::numeric is distinct from (t->>'grandCents')::numeric", 'false'],
  ['確定済みの月に書く', 'sql', "   if ftm_stocktake.finalized(store, ym) then return jsonb_build_object('error', 'finalized', 'month', ym); end if;\n   -- 数える月", "   -- 数える月"],
  ['古い品目表の版で書く', 'sql', "if p->>'catalogVersion' is distinct from ftm_stocktake.catalog_version(store, ym) then", 'if false then'],
  ['棚卸し専用の単位を見ない', 'sql', "if its->(code::text) is not null and ftm_stocktake.norm(rr->>'unit') <> ftm_stocktake.norm(its->(code::text)->>'unit') and not ('unit_mismatch' = any(reasons)) then", 'if false then'],
  ['同じ品に 2 つの商品を足す', 'sql', "elsif jsonb_array_length(code_items->(c->>'code')) > 1 then status := 'multi_source';", ''],
  ['片方の置き場だけ数えた品を完了にする', 'sql', "if c->>'status' = 'not_counted' and jsonb_typeof(c->'current') is distinct from 'number' then", 'if false then'],
  ['見た値が古くても競合を FTM の値にする', 'sql', "and not coalesce((c->>'unsplit')::boolean, false) and (c->'current' = rv->'expect'", "and not coalesce((c->>'unsplit')::boolean, false) and (true"],
  ['業者名の書き方の違いを見ない', 'sql', "if jsonb_array_length(t->'vendorVariants') > 0 then return", 'if false then return'],
  ['区分の決まらない品で確定する', 'sql', "if jsonb_array_length(t->'classUnknown') > 0 then return", 'if false then return'],
  ['確定のあとも書ける（セッションの状態を見ない）', 'sql', "  if s.state <> 'open' then return jsonb_build_object('error', 'session_' || s.state, 'sessionId', s.session_id); end if;\n  if op = 'close'", "  if op = 'close'"],
  ['分ける前の合計を消さない', 'sql', "if position(':' in v_cell) > 1 and jsonb_typeof(newv) <> 'null' then", 'if false then'],
  ['取り消しで人が直した値も戻す', 'sql', "if coalesce(cur, 'null'::jsonb) = coalesce(l.after->'value', 'null'::jsonb) and (v->'_at'->>l.cell) = (l.after->>'at') then", 'if true then'],
  // #293 の Codex のレビュー（7881183496）の直し（tests/ftm-stocktake-review.test.mjs と受け入れの試験）
  ['この計画から外れた FTM の値を外さない', 'sql', "if owned or coalesce(cur_at, 0) < orf.at_ms then status := 'orphan'; act := 'withdraw';", "if false then status := 'orphan'; act := 'withdraw';"],
  ['人が直した外れた値を競合にしない', 'sql', "elsif orf.value is not null then status := 'conflict'; act := null;", "elsif false then status := 'conflict'; act := null;"],
  ['ほかのセッションの外れた値を見ない', 'sql', "and (z.session_id = p_session or split_part(z.cell, ':', 1) = any(codes))", 'and z.session_id = p_session'],
  ['開き直しで構成を変える', 'sql', "  if lay is not null and lay is distinct from s.layout then\n   return jsonb_build_object('error', 'layout_changed'",
    "  if lay is not null and lay is distinct from s.layout then update ftm_stocktake.sessions z set layout = lay where z.session_id = sess; end if;\n  if false then\n   return jsonb_build_object('error', 'layout_changed'"],
  ['確定済みの月でも開き直す', 'sql', "  if ftm_stocktake.finalized(store, s.ym) then return jsonb_build_object('error', 'finalized', 'month', s.ym); end if;\n", ''],
  ['構成の未計数で確定する', 'sql', "where c->>'status' not in ('same', 'applied')", "where c->>'status' not in ('same', 'applied', 'not_counted')"],
  ['構成の版を見ない', 'sql', "if (p->>'expectVersion')::integer is distinct from s.layout_version then", 'if false then'],
  ['確定の金額が無くても通す', 'sql', "\n    or jsonb_typeof(p->'confirm'->'grandCents') is distinct from 'number' or coalesce(p->'confirm'->>'grandCents', '') !~ '^-?\\d{1,15}$'", ''],
  ['紐づけの版が無くても保存する', 'sql', "  if jsonb_typeof(i->'expectVersion') is distinct from 'number' or coalesce(i->>'expectVersion', '') !~ '^\\d{1,9}$' then raise exception 'bad_value'; end if;", ''],
  ['置き場の版が無くても保存する', 'sql', "jsonb_typeof(p->'expectVersion') is distinct from 'number'\n    or coalesce(p->>'expectVersion', '') !~ '^\\d{1,9}$'", 'false'],
  ['status でほかの人の結果・金額を返す', 'sql', "case when e.actor is not distinct from me and (lead or e.op = 'apply') then jsonb_build_object('result', ftm_stocktake.event_view(e.op, e.result, lead))",
    "case when true then jsonb_build_object('result', e.result)"],
  ['数える人に apply の全部の欄を返す', 'sql', 'select case when p_lead then p_res', 'select case when true then p_res'],
  ['区分をまたぐ同じ品を足す', 'sql', "elsif jsonb_array_length(code_items->(c->>'code')) > 1 then status := 'multi_source';", "elsif jsonb_array_length(c->'items') > 1 then status := 'multi_source';"],
  ['代表の行だけ確かめる', 'sql', 'for rr in select v from jsonb_each(rws) e(kk, v) order by kk loop', 'for rr in select rep where rep is not null loop'],
  ['事務Crew を従業員マスターで外さない', 'sql', "crew := r = 'office_crew' or (r not in ('ceo', 'gm', 'office') and coalesce(public.wr_exp_crew(e.role, e.title), false));", "crew := r = 'office_crew';"],
  ['前の月のセッションに書く', 'sql', "   if s.ym is distinct from srv then return jsonb_build_object('error', 'wrong_month', 'month', srv, 'sessionMonth', s.ym); end if;\n", ''],
  ['前の月のセッションを開き直す', 'sql', "  if s.ym is distinct from srv then return jsonb_build_object('error', 'wrong_month', 'month', srv, 'sessionMonth', s.ym); end if;\n  if not", '  if not'],
  ['分ける前の合計を確かめずに消す', 'sql', "   if jsonb_typeof(unsplit) = 'number' and jsonb_typeof(draft->(ct || ':f'))", "   if false and jsonb_typeof(draft->(ct || ':f'))"],
  ['分ける前の合計の古い値でも移す', 'sql', "\n        and (case when jsonb_typeof(y->'expect') = 'number' then (y->>'expect')::numeric end) = (unsplit #>> '{}')::numeric);", ');'],
  ['消した合計を記録しない', 'sql', "    insert into ftm_stocktake.log(kind, store_id, ym, session_id, event_id, cell, before, after, by_emp, by_name, note)\n     values ('withdraw', p_store, p_ym, p_session, p_event, code,", "    perform 1 where false and ('withdraw', p_store, p_ym, p_session, p_event, code,"],
  ['ちょうど 6 時間前を使う', 'sql', "if cat is not null and cat <= p_as_of - interval '6 hours' then", "if cat is not null and cat < p_as_of - interval '6 hours' then"],
  ['resolve の形を確かめない', 'sql', "\n     or exists (select 1 from jsonb_array_elements(p->'resolve') y where jsonb_typeof(y) <> 'object' or coalesce(y->>'cell', '') !~ '^\\d{1,19}(:[fr])?$'\n       or not (y ? 'expect'))", ''],
  ['鍵が違っても通す', 'handler', 'if (!sameHex(await sha256Hex(new TextEncoder().encode(given)), stored.sha256)) return \'bad\';', ''],
  ['ブラウザ（Origin）を断らない', 'handler', "if (req.headers.get('origin')) return json({ error: 'origin' }, 403);", ''],
  ['窓口が閉じていても通す', 'handler', "if (k === 'off') return json({ error: 'off' }, 503);", ''],
  ['形の違う行の一覧を送り直しの 503 にする', 'sql', " if jsonb_typeof(p_entries) <> 'array' then raise exception 'bad_value'; end if;\n", ''],
  ['構成の置き場に数を受け取る', 'sql', "if jsonb_typeof(l) <> 'string' or (l #>> '{}') !~", "if (l #>> '{}') !~"],
  ['確かめる一覧の形を見ない', 'sql', "  if jsonb_typeof(p->'eventIds') is distinct from 'array' then raise exception 'bad_value'; end if;\n", ''],
];

const only = process.env.FTM_STOCKTAKE_MUTATION_ONLY ? new Set(process.env.FTM_STOCKTAKE_MUTATION_ONLY.split(',').map(Number)) : null;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ftm-stocktake-mut-'));
let noticed = 0, missed = [], broken = [];
for (const [i, [name, kind, find, repl]] of CASES.entries()) {
  if (only && !only.has(i + 1)) continue;
  const src = kind === 'sql' ? SQL : H;
  const n = src.split(find).length - 1;
  if (n !== 1) { broken.push(`${i + 1} ${name}: the text is found ${n} times`); continue; }
  const f = path.join(dir, `m${i + 1}.${kind === 'sql' ? 'sql' : 'mjs'}`);
  fs.writeFileSync(f, src.split(find).join(repl));
  const env = { ...process.env, [kind === 'sql' ? 'FTM_STOCKTAKE_MUT_FILE' : 'FTM_STOCKTAKE_HANDLER_MUT']: f };
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'ftm-stocktake.test.mjs', 'ftm-stocktake-equal.test.mjs', 'ftm-stocktake-review.test.mjs'], { cwd: here, env, encoding: 'utf8', timeout: 900000 });
  const out = r.stdout || '';
  const asserted = /name: 'AssertionError'|code: 'ERR_ASSERTION'/.test(out);
  const crashedAll = !/^ok \d+/m.test(out);
  if (r.status !== 0 && asserted) { noticed++; console.log(`noticed  ${i + 1} ${name}`); }
  else if (crashedAll) { broken.push(`${i + 1} ${name}: nothing ran (the copy does not load)`); console.log(`broken   ${i + 1} ${name}`); }
  else { missed.push(`${i + 1} ${name}`); console.log(`MISSED   ${i + 1} ${name}`); }
}
console.log(`\n${noticed}/${CASES.length - (only ? CASES.length - only.size : 0)} noticed by a failing assertion`);
if (missed.length) console.log('missed:\n ' + missed.join('\n '));
if (broken.length) console.log('broken copies:\n ' + broken.join('\n '));
process.exitCode = missed.length || broken.length ? 1 : 0;
