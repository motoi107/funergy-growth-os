// v1258 の画面の試験の合成データ：gen-data.mjs の合成データ（今日＝ハワイ時間の今日）に、今日の toast_sales の行（取り込み済み）を足す。
//   node tests/perf/gen-data.mjs /tmp/v1258/base.json 2026-12-06 && node tests/e2e-v1258/data-v1258.mjs /tmp/v1258/base.json /tmp/v1258/data.json 2026-12-06
// 金額は作りもの。fetched_at は試験のたびに /__toast_today で決める。
import fs from 'node:fs';
const [, , SRC, OUT, TODAY] = process.argv;
const d = JSON.parse(fs.readFileSync(SRC, 'utf8'));
const T = d.tables;
let i = 0;
for (const s of T.stores) {
  const g = (s.data && s.data.toastGuid) || s.toastGuid; if (!g) continue;
  i++;
  T.toast_sales.push({ restaurant_guid: g, business_date: TODAY, net_sales: Math.round((1000 + i * 245.8) * 100) / 100, guest_count: 40 + i, lunch_sales: 500 + i * 10, dinner_sales: 500 + i * 235.8,
    lunch_guests: 20, dinner_guests: 20 + i, takeout_count: i, fetched_at: new Date().toISOString() });
}
fs.writeFileSync(OUT, JSON.stringify(d));
console.log('today rows', i);
