// secure-state を Supabase の編集画面に 1 回で貼れる 1 ファイルにする（v1192 から：handler.mjs が labor.mjs・labor-core.gen.mjs を読むため。
// Career Score Q4 の段階 3-1 から csq4.gen.mjs も）。
//   node scripts/build-secure-state-one.mjs            → OUT（今は deploy/pl-vault-fix-v1269/2_関数_secure-state_index.ts）を書く（前の版の 1 ファイルは渡したときのまま・試験が sha256 で固定）
//   node scripts/build-secure-state-one.mjs --check    → 今のソースから作ったものとファイルが同じか（違えば 1 で終わる）
// つなぎ方：labor-core.gen.mjs → labor.mjs → csq4.gen.mjs → handler.mjs の順に、相対の import の行だけを外して並べ、最後に起動の行（index.ts と同じ）。
// ファイルの一番外の名前が重なれば止める（重なると Deno で読めない）：起動の行を外したものを node --check で確かめる
// （同じ名前の宣言は読み込む前の SyntaxError になる）。中身は書き換えない（手で直さない）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = 'supabase/functions/secure-state/';
export const PARTS = ['labor-core.gen.mjs', 'labor.mjs', 'csq4.gen.mjs', 'handler.mjs'];
export const OUT = 'deploy/pl-vault-fix-v1269/2_関数_secure-state_index.ts';   // v1269 の直し（Codex #287・版の照合・plfn2:1）から（v1269＝本番 v22・v1260・v1248 の 1 ファイルは渡したときのまま＝試験は sha256 で固定）
export const TAIL = '\n// ---- 起動（supabase/functions/secure-state/index.ts と同じ）\nDeno.serve(createHandler({ env: (key: string) => Deno.env.get(key) }));\n';
const IMPORT_RE = /^import \{[^}]*\} from '\.\/[a-z0-9.-]+\.mjs';\n/gm;

export function build(root = ROOT) {
  const chunks = [];
  for (const f of PARTS) {
    const src = fs.readFileSync(path.join(root, DIR, f), 'utf8');
    const body = src.replace(IMPORT_RE, '');
    if (/^import\s/m.test(body)) throw new Error(f + ' has an import this script does not join');
    chunks.push('// ==== ' + DIR + f + ' ====\n' + body.replace(/\n*$/, '\n'));
  }
  const head = '// secure-state の 1 ファイル（v1269 の直し：確定・暫定は画面が読んだ版（mver・cver）と照らし、違えば 409 conflict・端末から送る行の base・答えに plfn2:1。v1269：会計 PL の置き場所＝pl_year・pl_put・pl_confirm・pl_plan_put を CEO・GM だけ・答えに plfn:1。v1260：棚卸しの前倒し＝inv_unlock を GM だけが書く・だれ・いつは関数が書く・答えに invul:1。v1248：Career Score のタブの対象区分＝cs_tab_cfg を GM・CEO だけが書く・答えに cstab:1。v1247：キャリア設定の保存の前の確かめ＝cs_set_preview・外れるグレード履歴の記録を replaced に残す・1 人だけ写す・本人の下書きの点を記録から外す。v1246：キャリア設定＝cs_set_*・2026 Q4 の本人評価と承認＝cs4_self_*・cs4_act の差し戻し。v1243 の S の等級の列・育成計画・OJT（gp_*）・Career Score Q4（cs4_*）とそれより前の頼みもそのまま）：Supabase › Edge Functions › secure-state に、このファイルの中身をそのまま貼って Deploy（Verify JWT は OFF のまま）。\n'
    + '// 作り方：node scripts/build-secure-state-one.mjs（' + PARTS.map(p => DIR + p).join(' → ') + ' を import の行だけ外して並べる）。手で直さない。\n';
  const out = head + chunks.join('\n') + TAIL;
  syntaxCheck(out);
  return out;
}

// 起動の行（TypeScript の型が入る）を外した中身を、ES モジュールとして node --check で読む
export function withoutTail(one) {
  if (!one.endsWith(TAIL)) throw new Error('the start line is missing');
  return one.slice(0, -TAIL.length) + '\n';
}
export function syntaxCheck(one) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-one-'));
  const f = path.join(dir, 'secure-state-one.mjs');
  try {
    fs.writeFileSync(f, withoutTail(one));
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  } catch (e) {
    throw new Error('the joined file does not parse (a top-level name used twice?): ' + String((e.stderr || e.message || '')).slice(0, 600));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = build();
  const file = path.join(ROOT, OUT);
  if (process.argv.includes('--check')) {
    const now = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (now !== out) { console.error(OUT + ' is out of date: run node scripts/build-secure-state-one.mjs'); process.exit(1); }
    console.log(OUT + ' is up to date');
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, out);
    console.log('wrote ' + OUT + ' (' + out.length + ' chars)');
  }
}
