// v1272（Moto さん 2026-12-18）：セキュアページ › 年間業績推移（PL）の社内管理用の表示名。
//   営業利益 → 店舗利益・純利益 → 経常利益（率も：営業利益率 → 店舗利益率・純利益率 → 経常利益率）。
//   12/18 18:11 の答え：PL表の「最終利益」（同じ Net Income）も経常利益に（最終利益率 → 経常利益率）・
//   前から「営業利益」の名前で Net Income を出していた 2 か所（本部予算の実績・実PL入力の Net Income の欄）も経常利益に。
//   変えるのは PL 画面の表示名だけ。会計科目（Net Operating Income・Net Income）・取込の対応付け・計算・本部費の扱い・データは変えない。
//   ほかの画面（ダッシュボード・総合サマリー・成長カルテの賞与・等級ガイド）の名前はそのまま。
//   画面の前後の比べ（本物のブラウザ・256 の表示・日本語と英語）は docs/PL_LABELS_V1272_JA.md。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(process.env.FUNERGY_INDEX || new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

// トップレベルの function（または var）の本体を、括弧の対応で切り出す（文字列・コメント・正規表現の中の括弧は数えない）
function scan(src, from, onTok) {
  let i = from, depth = 0, prev = '';
  const n = src.length;
  while (i < n) {
    const ch = src[i], nx = src[i + 1];
    if (ch === '/' && nx === '*') { const e = src.indexOf('*/', i + 2); onTok && onTok('comment', i, e + 2); i = e + 2; continue; }
    if (ch === '/' && nx === '/') { const e = src.indexOf('\n', i); onTok && onTok('comment', i, e); i = e; continue; }
    if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1;
      while (j < n && src[j] !== ch) { if (src[j] === '\\') j++; j++; }
      onTok && onTok('string', i, j + 1); i = j + 1; prev = 'v'; continue;
    }
    if (ch === '/' && (prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || /\b(return|typeof|case)$/.test(src.slice(Math.max(0, i - 8), i).trimEnd()))) {
      let j = i + 1, cls = false;
      while (j < n && (src[j] !== '/' || cls)) { if (src[j] === '\\') j++; else if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false; j++; }
      onTok && onTok('regex', i, j + 1); i = j + 1; prev = 'v'; continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return i + 1; }
    if (!/\s/.test(ch)) prev = /[A-Za-z0-9_$)\]]/.test(ch) ? 'v' : ch;
    i++;
  }
  throw new Error('unbalanced');
}
function topSrc(name) {
  let i = html.indexOf('\nfunction ' + name + '(');
  if (i < 0) i = html.indexOf('\nvar ' + name + ' = ');
  assert.ok(i >= 0, name);
  const start = i + 1, open = html.indexOf(name.startsWith('HQ_') ? '[' : '{', start);
  if (name.startsWith('HQ_')) return html.slice(start, html.indexOf('];', open) + 2);
  return html.slice(start, scan(html, open));
}
// コメントを除いた中身と、文字列だけ
function parts(src) {
  const strs = []; let code = '', last = 0;
  const brace = src.indexOf(src.startsWith('var HQ_') ? '[' : '{');
  scan('{' + src.slice(brace + 1) + (src.startsWith('var HQ_') ? '}' : ''), 0, (k, a, b) => {
    const s = ('{' + src.slice(brace + 1)).slice(a, b);
    if (k === 'string') strs.push(s);
  });
  // コメントを消した全文（簡単に：文字列はそのまま残す）
  const body = '{' + src.slice(brace + 1) + (src.startsWith('var HQ_') ? '}' : '');
  scan(body, 0, (k, a, b) => { if (k === 'comment') { code += body.slice(last, a); last = b; } });
  code += body.slice(last);
  return { strs, code };
}

// PL 画面（年間推移・PL表・予算と目標・取込と明細）からだけ呼ばれる関数
const SCREEN = ['renderPlaTrend', 'plaChartHtml', 'plaMatrixHtml', 'plaDrillHtml', 'plaClosedHtml', 'renderPlaBudgetTab',
  'HQ_METRICS', 'renderHqUnified', 'renderHqCost', 'renderHqBudget', 'openHqPlanModal', 'hqpRecalc',
  'renderSimplePL', 'renderPlProfit', 'plTilesHtml', 'plWaterfallHtml', 'plTrendTableHtml', 'renderPlTrend',
  'plClsDlgHtml', 'openPlDetailModal', 'openPlActualModal', 'renderPlFlBoard', 'renderPlProfitBoard',
  'plReadSheet', 'plBuildMonth', '_plImportDiff', '_plPreviewHtml'];

test('release markers are 1272 or later and aligned', () => {
  const av = Number((html.match(/const APP_VERSION = '(\d+)';/) || [])[1]);
  const sb = Number((sw.match(/const SW_BUILD = '(\d+)';/) || [])[1]);
  assert.ok(av >= 1272 && av === sb, 'APP_VERSION ' + av + ' / SW_BUILD ' + sb);
});

