// v1255（Tip 管理 › 配分表）の試験の合成データ：tests/perf/gen-data.mjs の出力に、1 店（F02）で 1 画面に入らない人数
// （その店の在籍 ＋ 足した 30 人）が、今月 1 日から前日まで毎日ランチとディナーに出た勤怠（tip_labor）を入れる。
// 名前は架空（Test Staff NN・gen-data の名前も架空）。1 人だけ長い名前。本番にはつながない。
//   node tests/perf/gen-data.mjs /tmp/tipt/data.json $TODAY
//   node tests/e2e-tip/data-tip.mjs /tmp/tipt/data.json /tmp/tipt/data-many.json $TODAY
import fs from 'node:fs';
const [, , src, dst, today] = process.argv;
const d = JSON.parse(fs.readFileSync(src, 'utf8'));
const T = d.tables;
const store = (T.stores || []).find(s => s.id === 'F02');
const guid = store.data.toastGuid;
for (let i = 1; i <= 30; i++) {
  const nm = 'Test Staff ' + String(i).padStart(2, '0') + (i === 30 ? ' Kalaniʻōpuʻu-Montgomery-Watanabe' : '');
  const id = 'et' + i;
  T.employees.push({ id, name: nm, role: 'crew', data: { id, name: nm, role: 'crew', store: 'F02', support: [], emp: 'パート', step: 2, status: '在籍', perms: 'staff', coef: 1, title: 'Server', isSL: false, firstWorkDate: '2025-01-05', startDate: '2025-01-01', lang: 'en' } });
}
const names = T.employees.filter(e => (e.data || {}).store === 'F02' && (e.data || {}).status === '在籍' && ['crew', 'sl', 'g2'].includes(e.data.role || e.role)).map(e => e.name);
const start = today.slice(0, 8) + '01';
let uuidN = 0; const uuid = () => '00000000-0000-4000-8000-' + String(++uuidN).padStart(12, '0');
const nextDay = bd => { const t = new Date(bd + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10); };
T.tip_labor = T.tip_labor.filter(r => !(r.restaurant_guid === guid && r.business_date >= start));
for (let bd = start; bd < today; bd = nextDay(bd)) {
  const staff = [];
  names.forEach((nm, k) => {
    const a = 9 + (k % 3);   /* 9〜11 時 HST に入る＝ランチ */
    staff.push({ name: nm, guid: uuid(), jobTitle: 'Server', shifts: [
      { inDate: bd + 'T' + String(a + 10).padStart(2, '0') + ':00:00.000Z', outDate: bd + 'T' + String(a + 14).padStart(2, '0') + ':00:00.000Z' },
      { inDate: nextDay(bd) + 'T03:00:00.000Z', outDate: nextDay(bd) + 'T07:30:00.000Z' }], regularHours: 8.5, overtimeHours: 0, tips: 5 + (k % 7) });
  });
  T.tip_labor.push({ restaurant_guid: guid, business_date: bd, data: staff, lunch_credit_tip_adj: 0, dinner_credit_tip_adj: 0, lunch_credit_tip_adj_reason: null, dinner_credit_tip_adj_reason: null, updated_at: new Date().toISOString() });
}
fs.writeFileSync(dst, JSON.stringify(d));
console.log('F02 people', names.length, 'days', T.tip_labor.filter(r => r.restaurant_guid === guid && r.business_date >= start).length);
