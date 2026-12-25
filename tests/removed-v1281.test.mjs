// v1281（Moto さん 2026-12-24）：使わない 10 項目を外した。
//   Career Score の 育成パイプライン・育成指名・オフィス／お悩み相談室／休暇申請／パーソナル Growth Dashboard（教育進捗・次の目標・アテンダンスを含む）／今日やること。
// 残す：評価履歴・キャリア・育成（全部）・休暇の記録と FTM の受付・勤怠・Tip・調理人財の育成。
// 入口・画面・読み書き・裏の処理が残っていないことと、残すものが動くことを見る。合成データだけ。仕様：docs/CLEANUP_10_V1281_JA.md
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const code = src.replace(/\/\*[\s\S]*?\*\//g, '');
const fnSrc = name => { const i = src.indexOf('\nfunction ' + name + '('); assert.ok(i >= 0, name); return src.slice(i + 1, src.indexOf('\n}', i + 1) + 2); };
const has = n => new RegExp('(?:function |[^\\w$.])' + n + '\\s*[(=]').test(code);
const J = v => JSON.parse(JSON.stringify(v));

test('版：アプリと Service Worker が 1281 以上でそろう', () => {
  const a = +(src.match(/const APP_VERSION = '(\d+)'/) || [])[1], s = +(sw.match(/const SW_BUILD = '(\d+)'/) || [])[1];
  assert.ok(a >= 1281); assert.equal(a, s);
});

test('入口：ナビ・メニュー・画面の切り替え・お知らせの行き先に無い。古い行き先は有効な画面へ', () => {
  for (const p of ['growthhub', 'vacation', 'office_career']) {
    assert.doesNotMatch(code, new RegExp("\\{id:'" + p + "'"), p); assert.doesNotMatch(code, new RegExp("case '" + p + "'"), p);
    assert.doesNotMatch(code, new RegExp("go\\(\\\\?'" + p + "\\\\?'\\)"), p); assert.doesNotMatch(code, new RegExp("children:\\[[^\\]]*'" + p + "'"), p);
    assert.doesNotMatch(code, new RegExp("page:'" + p + "'"), p);
  }
  assert.match(src, /var NAV_RETIRED = \{[^}]*growthhub:'mypage', vacation:'tasks', office_career:'leadership'[^}]*\};/);
});

test('画面と処理：専用の関数・読み書き・モジュールが残っていない', () => {
  for (const n of [
    'renderTalentPipeline', 'renderPipeOrg', 'u9PipeListHtml', 'u9PipeOrgHtml', 'renderDevNominate', 'openNominateModal', 'saveNomination',                                 // 育成パイプライン・育成指名
    'renderOfficeCareer', 'ocsStartEdit', 'ocsSaveEdit', 'ocsConfirm', 'ocsCalc', 'ocsDetailHtml', 'ocsOldLocked',                      // オフィス
    'renderGrowthHub', 'saveGHPost', 'saveGHReply', 'ghSetStatus', 'ghPostCard', 'hrGhOp',                                              // お悩み相談室
    'renderVacation', 'openVacationModal', 'submitVacation', 'ftmVacationHints',                                                        // 休暇申請
    'renderPGD', 'mpTodayHtml', 'mpTodayPaint', 'mpTodayRow', 'wrMyTodayHtml', 'wrGoTodo'])                                             // パーソナル Growth Dashboard・今日やること
    assert.equal(has(n), false, n);
  assert.doesNotMatch(code, /web-office-cas/, 'オフィス用 Career Score の保存のモジュール（約 1.4 MB）を読み込まない');
  assert.doesNotMatch(code, /FUNERGY_WEB_OFFICE|installWebOfficeGuard/);
  // 画面の文字（日本語・英語）
  const shown = code.replace(/\nfunction _favLabel\(f\)[^\n]*/, '');   // 前に登録したお気に入りの名前から、廃止した小タブの名前を取る 1 行だけは残る
  assert.notEqual(shown, code);
  for (const w of [/お悩み相談/, /Personal Growth Dashboard/, /育成パイプライン/, /育成指名/, /オフィス用 Career Score/, /今日やること/, /Nothing to do today/]) assert.doesNotMatch(shown, w, String(w));
});