test('the PL screen shows 店舗利益・経常利益 and no 営業利益・純利益・最終利益 (comments may keep the history)', () => {
  let seen = 0;
  for (const name of SCREEN) {
    const { strs, code } = parts(topSrc(name));
    assert.ok(strs.length > 0, name + ' has strings');
    for (const s of strs) assert.doesNotMatch(s, /営業利益|純利益|最終利益|Operating income|Net income|net income|Net margin|net margin/, name + ': ' + s.slice(0, 80));
    assert.doesNotMatch(code, /営業利益|純利益|最終利益/, name + ': no old name outside comments');
    seen += strs.filter(s => /店舗利益|経常利益/.test(s)).length;
  }
  assert.ok(seen >= 70, 'new names on the screen: ' + seen);
});

test('the names on the cards, chart legend, store × month chips, drill, closed stores and budget metric', () => {
  assert.match(topSrc('renderPlaTrend'), /card\(t\('確定累計 店舗利益（本部費の前）','Confirmed store profit \(before HQ\)'\)/);
  assert.match(topSrc('renderPlaTrend'), /card\(t\('確定累計 経常利益（本部費・減価償却の後）','Confirmed ordinary profit \(after HQ, depreciation\)'\)/);
  assert.match(topSrc('plaChartHtml'), /noi:t\('店舗利益','Store profit'\), ni:t\('経常利益','Ordinary profit'\)/);
  assert.match(topSrc('plaMatrixHtml'), /\['noi',t\('店舗利益（実績）','Store profit \(actual\)'\)\],\['ni',t\('経常利益（実績）','Ordinary profit \(actual\)'\)\]/);
  assert.match(topSrc('plaDrillHtml'), /al\(t\('店舗利益','Store profit'\),'noi'/);
  assert.match(topSrc('plaDrillHtml'), /al\(t\('経常利益','Ordinary profit'\),'ni'/);
  assert.match(topSrc('plaClosedHtml'), /t\('経常利益 ','Ordinary profit '\)/);
  assert.match(topSrc('HQ_METRICS'), /\['profit','店舗利益','m'\]/);
  assert.match(topSrc('plTilesHtml'), /t\('店舗利益率 ','Store profit margin '\)/);
  assert.match(topSrc('hqpRecalc'), /（店舗利益率 /);
  // 会計科目の名前は括弧の中にそのまま
  assert.match(topSrc('plTilesHtml'), /店舗利益（Net Operating Income）/);
  assert.match(topSrc('openPlActualModal'), /f\('netop','Net Operating Income（本部費を引く前）'/);
});

test('PL表の最終利益（Net Income）は経常利益・本部予算の実績と実PL入力の Net Income の欄も経常利益（12/18 18:11）', () => {
  assert.match(topSrc('plTilesHtml'), /t\('経常利益（Net Income）','Ordinary profit \(Net Income\)'\)/);
  assert.match(topSrc('plTilesHtml'), /t\('経常利益率 ','Ordinary profit margin '\)/);
  assert.match(topSrc('renderPlTrend'), /経常利益率＝経常利益 ÷ 売上/);
  assert.match(topSrc('renderPlFlBoard'), /経常利益率/);
  assert.match(topSrc('renderPlProfit'), /kpi\('経常利益'/);
  // 本部予算：実績(確定PL) のカード・統合表の実績の行（店舗利益のまとまりだけ）・内訳の「実績」の層
  assert.match(topSrc('renderHqUnified'), /kpi\('実績\(確定PL\) 経常利益'/);
  assert.match(topSrc('renderHqUnified'), /\(key==='profit'&&L\[0\]==='ac'\)\?'実績\(PL\)・経常利益':L\[1\]/);
  assert.match(topSrc('renderHqUnified'), /kpi\('本部目標 店舗利益'/);
  assert.match(topSrc('renderHqBudget'), /\(_hqLayer==='act'\?'経常利益':'店舗利益'\),'profit'/);
  // 実PL入力：netinc の欄は経常利益（Net Income）・netop は前のまま
  assert.match(topSrc('openPlActualModal'), /f\('netinc','経常利益（Net Income）',a\.netinc\)/);
});

test('keys, sums and the import mapping are unchanged (only names)', () => {
  // 指標のキー（noi・ni・profit・netop・netinc）と、PL ブックの行の見つけ方（英語の科目名）
  assert.match(topSrc('plaChartHtml'), /\['sales','gross','noi','ni'\]/);
  assert.match(topSrc('plaMatrixHtml'), /\['noi',t\(/);
  assert.match(html, /Net Operating Income/);
  assert.match(topSrc('plBuildMonth'), /C\.noi/);
  assert.match(topSrc('plBuildMonth'), /fatal\(LB\.noi/);
  assert.match(topSrc('_plImportDiff'), /\['netop','店舗利益','Store profit'\]/);
});

test('other screens keep their names (the change is limited to the PL screen)', () => {
  assert.match(html, /profit:\s*\{ label: '営業利益'/, 'dashboard KPI');
  assert.match(topSrc('renderStorePower'), /営業利益/, 'store power summary');
  assert.match(topSrc('kevPlFill'), /純利益と、その他の費用の本部費・減価償却/, 'career score bonus');
  assert.match(topSrc('mdResetPrimaryKpis'), /営業利益/, 'dashboard primary KPIs');
});
