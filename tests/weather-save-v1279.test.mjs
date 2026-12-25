// v1279：天気だけの保存を減らす（全体点検の 5）。index.html の本物の関数を VM で。合成データだけ。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const src = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const a = src.indexOf('var _wxFc = {};'), b = src.indexOf('async function doWeatherSyncSilent');
assert.ok(a > 0 && b > a);
const day = n => { const d = new Date(Date.UTC(2026, 11, n)); return d.toISOString().slice(0, 10); };
function app(rows, wx) {
  const c = { console, Object, Number, Date, JSON, saves: 0, rows, wx, bizToday: () => '2026-12-10', todayISO: () => '2026-12-10', fetchWeatherRange: async () => c.wx,
    getDailyActuals: () => JSON.parse(JSON.stringify(c.rows)), setDailyActuals: (s, v) => { c.saves++; c.rows = JSON.parse(JSON.stringify(v)); } };
  vm.createContext(c); vm.runInContext(src.slice(a, b), c); return c;
}
const days = Array.from({ length: 31 }, (_, i) => ({ date: day(i + 1) })), J = x => JSON.parse(JSON.stringify(x));

test('空の日（今日まで）だけ入れる・これからの日は保存せず画面にだけ出す・同じ答えなら保存しない', async () => {
  const wx = Object.fromEntries(days.map(d => [d.date, '晴'])), c = app({ [day(8)]: { actual: 100 }, [day(9)]: { actual: 90, weather: '雨' } }, wx);
  assert.deepEqual(J(await c.fetchWeatherForView('F01', days)), { updated: 9 }); assert.equal(c.saves, 1);
  assert.deepEqual(c.rows[day(8)], { actual: 100, weather: '晴', weatherAuto: true }); assert.equal(c.rows[day(9)].weather, '雨', '手で入れた天気は変えない');
  assert.equal(c.rows[day(10)].weather, '晴'); assert.equal(c.rows[day(11)], undefined, 'これからの日は保存しない');
  assert.equal(c.wxShown('F01', day(11), {}), '晴'); assert.equal(c.wxShown('F01', day(9), c.rows[day(9)]), '雨'); assert.equal(c.wxShown('F02', day(11), {}), '');
  c.wx = { ...wx, [day(11)]: '雨', [day(20)]: '嵐' }; await c.fetchWeatherForView('F01', days);
  assert.equal(c.saves, 1, '予報が変わっただけでは保存しない'); assert.equal(c.wxShown('F01', day(11), {}), '雨');
  assert.equal(c.wxShown('F01', day(20), { weather: '晴', weatherAuto: true }), '嵐', '前に保存した予報より新しい予報'); assert.equal(c.wxShown('F01', day(20), { weather: '曇' }), '曇', '手で入れた天気はそのまま');
});

test('過ぎた日は実際の天気で 1 回直し、2 日たったものは決まりにする。今日は変わっても書かない', async () => {
  const c = app({ [day(7)]: { actual: 1, weather: '晴', weatherAuto: true }, [day(9)]: { actual: 1, weather: '晴', weatherAuto: true }, [day(10)]: { weather: '晴', weatherAuto: true } }, { [day(7)]: '雨', [day(9)]: '曇', [day(10)]: '嵐' });
  await c.fetchWeatherForView('F01', days); assert.equal(c.saves, 1);
  assert.deepEqual(c.rows[day(7)], { actual: 1, weather: '雨', weatherAuto: true, wxFix: 1 }); assert.deepEqual(c.rows[day(9)], { actual: 1, weather: '曇', weatherAuto: true }); assert.equal(c.rows[day(10)].weather, '晴');
  c.wx = { [day(7)]: '小雨', [day(9)]: '曇', [day(10)]: '嵐' }; await c.fetchWeatherForView('F01', days); assert.equal(c.saves, 1, '決まった日はもう書かない');
});

test('この月に売上の無い店（閉めた店）は書かない・取れなければ前と同じ知らせ', async () => {
  const c = app({ [day(1)]: { weather: '晴', weatherAuto: true } }, { [day(1)]: '雨', [day(2)]: '晴' });
  assert.deepEqual(J(await c.fetchWeatherForView('F03', days)), { updated: 0 }); assert.equal(c.saves, 0);
  c.wx = {}; assert.match((await c.fetchWeatherForView('F03', days)).error, /天気取得に失敗しました/);
});
