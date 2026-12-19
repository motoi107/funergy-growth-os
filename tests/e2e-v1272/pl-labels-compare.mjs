// v1272：pl-labels-capture.mjs の 2 つの書き出し（変更の前・後）を比べる。node tests/e2e-v1272/pl-labels-compare.mjs old.json new.json
// 変更前（old.json）と変更後（new.json）の画面を比べる。
// 1) 変更後の文字・HTML に旧名称（営業利益・純利益、英語の Operating income など）が無い
// 2) 変更後の名前を前の名前に戻すと、変更前と 1 文字も違わない（＝金額・率・並びは同じで、名前だけが変わった）
// 3) 画面の数（$・%・pt）を順に抜き出して、前と後で同じ
import fs from 'node:fs';
const [A, B] = [process.argv[2], process.argv[3]].map(f => JSON.parse(fs.readFileSync(f, 'utf8')));
// 利益の名前だけを 1 つの印に置き換えて比べる（前：営業利益・純利益・最終利益／後：店舗利益・経常利益。12/18 18:11 の答えで、
// 前の「営業利益」が経常利益になった所・「最終利益」が経常利益になった所があるので、名前の対応ではなく「名前の位置」で比べる）
const back = s => s.replace(/店舗利益|経常利益|営業利益|純利益|最終利益/g, '〈利益〉');
const OLD = /営業利益|純利益|最終利益/;
let bad = 0, same = 0, nums = 0, diffs = [];
const numOf = s => (s.match(/[−-]?\$[\d,]+(?:\.\d+)?[kM]?|[−+-]?\d+(?:\.\d+)?%|[−+±]?\d+(?:\.\d+)?pt/g) || []);
for (let i = 0; i < A.snaps.length; i++) {
  const a = A.snaps[i], b = B.snaps[i];
  if (a.key !== b.key) throw new Error('key order ' + a.key + ' / ' + b.key);
  if (OLD.test(b.text) || OLD.test(b.html)) { bad++; diffs.push('OLD NAME LEFT: ' + b.key + ' … ' + (b.text.match(/.{0,30}(営業利益|純利益|最終利益).{0,20}/) || [''])[0]); }
  if (back(b.text) === back(a.text) && back(b.html) === back(a.html)) same++;
  else diffs.push('DIFF: ' + b.key);
  const na = numOf(a.text), nb = numOf(b.text);
  if (JSON.stringify(na) !== JSON.stringify(nb)) diffs.push('NUM DIFF: ' + b.key);
  nums += na.length;
}
const cnt = re => B.snaps.filter(s => re.test(s.text)).length;
console.log(JSON.stringify({ old: A.version, new: B.version, views: A.snaps.length, identicalAfterRenameBack: same, numbersCompared: nums,
  viewsWithOldName: bad, viewsShowing店舗利益: cnt(/店舗利益/), viewsShowing経常利益: cnt(/経常利益/), viewsShowing店舗利益率: cnt(/店舗利益率/), viewsShowing経常利益率: cnt(/経常利益率/), errorsOld: A.errors.length, errorsNew: B.errors.length }));
for (const d of diffs.slice(0, 20)) console.log(d);