test('裏の処理：廃止した機能の前の記録は取り込まない・同期しない・送らない（クラウドには残す）', () => {
  const skip = JSON.parse(/var KV_SKIP_PREFIX = (\[[^\]]*\]);/.exec(src)[1].replace(/'/g, '"'));
  for (const k of ['growthhub', 'dev_nominations', 'ocs_asg_', 'ocs_ev_']) assert.ok(skip.includes(k), k);
  const keys = src.match(/var OP_SYNC_KEYS = (\[[^\]]*\]);/)[1];
  for (const k of ['growthhub', 'dev_nominations', 'ocs_']) assert.ok(!keys.includes("'" + k), 'OP_SYNC_KEYS ' + k);
  assert.match(fnSrc('hrDropRetired'), /_lsRawDel\('growthhub'\)/, '相談の中身はこの端末からも消す（ログインとログアウト）');
  assert.match(src, /if\(\/\^ocs_\(\?:asg\|ev\)_\/\.test\(String\(key\)\)\) return false;/, '前の版の端末の下書きを送らない');
});

test('Career Score：前に開いていたタブ（パイプライン・指名・オフィス）を覚えていても、評価の画面を開く', () => {
  const lead = fnSrc('renderLeadership');
  assert.match(lead, /lssView\s*=\s*'score'/);
  assert.doesNotMatch(lead.replace(/\/\*[\s\S]*?\*\//g, ''), /'pipeline'|'nominate'|'office'/);
});

test('残すもの：評価履歴・キャリア・育成・休暇の記録・勤怠・Tip・ワークセンター・調理人財の育成', () => {
  for (const n of ['mpEvalHistHtml', 'leaveLogHtml', 'openLeaveLog', 'deleteMyVacation', 'approveVacation', 'rejectVacation', 'renderHR', 'openBenefitAdjust', 'renderAttendanceBody', 'renderLabor', 'renderTipMgmt', 'renderWorkCenter', 'renderBqPipeline'])
    assert.ok(src.includes('function ' + n + '('), n);
  assert.match(src, /case 'career':\s+el\.innerHTML = \(window\.FUNERGY_CAREER \? FUNERGY_CAREER\.pageHtml\(\) : ''\); break;/);
  assert.match(src, /children:\['career','skill',/); assert.match(src, /\(window\.crMyCard \? crMyCard\(\) : ''\) \+ renderMypage\(\)/, 'マイページのキャリア・育成のカード');
  assert.match(src, /\['hist', T\('評価履歴', 'History'\)\]/, 'Career Score の評価履歴のタブ');
  assert.match(src, /id:'vac',\s+label:'休暇の記録'/); assert.match(src, /認定日がこの月の独り立ち/, 'Head Chef の「調理人財の育成」');
});

test('休暇の記録：件数は「その人が見られる承認待ちとこれからの休み」だけ・無ければ入口を出さない', () => {
  assert.match(src, /var lv = 0; try \{ lv = typeof leaveLogOpenCount === 'function' \? leaveLogOpenCount\(\) : 0; \} catch\(e\) \{ lv = 0; \}\n\s*if \(lv\) o\.push\(/);
});

test('同じ関数を 2 回定義していない：go・renderPage・doLogout・ls・lsSet・getEmployees は 1 つずつ（前は Office のモジュール用の写しがあった）', () => {
  for (const n of ['go', 'renderPage', 'doLogout', 'ls', 'lsSet', 'lsKeys', 'getEmployees', 'managerLogout', 'empForceLogout', 'closeModalDirect'])
    assert.equal(src.split('\nfunction ' + n + '(').length - 1, 1, n);
  assert.doesNotMatch(src, /\}\)\.apply\(this,arguments\)\);return \(function (go|renderPage|doLogout|ls|lsSet)\(/);
});

test('前の行き先：お気に入りは出さない・開いても有効な画面', () => {
  const c = { NAV_RETIRED: vm.runInNewContext('(' + src.match(/var NAV_RETIRED = (\{[^}]*\});/)[1] + ')') };
  const known = [...src.matchAll(/^\s*\{id:'([a-z_]+)',\s*label:/gm)].map(m => m[1]).concat(['mypage']);
  for (const [from, to] of Object.entries(J(c.NAV_RETIRED))) assert.ok(known.includes(to) && !(to in c.NAV_RETIRED), from + ' → ' + to);
});
