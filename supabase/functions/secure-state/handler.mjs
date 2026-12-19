// secure-state（v1139・段階 2b の 1 つ目）：成長カルテ・賞与のキーを、公開の鍵（anon）ではなくこの関数を通して読み書きする。
// 仕様：docs/SECURE_STATE_V1139_JA.md。
//
// ・データは今までどおり app_state の行（移さない・書き換えない）。この関数はサーバーの鍵（service role）で読み書きする。
//   公開の鍵で読めなくするのは、全部の端末を v1139 にしたあとの SQL（20261108090000：app_state の RLS）。
// ・だれか：PIN のログインの印（本文の pin_session）を work-requests の whoami に確かめてもらう（PIN を確かめるコードは
//   公開しないので、この関数は持たない）。または、メールのログイン（Authorization の Bearer）＋ manager_auth。
//   PIN の印があればそれを使う（その端末の前にいる人）。役割はサーバーが決める（端末の言う役割・名前は使わない）。
// ・CEO・GM（manager_auth の役割）：全部（full）。今までの画面と同じ（成長カルテ・賞与の画面は GM・CEO だけ）。
// ・それ以外の在籍の人（社員と結ばれた印）：画面が使う形だけ（proj）。
//     growth_karte → 全員の入社日（hireDate）と、本人（AM は担当の店・G4 以上は自分の店の人も）の「次期の目標」（終わっていないもの）
//                    （Career Score の強みのカードの「伸ばしていること」と、グレードの区間の入社日に使う）
//     karte_bonus_config → 査定の四半期（quarter）だけ（Career Score の基準点の四半期）
//   ほかのキーは返さない。書けない。
// ・PIN のログインの印が無い・確かめられない人：何も返さない（401）。
// ・v1140（段階 2b の 2 つ目）：Career Score の点・申請・履歴も（下の「v1140」の節・docs/SECURE_CS_V1140_JA.md）。取り込みは cs_have を送った
//   アプリ（v1140）にだけ cs の部分を付ける。答えにはいつも csfn:1（前の版の関数でないことの印）。
// ・v1141（段階 2b の 3 つ目）：ガソリン代の単価（mileage_config）と Score管理（career_cfg）は、決めた人だけがこの関数で書く（下の「v1141」の節・
//   docs/SECURE_SETTINGS_V1141_JA.md）。読むのは今までどおり公開の鍵で。答えにはいつも swfn:1。
// ・v1142（段階 2b の 4 つ目）：採用（応募者・不採用ログ）とお悩み相談室も、この関数で読み書きする（hr_get・hr_op・hr_match。
//   見られる範囲の分だけ返し、書くのは 1 件ずつ。docs/SECURE_HR_V1142_JA.md）。答えにはいつも hrfn:1。
// ・v1143（段階 2b の 5 つ目）：GM・CEO だけが変える賞与・Career Score の設定 8 つ（スコア基準・係数・係数の幅・G3 の職種・4 項目の設定・個人設定・
//   強みの決まり・評価基準・例）も、GM・CEO だけがこの関数で書く（v1141 と同じ道・SW2_KEYS・docs/SECURE_SETTINGS_V1143_JA.md）。答えにはいつも sw2:1。
// ・v1144（段階 2b の 6 つ目）：従業員の表の個人の欄（生年月日・会社カードの下 4 桁・保険の加入・保険料）を、app_state の emp_pii に置いて
//   この関数で読み書きする（pii_get・pii_op・card_match・ins_totals。下の「v1144」の節・docs/SECURE_PII_V1144_JA.md）。答えにはいつも piifn:1。
// ・v1145（段階 2b の 7 つ目）：グレード履歴（grade_hist）も、GM・CEO だけがこの関数で書く（Moto さん 11/10「GM,CEOです」。v1143 と同じ道・GH_KEYS・
//   docs/SECURE_GRADE_HIST_V1145_JA.md）。読むのは今までどおり公開の鍵で。答えにはいつも ghfn:1。
// ・v1146（段階 2b の 8 つ目）：Tip Rate の申請・決定（spl_tip_requests_<名前>）とプレップの時給の表・認定（prep_tables・prep_certs）も、
//   この関数で書く（今の画面で決められる人だけ。下の「v1146」の節・docs/SECURE_TIP_PREP_V1146_JA.md）。読むのは今までどおり公開の鍵で。答えにはいつも tpfn:1。
// ・v1147（段階 2b の 9 つ目）：Tip の期間の確定（tip_cf_<店>_<年>）と注意ログ（warnings_<店>）も、この関数で読み書きする（見られる店の行だけ。
//   取り込みは sc_have を送ったアプリにだけ sc の部分を付ける。下の「v1147」の節・docs/SECURE_TIP_CF_V1147_JA.md）。答えにはいつも scfn:1。
// ・v1148（段階 2b の 10 個目）：グレード履歴（grade_hist）・賞与の個人設定（bonus_eval_ovr）・G3 の職種（bonus_track）も、読むのはこの関数で
//   （Moto さん 11/10「Career Score と同じ範囲に」：GM・CEO 以外は Career Score で見られる人と本人の記録だけ。経理・事務Crew のグレード履歴は全部＝HR・福利厚生の画面）。
//   書くのは今までどおり GM・CEO だけ（swPut）。取り込みは gb_have を送ったアプリにだけ gb の部分を付ける。下の「v1148」の節・
//   docs/SECURE_GRADE_BONUS_READ_V1148_JA.md）。答えにはいつも gbfn:1。
// ・v1192：人件費の合計（labor）。経理・AM の端末には全員の時給が届かなくなる（emp-private v1192）ので、店・月ごとのお金の合計だけを
//   この関数が出す（計算は index.html の関数そのもの＝labor-core.gen.mjs・labor.mjs。人ごとの額は返さない。docs/LABOR_TOTALS_V1192_JA.md）。答えにはいつも ltfn:1。
// ・v1193（UI案95）：画面の表示の設定（どの役職・グレードの人にどの画面を出すか）。表 pv_doc の 1 行を、GM・CEO だけが書く（pv_full・pv_save・pv_log）。
//   ログインした人には、自分の列（グレード・役職ごと）と自分の例外と「指定スタッフ限定」に自分が入っているかだけを返す（pv_get。ほかの人の例外は返さない）。
//   画面の出し分けだけで、データを読める範囲は変えない（読める範囲は今までどおり、ほかの頼みが決める）。docs/PAGE_VIEW_V1193_JA.md。答えにはいつも pvfn:1。
// ・v1195（UI案96 の段階 2 の ①）：所属の確認。表 aff_people（人ごとに、GM・CEO が確かめた所属＝本部か店か・応援）を GM・CEO だけが書く（aff_full・aff_save）。
//   ログインした人には自分の行だけ（aff_get）。この版では見え方は変えない（v1196 から）。docs/UNIFIED_UI_V1191_JA.md の 18。答えにはいつも affn:1。

import { ltAsks, ltCompute, ltLoad, ltToday, LT_MAX_ASKS } from './labor.mjs';
import { CSQ4, CSQ4_MASTER } from './csq4.gen.mjs';

export const SS_KEYS = ['growth_karte', 'karte_pin', 'karte_bonus_config', 'bonus_q', 'bonus_eval', 'bonus_store_q', 'bonus_rules', 'bonus_pool_extra'];
export const SS_PREFIX = ['spl_bonus_q_'];
export const SS_PROJ = ['growth_karte', 'karte_bonus_config'];
export const SS_FULL_ROLES = ['ceo', 'gm'];
const MGR_ROLES = ['ceo', 'gm', 'office', 'office_crew'];
// v1151：変更の記録（change_log）を見られる役割・読める表・道・端末の種類
export const CL_ROLES = ['ceo', 'gm', 'office', 'office_crew'];
export const CL_SRC = ['app_state', 'app_settings', 'stores', 'employees', 'ingredients', 'recipes', 'vendors', 'categories'];
export const CL_VIA = ['app', 'fn', 'old', 'server', 'sql'];
export const FP_KINDS = ['pc', 'iphone', 'ipad', 'android', 'tablet', 'other'];
export const SS_PREFIX_RE = /^spl_bonus_q_[0-9A-Za-z_-]{1,40}$/;   // spl_bonus_q_<四半期>（アプリ・SQL と同じ決まり）
export function ssIsKey(k) {
  if (typeof k !== 'string' || !k || k.length > 200) return false;
  if (SS_KEYS.includes(k)) return true;
  return SS_PREFIX_RE.test(k);
}

// ---- v1140（段階 2b の 2 つ目）：Career Score の点・申請・履歴（仕様：docs/SECURE_CS_V1140_JA.md）
//   lss_emp_<名前>（点）・spl_lss_requests_<名前>（申請）・spl_lss_history_<名前>（履歴・開いたときだけ取る）と、前の統合行
//   lss_scores・lss_requests・lss_history。名前はアプリの従業員の名前そのまま（空白・日本語もある）。
//   CEO・GM：全部（full）。ほかの在籍の人：見られる人の行だけ（scoped・行は丸ごと）。前の統合行は見られる人の分だけ（見せる形・書けない）。
//   見られる人（Moto さん 11/04 の回答）：AM＝担当の店（応援も）・G4＝自分の店の G4 以下・G3＝自分の店の G1・G2・Crew Leader（G2）＝自分の店の G1・
//   Head Chef＝全店の G1（申請は全店）・経理・事務Crew＝本部の人（Office管理のメンバー）・それ以外＝自分だけ。Score管理（career_cfg）で
//   見る・付ける・承認する役にした人も。店のログインなど＝なし。
//   v1144（Codex #138 P1-1）：Head Chef の広い範囲は、GM・CEO が確かめた写しでも Head Chef の人だけ（確かめるまでは G4 の範囲）。
export const CS_PREFIX = ['lss_emp_', 'spl_lss_requests_', 'spl_lss_history_'];
export const CS_LEGACY = ['lss_scores', 'lss_requests', 'lss_history'];
export function csIsKey(k) {
  if (typeof k !== 'string' || !k || k.length > 400) return false;
  if (CS_LEGACY.includes(k)) return true;
  return CS_PREFIX.some(p => k.length > p.length && k.startsWith(p));
}
// { kind: emp|req|hist|legacy, name }
export function csParse(k) {
  if (!csIsKey(k)) return null;
  if (CS_LEGACY.includes(k)) return { kind: 'legacy', name: '' };
  if (k.startsWith('lss_emp_')) return { kind: 'emp', name: k.slice(8) };
  if (k.startsWith('spl_lss_requests_')) return { kind: 'req', name: k.slice(17) };
  return { kind: 'hist', name: k.slice(16) };
}
// 公開の鍵から外すキー（SQL の ss_secret_key と同じ：成長カルテ・賞与＋Career Score）
export const secretKey = k => ssIsKey(k) || csIsKey(k);

// ---- v1141（段階 2b の 3 つ目）：決めた人だけが書ける設定（docs/SECURE_SETTINGS_V1141_JA.md）
//   サーバーが値を信じて使うキー。読むのは今までどおり公開の鍵で（どの画面も読む）。書くのはこの関数だけ（SQL 20261110090000 で
//   公開の鍵の足す・直す・消すを止める）。
//     mileage_config：ガソリン代の単価（work-requests の wr_mileage_rate が精算の金額に使う）・地図の鍵・往復の既定 → CEO・GM・経理（Moto さん 11/04）
//     career_cfg：Score管理（専門職 × グレードの権限。この関数の Career Score の範囲に使う）→ GM・CEO（今の画面と同じ）
//   役割はサーバーが決める（PIN の印は work-requests の whoami・メールのログインは manager_auth）。端末の言う役割は使わない。
// v1143（段階 2b の 5 つ目・docs/SECURE_SETTINGS_V1143_JA.md）：GM・CEO だけが変える賞与・Career Score の設定（今の画面と同じ）。
//   どれもアプリが計算・表示に使う（サーバーは読まない）。公開の鍵で書けると、賞与の係数・基準・個人の設定を書き換えられた。読むのは今までどおり。
//     cs_criteria：スコア基準（昇格の判定と賞与 ① の基準ライン）／bonus_coef・bonus_coef_rng：グレード・職種の係数と幅／
//     bonus_track：その四半期に選んだ G3 の職種／bonus_eval_rule：4 項目の設定（会社共通・グレード・職種）／bonus_eval_ovr：個人設定／
//     cs_strength_rule：強みの決まり（表示）／cs_guide：評価基準・例の文
export const SW2_KEYS = ['cs_criteria', 'bonus_coef', 'bonus_coef_rng', 'bonus_track', 'bonus_eval_rule', 'bonus_eval_ovr', 'cs_strength_rule', 'cs_guide'];
// v1248（UI案110 の 1B・Moto さん 12/1）：CT_KEYS の cs_tab_cfg＝Career Score のタブを出す対象区分（'G:G2'〜'PREP:P6' の 23 区分 → {show, _at, by, reason}・
//   変更の記録 'log:<時刻>' → {changes, by, reason, _at}）。表示だけ（評価・下書き・承認の権限はこの関数の cs4_* のまま）。GM・CEO だけが書く。
//   アプリは答えの cstab:1 を見てから保存する（前の関数は「知らないキー」と断る）。公開の鍵で書けなくするのは SQL 20261223090000
// v1145（Moto さん 11/10「GM,CEOです」・docs/SECURE_GRADE_HIST_V1145_JA.md）：グレード履歴（社員ごとの確定日・前後のグレード・前のグレードの期間の評価）。
//   賞与の日割り（区間ごとのグレード）にアプリが使う。公開の鍵で書けると、確定日・グレード・確定した評価を書き換えられた。
//   形は v1143 の 8 つと同じ「キー（社員 ID）→ 記録（オブジェクトか null）」の地図。前の関数（v1144 以前）は「知らないキー」と断るだけで何も書かない
export const GH_KEYS = ['grade_hist'];
// v1192（Codex 6986713362 の P2-1）：ダッシュボードで全店を見る AM（GM・CEO が「管轄の割り当て」で決める）の、GM・CEO だけが書ける写し。
//   人件費の合計（labor）を全店で返すかは、これだけで決める。前は app_settings の md_all_viewers（公開の鍵で書ける）で決めていたので、
//   AM が自分の行を書き足すと、担当外の店の人件費の合計まで受け取れた。形は grade_hist と同じ「社員 ID → 記録（オブジェクトか null）」の地図。
//   公開の鍵で書けなくするのは SQL 20261210090000（ss_guard_key に足す・今の md_all_viewers を 1 回だけ写す）
export const LV_KEYS = ['md_all_viewers_gm'];
export const CT_KEYS = ['cs_tab_cfg'];   // v1248（上の SW2_KEYS の下の説明）
// v1260（UI案113・Moto さん 12/7 12:48 HST）：棚卸しの前倒し（inv_unlock）。'店|年月' → {on, _at, at, by, emp, role, reason}・記録 'log:<時刻>:<印>' → {k, on, at, by, emp, role, reason}。
//   書くのはこの関数の inv_unlock の頼みだけ（INV_UNLOCK_ROLES。だれ・いつはここで書く。端末の言う名前・時刻は使わない）。
//   ふつうの書き込み（put）では、だれも書けない（クラウドと同じ値の送り直しだけ通す）。公開の鍵で書けなくするのは SQL 20261227090000（ss_guard_key に足す）
export const IU_KEY = 'inv_unlock';
export const INV_UNLOCK_ROLES = ['gm'];   // UI案113 の 1＝A（Moto さん 12/7 13:34 HST・GM だけ。CEO もできない）。アプリの INV_UNLOCK_ROLES と同じ
export const INV_START_DAY = 25;
export const IU_LOG_MAX = 400;
export const SW_WRITE = { mileage_config: ['ceo', 'gm', 'office'], career_cfg: ['ceo', 'gm'], ...Object.fromEntries(SW2_KEYS.map(k => [k, ['ceo', 'gm']])),
  ...Object.fromEntries(GH_KEYS.map(k => [k, ['ceo', 'gm']])), ...Object.fromEntries(LV_KEYS.map(k => [k, ['ceo', 'gm']])), ...Object.fromEntries(CT_KEYS.map(k => [k, ['ceo', 'gm']])),
  [IU_KEY]: [] };   // v1260：put ではだれも書けない（inv_unlock の頼みで書く）
export function swIsKey(k) { return typeof k === 'string' && Object.prototype.hasOwnProperty.call(SW_WRITE, k); }
// v1260：ハワイ時間の日付（YYYY-MM-DD）
export function iuHstYmd(ms) { return new Date(ms - 10 * 3600 * 1000).toISOString().slice(0, 10); }
// v1260：前倒しの記録を足した次の値（同じ状態なら null）。記録は新しい順に IU_LOG_MAX まで残す
export function iuNext(cur, store, ym, on, a, t, reason, tag) {
  const v = cur && typeof cur === 'object' && !Array.isArray(cur) ? { ...cur } : {};
  const k = store + '|' + ym, prev = v[k] && typeof v[k] === 'object' ? v[k] : null;
  if (!!(prev && prev.on === true && !prev._deleted) === on) return null;
  const at = new Date(t).toISOString();
  const who = { by: typeof a.name === 'string' ? a.name.slice(0, 120) : '', emp: typeof a.emp === 'string' ? a.emp.slice(0, 64) : '', role: a.role };
  v[k] = { on, _at: t, at, ...who, reason };
  v['log:' + t + ':' + tag] = { k, on, at, ...who, reason };
  const logs = Object.keys(v).filter(x => x.startsWith('log:')).sort((x, y) => Number(y.split(':')[1]) - Number(x.split(':')[1]));
  for (const x of logs.slice(IU_LOG_MAX)) delete v[x];
  return v;
}
// 値の形（決めた人が書くときに確かめる：おかしな単価で、ガソリン代の申請が全部止まらないように）
//   mileage_config：アプリが書く形（包まない）だけ。包んだ形（{__st:…}）は断る（wr_mileage_rate は中身を読み、アプリの画面は外を読むので、
//     外と中で違う単価になる。アプリは書かない＝独立レビュー P3-1）。単価は 0.01〜5（それより小さいと短い距離が 0 セントになり申請が止まる）。
//   career_cfg：'<部門>|<G>' ごとの記録（オブジェクトか null）の地図。おかしな記録は、クラウドにもうある同じ記録だけ通す
//     （ほかの人が前に入れたものが残っていても、GM・CEO の保存が止まらないように＝独立レビュー P2-1。新しく入れることはできない）。
//   v1143 の 8 つ・v1145 の grade_hist：career_cfg と同じ「キー → 記録（オブジェクトか null）」の地図（キーは 200 字まで）。おかしな記録は、クラウドにもうある同じ記録だけ通す。
export function swCgEntryOk(k, x, max = 100) { return typeof k === 'string' && k.length <= max && (x === null || (typeof x === 'object' && !Array.isArray(x))); }
export function swCgBadKeys(value, max = 100) { return (value && typeof value === 'object' && !Array.isArray(value)) ? Object.keys(value).filter(k => !swCgEntryOk(k, value[k], max)) : []; }
const swMapMax = key => (key === 'career_cfg' ? 100 : 200);
// v1248：cs_tab_cfg の中身（23 区分と変更の記録だけ。区分は表示の ON・OFF・時刻・決めた人・理由）。おかしな記録は、クラウドにもうある同じ記録だけ通す
export const CS_TAB_CATS = [...['G2', 'G3', 'G4', 'G5', 'G6'].map(g => 'G:' + g), ...['S_CHEF', 'S_OFFICE', 'PREP'].flatMap(sy => [1, 2, 3, 4, 5, 6].map(n => sy + ':' + (sy === 'PREP' ? 'P' : 'S') + n))];
export function csTabEntryOk(k, x) {
  if (x === null) return true;
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  let n; try { n = JSON.stringify(x).length; } catch { return false; }
  const str = (v, m) => v === undefined || v === null || (typeof v === 'string' && v.length <= m);
  if (CS_TAB_CATS.includes(k)) {
    if (n > 2000 || typeof x.show !== 'boolean') return false;
    if (x._at !== undefined && !(typeof x._at === 'number' && Number.isFinite(x._at) && x._at >= 0)) return false;
    return str(x.by, 120) && str(x.reason, 500) && str(x.at, 40) && (x._deleted === undefined || typeof x._deleted === 'boolean');
  }
  if (/^log:[0-9A-Za-z_:.-]{1,60}$/.test(k)) return n <= 6000;
  return false;
}
export function csTabBadKeys(v) { return (v && typeof v === 'object' && !Array.isArray(v)) ? Object.keys(v).filter(k => !csTabEntryOk(k, v[k])) : []; }

const swMapKey = key => key === 'career_cfg' || SW2_KEYS.includes(key) || GH_KEYS.includes(key) || LV_KEYS.includes(key) || CT_KEYS.includes(key);
export function swShapeOk(key, value, cloud) {
  let s;
  try { s = JSON.stringify(value === undefined ? null : value); } catch { return false; }
  if (key === 'mileage_config') {
    if (s.length > 20000) return false;
    const v = value;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    if (Object.prototype.hasOwnProperty.call(v, '__st')) return false;   // 包んだ形は書かない（上）
    const r = v.ratePerMile;
    if (typeof r !== 'number' || !Number.isFinite(r) || r < 0.01 || r > 5) return false;   // 0.01〜5（wr_mileage_rate が使える単価で、短い距離も 1 セント以上）
    if (v.gmapsKey !== undefined && v.gmapsKey !== null && (typeof v.gmapsKey !== 'string' || v.gmapsKey.length > 300)) return false;
    if (v.roundTripDefault !== undefined && typeof v.roundTripDefault !== 'boolean') return false;
    return true;
  }
  if (swMapKey(key)) {
    if (s.length > (key === 'career_cfg' ? 1000000 : 6000000)) return false;   // v1143 の 8 つ・grade_hist は 600 万字まで（本文の上限 800 万字の内側。履歴を持つ評価基準・例・個人設定・グレード履歴が大きくなっても GM・CEO の保存を止めない）
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const c = (cloud && typeof cloud === 'object' && !Array.isArray(cloud)) ? cloud : null;
    const same = k => !!c && Object.prototype.hasOwnProperty.call(c, k) && canon(c[k]) === canon(value[k]);
    if (key === 'cs_tab_cfg' && !csTabBadKeys(value).every(same)) return false;   // v1248
    return swCgBadKeys(value, swMapMax(key)).every(same);
  }
  return false;
}
// ---- v1146（段階 2b の 8 つ目・Moto さん 11/10「Tip Rate とプレップから」・docs/SECURE_TIP_PREP_V1146_JA.md）
//   Tip Rate の申請・決定（spl_tip_requests_<名前>・前の統合行 tip_requests）、プレップの時給の表（prep_tables）と認定（prep_certs）。
//   チップの配分（v1092 から Tip Rate で）と時給（v1106 から認定の Lv × 表）にアプリが使う。公開の鍵で書けると、自分の Tip Rate を「承認」にする・
//   時給の表を書き換える・自分の認定を足す、ができた。読むのは今までどおり公開の鍵で（どの端末も配分と人件費を計算する）。書くのはこの関数だけ。
//   だれが何を変えてよいかは、今の画面で決められる人と同じ（Moto さん 11/10「今の画面で決められる人だけ」）：
//     Tip Rate の承認・却下・引き上げ（自分の Tip Rate は決めない・店では分けない＝今の画面と同じ）：
//       CEO・GM・確かめた AM（いつも）。役割 g4 の人・Head Chef（GM・CEO が確かめた G4）は、ワークセンターを使い始めるまで（使い始めたら GM に申請＝v1135）。
//       Corporate Chef（GM・CEO が確かめた G5 の Head Chef の印）はいつも（画面の決まりと同じ）。役割は今の社員の表（画面と同じ）・グレードは確かめた写しとの狭いほう。
//     Tip Rate の申請（申請中を足す）：本人だけ。決めたものは消さない・申請中に戻さない（決め直しは、前の決定より新しい決定だけ＝v1091 の合流と同じ）。
//     承認センターが記録に付ける印（_dG・_stK・_stT・_dT・_mut：率・状態・決めた人は変えない。v1087）は、だれでも付け直せる（古い写しの端末が外すことも＝今までの合流と同じ）。
//     本人かは、名前をそろえて（全角・空白・大文字）この人の名前（PIN の印・確かめた写し・社員の表の自分の行）と比べる。名前が分からない人は決めない・申請しない。
//     前の統合行（tip_requests）：だれも変えない（読むだけ。v720 からアプリは書かない。Codex #140 6766283780）。
//     プレップの時給の表：GM・CEO。プレップの認定：GM・CEO（申請・承認・却下・直接決める・表の切り替え・指定を外す）。「反映した」の印だけは経理も。
//   決めた人でなくても、クラウドと同じ値なら書かずに通す（v1141 と同じ）。前の決定より古い写しの送り直しも（covers：アプリが書かない）。
//   書くのは、確かめた行が変わっていないときだけ（読んだ行で確かめ、その行に条件を付けて書く。違えば 409）。
export const TP_KEYS = ['prep_tables', 'prep_certs', 'tip_requests'];
export const TP_TIP_PRE = 'spl_tip_requests_';
// spl_tip_requests_ で始まる名前は長さによらず（SQL の ss_guard_key と同じ。アプリはこの名前で始まる行をすべて Tip Rate として読む）。書くのは 200 字までの名前だけ（tpPut）
export function tpIsKey(k) { return typeof k === 'string' && (TP_KEYS.includes(k) || (k.startsWith(TP_TIP_PRE) && k.length > TP_TIP_PRE.length)); }
export const TIP_DECIDE = ['ceo', 'gm', 'am'];
// 社員の変更記録（前の名前）を読む 1 回の件数と、読む回数の上限（Codex #141 6784041763 の P2。読み切れなければ決めない）
export const TIP_PAST_PAGE = 1000, TIP_PAST_PAGES = 200;
const TIP_ST = ['申請中', '承認', '却下'];
const TIP_DEC_FIELDS = ['approver', 'approvedDate', 'decAt', 'decDay', 'decHst', 'fromDay', 'prevRate'];
// 承認センターの印（v1087 の _apSyncRecStamp・_apRecordState）。率・状態・決めた時刻（decAt）ではない（配分にも Tip Rate にも使わない）
export const TIP_STAMPS = ['_dG', '_stK', '_stT', '_dT', '_mut'];
function tipStampsOk(r) {
  for (const k of TIP_STAMPS) {
    if (!Object.prototype.hasOwnProperty.call(r, k)) continue;
    const v = r[k];
    if (v === null || v === undefined || v === '') continue;
    if (k === '_stK') { if (typeof v !== 'string' || v.length > 120) return false; continue; }
    const n = typeof v === 'string' && v.length <= 20 ? Number(v) : v;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return false;
  }
  return true;
}
const hasV = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined && o[k] !== null && o[k] !== '';
// 名前をそろえる（本人かを見るため）：NFKC・空白を 1 つに・前後の空白を取る・小文字
export const tipNk = s => typeof s === 'string' ? s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase() : '';
const tipDecT = r => { const t = Number(r && r.decAt); return Number.isFinite(t) && t > 0 ? t : 0; };
const tipId = r => (r && (typeof r.id === 'string' || typeof r.id === 'number')) ? String(r.id) : null;
const omit = (o, ks) => { const x = {}; for (const k of Object.keys(o || {})) if (!ks.includes(k)) x[k] = o[k]; return x; };
// 1 件の形（Tip Rate）：id・名前（行の名前と同じ）・状態・率（0〜100）
function tipEntryOk(r, name) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  const id = tipId(r); if (!id || id.length > 80) return false;
  if (r.name !== name) return false;
  if (!TIP_ST.includes(r.status)) return false;
  const rt = Number(r.rate); if (!Number.isFinite(rt) || rt < 0 || rt > 100) return false;
  return true;
}
// 書いてよいか：'ok'・'forbidden'（この人は変えられない）・'bad'（形がおかしい）。cloud はいまのクラウドの値（無ければ null）
//   a：{ role, name, dec }（name は社員の表・GM・CEO が確かめた写し。本人かどうかに使う。dec：Tip Rate を決められる人か＝関数の tipDecider）
export function tpCheck(key, cloud, value, a) {
  let s; try { s = JSON.stringify(value === undefined ? null : value); } catch { return 'bad'; }
  if (s.length > 4000000) return 'bad';
  const role = a && a.role, top = role === 'ceo' || role === 'gm';
  if (key === 'prep_tables' || key === 'prep_certs') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return 'bad';
    const c = (cloud && typeof cloud === 'object' && !Array.isArray(cloud)) ? cloud : {};
    // 形のおかしな記録は、クラウドにもうある同じ記録だけ（v1143 と同じ）
    if (!swCgBadKeys(value, 200).every(k => Object.prototype.hasOwnProperty.call(c, k) && canon(c[k]) === canon(value[k]))) return 'bad';
    if (top) return 'ok';
    if (key === 'prep_tables' || role !== 'office') return 'forbidden';
    // 経理：承認した認定に「反映した」の印を付けるだけ（中身はそのまま。時刻 _at は進む）
    for (const id of new Set([...Object.keys(c), ...Object.keys(value)])) {
      const o = c[id], n = value[id];
      if (canon(o === undefined ? null : o) === canon(n === undefined ? null : n)) continue;
      if (!o || !n || typeof o !== 'object' || typeof n !== 'object') return 'forbidden';
      if (o.state !== 'approved' || n.state !== 'approved' || (o.toast && o.toast.at)) return 'forbidden';
      const tt = n.toast;
      if (!tt || typeof tt !== 'object' || Array.isArray(tt) || typeof tt.at !== 'string' || !tt.at || tt.at.length > 40 || typeof tt.by !== 'string' || tt.by.length > 120 || Object.keys(tt).some(k => k !== 'at' && k !== 'by')) return 'forbidden';
      if (canon(omit(o, ['toast', '_at'])) !== canon(omit(n, ['toast', '_at']))) return 'forbidden';
    }
    return 'ok';
  }
  if (key === 'tip_requests') {
    // 前の統合行（全員の分）：読むだけ（Codex #140 6766283780 の P2）。v720 から、アプリは人ごとの行に書き、この行には書かない
    // （統合行にしか無い記録を人ごとの行へ移すのは端末の中だけ。クラウドの統合行には触らない）。アプリはこの行の記録も読む（_splitRead）ので、
    // 変えられると人ごとの行の決まり（自分の Tip Rate は決めない・申請は本人だけ・決めたものは消さない）を通らずに Tip Rate を変えられた。
    // クラウドと同じ値は tpPut が書かずに通す。それ以外はだれも変えない（GM・CEO も）
    if (!Array.isArray(value)) return 'bad';
    return canon(cloud === undefined ? null : cloud) === canon(value) ? 'ok' : 'forbidden';
  }
  // spl_tip_requests_<名前>
  const name = key.slice(TP_TIP_PRE.length);
  if (!Array.isArray(value) || value.length > 2000) return 'bad';
  const C = Array.isArray(cloud) ? cloud : [];
  const cBy = new Map(); for (const r of C) { const id = tipId(r); if (id != null) cBy.set(id, r); }
  const nBy = new Map();
  for (const r of value) {
    const id = tipId(r);
    if (id == null || nBy.has(id)) return 'bad';
    nBy.set(id, r);
    if (!tipEntryOk(r, name) && !(cBy.has(id) && canon(cBy.get(id)) === canon(r))) return 'bad';   // 形のおかしな記録は、クラウドにもうある同じ記録だけ
  }
  // 本人か（Codex #140 6766283780 の P3）：名前の書き方の違い（全角・空白・大文字）をそろえ、この人の名前（PIN の印・確かめた写し・社員の表の
  // 自分の行：tpPut の tipActorNames）のどれかと同じなら本人。名前が 1 つも分からない人は、本人かを決められないので決めない・申請もしない
  const mine = new Set([a && a.name, ...((a && Array.isArray(a.names)) ? a.names : [])].map(tipNk).filter(Boolean));
  const self = mine.has(tipNk(name));
  // 決める人が自分の分かを見るときは、前の名前（社員の変更記録 employee_field_log：サーバーだけの表）も本人の名前とみなす。
  // 社員の表の名前は公開の鍵で書けるので、名前を変えてから前の名前の申請を承認する道を止める（Codex #141 6781928056 の P2-2）。
  // 申請（本人だけ）は今の名前だけ（前の名前で、いまその名前のほかの人の申請を足さない）
  const past = new Set(((a && Array.isArray(a.past)) ? a.past : []).map(tipNk).filter(Boolean));
  const decider = !!(a && a.dec) && mine.size > 0 && !self && !past.has(tipNk(name));
  for (const [id, o] of cBy) {
    const n = nBy.get(id);
    if (!n) return 'forbidden';   // 消さない（だれも）
    if (canon(o) === canon(n)) continue;
    if (!tipStampsOk(n)) return 'bad';
    // 承認センターの印だけが違う：だれでも（付け直す・古い写しが外す。率・状態・決めた時刻は同じ）
    if (canon(omit(o, TIP_STAMPS)) === canon(omit(n, TIP_STAMPS))) continue;
    if (!decider) return 'forbidden';
    if (!tipEntryOk(n, name) || n.name !== o.name || Number(n.rate) !== Number(o.rate)) return 'forbidden';
    if (o.status === '申請中') continue;   // 承認・却下（決める）・申請中のまま（決める人だけが直す）
    // 決めたもの：前の決定より新しい決定だけ（v1091 の合流と同じ。時刻の無い前の記録に時刻を付けるのも）。申請中には戻さない
    if (n.status === '申請中' || !(tipDecT(n) > tipDecT(o))) return 'forbidden';
  }
  for (const [id, n] of nBy) {
    if (cBy.has(id)) continue;
    if (!tipStampsOk(n)) return 'bad';
    if (n.status === '申請中') {   // 申請：本人だけ・決めた印なし
      if (!self || TIP_DEC_FIELDS.some(k => hasV(n, k))) return 'forbidden';
      continue;
    }
    // 引き上げ（決める人が、ほかの人の）。前の統合行にだけあった前の決定（時刻なし）を人ごとの行へ移すのも（v720 の畳み込み）
    if (decider) continue;
    return 'forbidden';
  }
  return 'ok';
}
// ---- v1142（段階 2b の 4 つ目）：採用（応募者・不採用ログ）とお悩み相談室（docs/SECURE_HR_V1142_JA.md）
//   applicants・reject_log・growthhub は、どれも app_state の 1 行（配列）。読むのも書くのもこの関数で（公開の鍵から外すのは、全部の端末を
//   1142 にしたあとの SQL 20261111090000）。見られる範囲はサーバーが決め、範囲の分だけ返す。書くのは 1 件ずつ（hr_op）：
//   サーバーが行を読み、その 1 件だけを直して、読んだ行が変わっていないときだけ書く（一部だけの写しで全体を上書きしない）。
//     応募者：CEO・GM・経理＝全部／AM＝確かめた担当の店＋「未分類」／G4＝自分の店＋「未分類」／店長・リーダー（SL・G2）＝自分の店／ほか＝なし
//     不採用ログ：応募者と同じ範囲（Moto さん 11/04：全部は CEO・GM・経理だけ）。足すのは「不採用にする」（hr_op reject）だけ
//     応募の入力の「前に不採用」の確かめ（hr_match）：全店の不採用ログから、当たった分だけ（日付・店・理由・メモ）
//     お悩み相談室：CEO・GM・経理＝全部／AM＝担当の店／G4・店長（SL の Store Manager）＝自分の店／ほか＝自分の相談だけ（今の画面と同じ）
export const HR_KEYS = ['applicants', 'reject_log', 'growthhub'];
export function hrIsKey(k) { return typeof k === 'string' && HR_KEYS.includes(k); }
const HR_ALL = ['ceo', 'gm', 'office'];
const HR_LABEL = { ceo: 'CEO', gm: 'GM', office: '経理' };
const HR_UNSORTED = '未分類';
const HR_CID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const AP_ACTIVE = ['応募中', '新規応募', '要確認'];
const HR_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export function hrStr(v, max) { return typeof v === 'string' ? v.trim().slice(0, max) : (typeof v === 'number' && Number.isFinite(v) ? String(v).slice(0, max) : ''); }
// 前に不採用の人か（アプリの findPriorRejects と同じ：名前・電話（7 桁以上）・メールのどれかが同じ）
export function hrMatches(probe, log) {
  const name = String((probe && probe.name) || '').trim().toLowerCase();
  const phone = String((probe && probe.phone) || '').replace(/[^0-9]/g, '');
  const email = String((probe && probe.email) || '').trim().toLowerCase();
  return (Array.isArray(log) ? log : []).filter(r => {
    if (!r || typeof r !== 'object') return false;
    const rn = String(r.name || '').trim().toLowerCase(), rp = String(r.phone || '').replace(/[^0-9]/g, ''), re = String(r.email || '').trim().toLowerCase();
    return (!!name && rn === name) || (!!phone && phone.length >= 7 && rp === phone) || (!!email && re === email);
  });
}
// 当たった不採用の記録から見せる分（名前・電話・メールは出さない＝入れた人がもう知っている）
export function hrPrior(r) { return { rejectDate: hrStr(r.rejectDate, 40), store: hrStr(r.store, 80), reason: hrStr(r.reason, 300), memo: hrStr(r.memo, 2000) }; }
// 応募者の 1 件（アプリが送る形）。_ で始まる欄（_prior など、この関数が付けたもの）は落とす
export function hrApClean(rec) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;
  const x = {};
  for (const [k, v] of Object.entries(rec)) if (k.charAt(0) !== '_') x[k] = v;
  if (typeof x.id !== 'string' || !HR_ID_RE.test(x.id)) return null;
  if (typeof x.store !== 'string' || !x.store.trim() || x.store.length > 80) return null;
  if (typeof x.name !== 'string' || !x.name.trim() || x.name.length > 200) return null;
  if (typeof x.status !== 'string' || x.status.length > 40) return null;
  let s; try { s = JSON.stringify(x); } catch { return null; }
  if (s.length > 50000) return null;
  return x;
}
export function hrApStrip(rec) {
  const x = {};
  if (rec && typeof rec === 'object' && !Array.isArray(rec)) for (const [k, v] of Object.entries(rec)) if (k.charAt(0) !== '_') x[k] = v;
  return x;
}
// ---- v1144（段階 2b の 6 つ目）：従業員の表の個人の欄（docs/SECURE_PII_V1144_JA.md）
//   生年月日（dob）・会社カードの下 4 桁（cardLast4）・医療／歯科保険の加入（insurance・dental）・会社負担の保険料（月額・insuranceAmt）は、
//   従業員の表（公開の鍵で読める）から外し、app_state の 1 行 emp_pii（社員 ID → 欄）に置く。読み書きはこの関数で（pii_get・pii_op）。
//   SQL 20261113090000 が、従業員の表に残っている欄を emp_pii に写して消す（それまでは、emp_pii に無い人は従業員の表の値を読む）。
//   見られる人（Moto さん 11/09：今の従業員マスターと同じ）：CEO・GM＝全員の 5 つ／経理・Head Chef＝全員の 4 つ（保険料を除く）／
//   AM＝担当の店（応援も）と全店（ALL）の人の 4 つ（本部（OFFICE）の人は応援が担当の店のときだけ。v1207 で一覧には出すが、個人の欄は出さない＝Moto さん 11/23「C」）／
//   事務Crew＝生年月日があるかだけ（エラーセンターの確かめ）／ほか＝なし。全員ではない人（AM）には、見られる人の社員 ID（ids）も返す（アプリが個人の欄を止める）。
//   Head Chef は、今の社員の表と GM・CEO が確かめた写し（wr_people.chef・SQL 20261113080000）の両方で Head Chef の人だけ（Codex #138 P1-1）。
//   保険料（人ごと）は GM・CEO だけ（今の画面で直せる人）。店ごとの合計（人件費に入れる）はだれにでも返す（ins_totals・ログイン不要。
//   店舗の PIN のタブレットでも人件費が今と同じになるように。Moto さん 11/09）。
//   カードの下 4 桁の照合（card_match）：レシート管理を使える人（自分の PIN・メールのログイン）に、当たった人の ID と名前だけ（Moto さん 11/09）。
export const PII_KEY = 'emp_pii';
export const PII_FIELDS = ['dob', 'cardLast4', 'insurance', 'dental', 'insuranceAmt'];
export const PII_HR = ['dob', 'cardLast4', 'insurance', 'dental'];
const PII_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export function piiIsKey(k) { return k === PII_KEY; }
// 比べるための形（空・無い・false をそろえる。アプリの piiCmp と同じ）
export function piiCmp(k, v) {
  if (k === 'insurance' || k === 'dental') return v === true || v === 'true';
  if (k === 'insuranceAmt') { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; }
  return v == null ? '' : String(v).trim();
}
// 書くときの形（おかしな値は undefined＝断る）
export function piiValid(k, v) {
  if (k === 'dob') {
    if (v === '' || v === null || v === undefined) return '';
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
    const [y, m, d] = v.split('-').map(Number), t = new Date(Date.UTC(y, m - 1, d));
    if (y < 1900 || y > 2100 || t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return undefined;
    return v;
  }
  if (k === 'cardLast4') {
    if (v === '' || v === null || v === undefined) return '';
    return typeof v === 'string' && /^\d{4}(,\d{4}){0,9}$/.test(v) ? v : undefined;
  }
  if (k === 'insurance' || k === 'dental') return typeof v === 'boolean' ? v : undefined;
  if (k === 'insuranceAmt') {
    if (v === null || v === undefined || v === '') return null;
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100000 ? v : undefined;
  }
  return undefined;
}
// 返すときの形（前からの値は形を問わず、短い文字・真偽・数だけ）
function piiOut(v) {
  if (typeof v === 'boolean' || v === null) return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') return v.slice(0, 200);
  return null;
}
// 退職・OS を止めた人（work-requests の wr_emp_out と同じ）
const empOut = e => { const d = obj(e && e.data) || {}; return String((e && e.status) || '') === '退職' || String(d.status || '') === '退職' || String(d.osDisabled) === 'true'; };
// 肩書きと役割からのグレード（SQL の wr_grade と同じ。大きいほう）
const TITLE_G = { 'General Manager': 6, 'Area Manager': 5, 'Corporate Chef': 5, 'Customer Service Manager': 5, 'Store Manager': 4, 'Head Chef': 4, 'Office Manager': 4, 'Accountant': 4,
  'Server Leader': 3, 'Kitchen Leader': 3, 'Operation Leader': 3, 'Store Leader': 3, 'Accounting Leader': 3, 'Crew Leader': 2, 'Office Crew Leader': 2,
  'Crew': 1, 'Office Crew': 1, 'Office Staff': 1, 'Prep': 1, 'Prep Specialist': 1 };
const ROLE_G = { ceo: 7, gm: 6, am: 5, g4: 4, chef: 4, sl: 3, g2: 2 };
export function wrGrade(title, role) {
  const t = Object.prototype.hasOwnProperty.call(TITLE_G, String(title == null ? '' : title).trim()) ? TITLE_G[String(title).trim()] : 0;
  const r = Object.prototype.hasOwnProperty.call(ROLE_G, String(role || '')) ? ROLE_G[role] : 1;
  return Math.max(t, r);
}
// アプリの empGrade（肩書きが先・無ければ役割）と cgPermOf（専門職 × グレードの権限の行）
const APP_TITLE_G = { G1: ['Crew', 'Office Crew', 'Office Staff', 'Prep', 'Prep Specialist'], G2: ['Crew Leader', 'Office Crew Leader'],
  G3: ['Server Leader', 'Kitchen Leader', 'Operation Leader', 'Store Leader', 'Accounting Leader'], G4: ['Store Manager', 'Head Chef', 'Office Manager', 'Accountant'],
  G5: ['Area Manager', 'Corporate Chef', 'Customer Service Manager'], G6: ['General Manager'] };
const APP_ROLE_G = { gm: 'G6', am: 'G5', g4: 'G4', chef: 'G4', sl: 'G3', g2: 'G2', crew: 'G1', office_crew: 'G1' };
export function appGrade(title, role) {
  for (const g of Object.keys(APP_TITLE_G)) if (title && APP_TITLE_G[g].includes(title)) return g;
  return APP_ROLE_G[role] || '';
}
const SPEC_DEPTS = ['経理', '調理', 'サービス', 'マーケ'];
const TITLE_DEPT = { 'Accountant': '経理', 'Office Manager': '経理', 'Office Crew Leader': '経理', 'Accounting Leader': '経理', 'Head Chef': '調理', 'Corporate Chef': '調理', 'Customer Service Manager': 'サービス' };
const CHEF_TITLES = ['Head Chef', 'Corporate Chef'];
// 社員の表（今）で Head Chef か：役割 chef か、肩書きが Head Chef・Corporate Chef（列、無ければ中身）。SQL の wr_chef と同じ決まり（列で見る）
const liveChef = e => { const d = obj(e && e.data) || {}; return String((e && e.role) || d.role || '') === 'chef' || CHEF_TITLES.includes(String((e && e.title) || d.title || '').trim()); };
const HQ_ROLES = ['office', 'office_crew', 'chef'];   // 経理・事務Crew が見る本部の人（Office管理のメンバー）
const OFFICE_ROLES = ['office', 'office_crew'];
// キーの順によらない文字（クラウドの jsonb はキーを並べ替えて返す）
function canon(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v);
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
}
const pendingSt = s => s == null || s === '申請中';

const safeErr = e => String((e && (e.code || e.message)) || e || 'error').replace(/(key|token|secret|bearer|pin)[^\s]*/gi, '$1:***').slice(0, 200);
const err = (code, status) => { const e = new Error(code); e.code = code; e.status = status; return e; };
const bad = () => err('bad_value', 400);
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const arr = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string' && x && x.length <= 64) : []);
const te = new TextEncoder();
const hex = buf => Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
async function sha256(s) { return hex(await crypto.subtle.digest('SHA-256', te.encode(String(s)))); }

// ================================================================ v1147：Tip の期間の確定（tip_cf_<店>_<年>）・注意ログ（warnings_<店>）（docs/SECURE_TIP_CF_V1147_JA.md）
// 店ごとの行（丸ごと）。見られる店の行だけを返し、書くのも見られる店の行だけ（今の画面と同じ。Moto さん 11/10「読む人も書く人も絞る」）。
// キーの決まり（アプリの scIsKey・SQL の ss_secret_key と同じ）：tip_cf_ か warnings_ で始まり、その後ろに 1 文字以上（200 字まで）。
export const SC_TIP_PRE = 'tip_cf_', SC_WN_PRE = 'warnings_';
export function scIsKey(k) {
  return typeof k === 'string' && k.length <= 200
    && ((k.startsWith(SC_TIP_PRE) && k.length > SC_TIP_PRE.length) || (k.startsWith(SC_WN_PRE) && k.length > SC_WN_PRE.length));
}
// { kind: 'tip'|'wn', store, year }。tip_cf_ の形（tip_cf_<店>_<4 桁の年>）でなければ store は null（全店を見られる人にだけ見える・だれも書かない）
export function scParse(k) {
  if (!scIsKey(k)) return null;
  if (k.startsWith(SC_TIP_PRE)) { const m = /^tip_cf_(.+)_(\d{4})$/.exec(k); return { kind: 'tip', store: m ? m[1] : null, year: m ? m[2] : null }; }
  return { kind: 'wn', store: k.slice(SC_WN_PRE.length), year: null };
}
// 見られるか（sc：scScope の答え）
export function scCanRead(k, sc) {
  const p = scParse(k);
  if (!p || !sc) return false;
  if (!(p.kind === 'tip' ? sc.tip : sc.wn)) return false;
  return sc.all || (p.store != null && sc.stores.includes(p.store));
}
const asVal = v => { if (typeof v === 'string') { try { return JSON.parse(v); } catch { return v; } } return v; };   // 前の版が JSON の文字で書いた行
// Tip の期間の確定：{ 初日（YYYY-MM-DD）: 記録 }。記録は確定（status 確定済み・初日 from）か、解除の印（_deleted:true）。
// 消さない（解除は印）。変えた記録だけを見る：確定＝見られる人（確定のボタンは画面を開ける人みんな）／解除・例外承認（forced）＝CEO・GM・経理（画面と同じ）
function tcfRecOk(day, r) {
  if (!obj(r) || JSON.stringify(r).length > 300000) return false;
  if (r._deleted === true) return true;
  if (r.status !== '確定済み') return false;
  if (r.from !== undefined && r.from !== day) return false;
  if (r.rows !== undefined && (!Array.isArray(r.rows) || r.rows.length > 2000)) return false;
  return true;
}
export function tcfCheck(year, cloud, value, sc) {
  value = asVal(value);
  if (!obj(value) || !year) return 'bad';
  const cur = obj(asVal(cloud)) || {};
  for (const d of Object.keys(cur)) if (!Object.prototype.hasOwnProperty.call(value, d)) return 'forbidden';   // 記録を消さない（解除は取り消しの印）
  for (const [d, r] of Object.entries(value)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d.slice(0, 4) !== year) return 'bad';
    if (Object.prototype.hasOwnProperty.call(cur, d) && canon(cur[d]) === canon(r)) continue;
    if (!tcfRecOk(d, r)) return 'bad';
    // 解除・例外承認と、確定済みの記録を別の中身にする（解除して確定し直すのと同じ）は、解除できる人（画面でも確定済みは「確定解除」だけ）
    const live = Object.prototype.hasOwnProperty.call(cur, d) && obj(cur[d]) && cur[d]._deleted !== true;
    if (r._deleted === true || r.forced === true || live) { if (!sc.unlock) return 'forbidden'; }
    else if (!sc.confirm) return 'forbidden';
  }
  return 'ok';
}
// 注意ログ：[{ date, by, reason, id, _mut }]。足すだけ（消さない・書き換えない。保存の印 _mut と、id の無い前の記録に付ける id は変えてよい）。
// 足せるのは記録のボタンを押せる人（wnWrite）。鍵はアプリの _wnKey と同じ（id、無ければ中身から）
export function wnKey(w) {
  if (w && w.id != null) return String(w.id);
  const s = String((w && w.date) || '') + '|' + String((w && w.by) || '') + '|' + String((w && w.reason) || '');
  let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return 'w' + h.toString(36);
}
const WN_FIELDS = new Set(['date', 'by', 'reason', 'id', '_mut']);
function wnRecOk(x) {
  if (!obj(x)) return false;
  for (const k of Object.keys(x)) if (!WN_FIELDS.has(k)) return false;
  const s = (v, n) => v === undefined || v === null || (typeof v === 'string' && v.length <= n);
  if (!s(x.date, 60) || !s(x.by, 120) || !s(x.reason, 4000)) return false;
  if (x.id !== undefined && x.id !== null && !((typeof x.id === 'string' && x.id.length <= 80) || (typeof x.id === 'number' && Number.isFinite(x.id)))) return false;
  if (x._mut !== undefined && !(typeof x._mut === 'number' && Number.isFinite(x._mut))) return false;
  return true;
}
export function wnCheck(cloud, value, sc) {
  value = asVal(value);
  if (!Array.isArray(value) || value.length > 5000) return 'bad';
  if (!value.every(x => obj(x))) return 'bad';
  const cur = (Array.isArray(asVal(cloud)) ? asVal(cloud) : []).filter(x => obj(x));
  // 比べる形：保存の印 _mut と id は除く（同じ鍵の中で比べる。鍵は id から、id の無い前の記録は中身から作るので、id が違えば鍵も違う。
  // id の無い前の記録に、アプリが中身から作った鍵を id として付けるのは書き換えではない）
  const form = x => { const y = { ...x }; delete y._mut; delete y.id; return canon(y); };
  const group = list => { const m = new Map(); for (const x of list) { const k = wnKey(x); if (!m.has(k)) m.set(k, new Set()); m.get(k).add(form(x)); } return m; };
  const curBy = group(cur), valBy = group(value);
  for (const [k, forms] of curBy) {
    const v = valBy.get(k);
    if (!v) return 'forbidden';                                                  // 消さない
    for (const f of forms) if (!v.has(f)) return 'forbidden';                    // 書き換えない
    for (const f of v) if (!forms.has(f)) return 'forbidden';                    // 同じ鍵（id）で中身の違う記録を足さない（記録しない人が鍵を借りて足す道にしない）
  }
  let added = false;
  for (const x of value) {
    if (curBy.has(wnKey(x))) continue;
    if (!wnRecOk(x)) return 'bad';
    added = true;
  }
  if (added && !sc.wnWrite) return 'forbidden';
  return 'ok';
}

// ================================================================ v1148：グレード履歴・賞与の個人設定・G3 の職種を読む人（docs/SECURE_GRADE_BONUS_READ_V1148_JA.md）
// 3 つとも app_state の 1 行（人ごとの記録の地図）。書くのは前から GM・CEO だけ（v1143・v1145 の swPut）。v1148 で読むのも絞る（Moto さん 11/10「Career Score と同じ範囲に」）：
//   CEO・GM＝全部／ほかの人＝Career Score で見られる人（csScope の see）と本人の分だけ（地図をその人の記録だけにして返す）／
//   経理・事務Crew のグレード履歴だけ全部（HR・福利厚生の画面が全員の「その日のグレード」を見る＝今の画面と同じ。Moto さんに伝える）。
export const GB_KEYS = ['grade_hist', 'bonus_eval_ovr', 'bonus_track'];
export function gbIsKey(k) { return typeof k === 'string' && GB_KEYS.includes(k); }
// 記録のキー → 従業員 ID（アプリの ghAll・kevPutVer・btrKey と同じ形）。読めなければ null（その記録はだれにも分けない＝狭いほう）
//   grade_hist：<従業員>／bonus_eval_ovr：<従業員>|<適用開始の四半期>／bonus_track：<四半期>|<従業員>
export function gbEntryId(key, k) {
  if (typeof k !== 'string' || !k) return null;
  if (key === 'grade_hist') return k;
  if (key === 'bonus_eval_ovr') { const i = k.lastIndexOf('|'); return i > 0 ? k.slice(0, i) : null; }
  if (key === 'bonus_track') { const i = k.indexOf('|'); return i >= 0 && i < k.length - 1 ? k.slice(i + 1) : null; }
  return null;
}
// 見られる人（ids：従業員 ID の Set）の記録だけの地図。地図でない値（前の版の文字・配列など）は {}（狭いほう）
export function gbProject(key, value, ids) {
  const m = obj(asVal(value));
  const o = {};
  if (!m || !ids) return o;
  for (const [k, v] of Object.entries(m)) { const id = gbEntryId(key, k); if (id && ids.has(id)) o[k] = v; }
  return o;
}
// そのキーを読む形（gb：gbScope の答え）：'all'（全部）／'scoped'（見られる人の分だけ）／'none'
export function gbLevel(gb, key) {
  if (!gb || !gbIsKey(key)) return 'none';
  if (gb.all.includes(key)) return 'all';
  return gb.ids ? 'scoped' : 'none';
}

// PostgREST の updated_at（小数 0〜6 桁）→ マイクロ秒。読めなければ null（アプリの _tsMicro と同じ）
export function tsMicro(s) {
  if (s == null) return null;
  const m = /^(\d{4}-\d{2}-\d{2})[Tt ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|z|[+-]\d{2}(?::?\d{2})?)?$/.exec(String(s).trim());
  if (!m) return null;
  let off = m[4] || 'Z';
  if (off !== 'Z' && off !== 'z') { let o = off.replace(':', ''); if (o.length === 3) o += '00'; off = o.slice(0, 3) + ':' + o.slice(3, 5); } else off = 'Z';
  const sec = Date.parse(m[1] + 'T' + m[2] + off);
  if (!Number.isFinite(sec)) return null;
  return sec * 1000 + Number(((m[3] || '') + '000000').slice(0, 6));
}

// ---- 見せる形（proj）
function goalsOf(e) {
  const g = Array.isArray(e && e.goals) ? e.goals : [];
  return g.filter(x => x && typeof x === 'object' && !x.done && String(x.text || '').trim())
    .slice(0, 50).map(x => ({ text: String(x.text).slice(0, 500), due: typeof x.due === 'string' ? x.due.slice(0, 20) : '' }));
}
export function projKarte(v, mayGoals) {
  const out = {};
  const m = obj(v); if (!m) return out;
  for (const [id, e] of Object.entries(m)) {
    if (!obj(e) || id.length > 64 || id.startsWith('__')) continue;
    const p = {};
    if (typeof e.hireDate === 'string' && e.hireDate && e.hireDate.length <= 30) p.hireDate = e.hireDate;
    if (mayGoals(id)) { const g = goalsOf(e); if (g.length) p.goals = g; }
    if (Object.keys(p).length) out[id] = p;
  }
  return out;
}
// アプリの kbCfgPlain と同じ読み方（包んだ形 __st は、外側の欄が中より先）
const KB_ST_META = { __st: 1, v: 1, _at: 1, _by: 1, _deleted: 1 };
function kbPlain(r, depth = 0) {
  if (!(obj(r) && r.__st === 1) || depth > 20) return r;
  const top = {}; for (const k of Object.keys(r)) if (!KB_ST_META[k]) top[k] = r[k];
  const inner = kbPlain(r.v, depth + 1);
  return { ...(obj(inner) || {}), ...top };
}
export function projKbCfg(v) {
  const r = obj(kbPlain(v)); if (!r) return {};
  const q = r.quarter;
  return (typeof q === 'string' && q.length <= 20) || (typeof q === 'number' && Number.isFinite(q)) ? { quarter: q } : {};
}
// メールのログインか：Bearer が JWT で role が authenticated（公開の鍵（role anon）・新しい形の鍵（JWT でない）はメールのログインでない）
export function jwtRole(tok) {
  try {
    const p = String(tok).split('.');
    if (p.length !== 3 || p[1].length > 4000) return '';
    const b = p[1].replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b + '==='.slice((b.length + 3) % 4));
    const j = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))));
    return j && typeof j.role === 'string' ? j.role : '';
  } catch { return ''; }
}

// ================================================================ v1152：通知（app_state の notifications・段階 2b の最後）
//   前：1 つの行（新しい 500 件の配列）を公開の鍵でだれでも読めて書けた（退職の理由・採用した人の名前・相談の題名・個人あての知らせ）。
//   いま：読むのはこの関数の nt だけで、ログインした人の宛先の分（画面の notifForMe と同じ決まり）と自分が出した分。
//     書くのは「足す」と「自分の既読・確認の印」だけ（ほかの人の印・中身は変えない・消さない）。読んだ行が変わっていないときだけ書く。
//     足すのは、ログインを確かめられない端末（店舗の PIN のタブレット・PIN が初期の人）からもできる（今までどおりだれでも足せる。読めない）。
//   Moto さん 11/12：店のタブレットには通知を出さない（各自の PIN で見る）。docs/SECURE_NOTIFICATIONS_V1152_JA.md
export const NT_KEY = 'notifications';
export const NT_MAX = 500;            // 残す数（アプリの mergeNotifs と同じ。新しい順に 500）
export const NT_ADD_MAX = 20;         // 1 回に足す数
export const NT_MARK_MAX = 500;       // 1 回に付ける既読・確認の印の数
export const NT_ALL_ROLES = ['ceo', 'gm', 'office', 'office_crew'];   // 全店（画面の notifForMe と同じ）
// 社員の表の役割（公開の鍵で書ける）を宛先の役割に使うのは、GM・CEO が確かめた写し（wr_people）のグレードが足りるときだけ（v1147 と同じ考え）
export const NT_STAFF_NEED = { g2: 2, sl: 3, g4: 4, chef: 4 };
// 宛先の役割：アプリはログインで g2 を sl、g4 を am として扱う（index.html の ROLE_ALIAS・_applyRole）。通知の宛先（toRoles）もその名前なので、
// 確かめた役割を同じ名前にそろえる（Codex #146 6845284151・6846844817 P2：前は g2・g4 のまま比べ、確かめた G2・G4 に役割あての通知が届かなかった）
export const NT_ROLE_ALIAS = { g2: 'sl', g4: 'am' };
export const NT_SYS = 'システム';
const NT_ID_RE = /^[A-Za-z0-9_:.-]{1,100}$/;
const NT_FIELD_RE = /^[A-Za-z][A-Za-z0-9_]{0,30}$/;
const NT_STR = { type: 40, title: 300, text: 2000, toUser: 120, toStore: 40, page: 60, refId: 200, by: 120 };
export function ntIsKey(k) { return k === NT_KEY; }
// 足す通知の形を確かめて整える（合わなければ null＝足さない）。既読・確認の印と「_」で始まる欄はサーバーが決める
export function ntClean(x, nowMs) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const id = typeof x.id === 'string' ? x.id : (typeof x.id === 'number' && Number.isSafeInteger(x.id) ? String(x.id) : '');
  if (!NT_ID_RE.test(id)) return null;
  const out = { id };
  for (const [k, v] of Object.entries(x)) {
    if (k === 'id' || k === 'readBy' || k === 'ackBy' || k === 'at' || k.startsWith('_')) continue;
    if (!NT_FIELD_RE.test(k)) return null;
    if (v === undefined) continue;
    if (k === 'toRoles') {
      if (!Array.isArray(v) || v.length > 12 || v.some(r => typeof r !== 'string' || !/^[a-z_]{1,20}$/.test(r))) return null;
      out.toRoles = [...new Set(v)]; continue;
    }
    if (Object.prototype.hasOwnProperty.call(NT_STR, k)) {
      if (v === null) continue;
      if (typeof v !== 'string' && !(typeof v === 'number' && Number.isFinite(v))) return null;
      out[k] = String(v).slice(0, NT_STR[k]); continue;
    }
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) { out[k] = v; continue; }
    if (typeof v === 'string') { out[k] = v.slice(0, 500); continue; }
    if (typeof v === 'object') { const sj = JSON.stringify(v); if (sj.length > 1000) return null; out[k] = JSON.parse(sj); continue; }   // rbFocus など小さな入れ物
    return null;
  }
  if (JSON.stringify(out).length > 6000) return null;
  const t = typeof x.at === 'string' && x.at.length <= 40 ? Date.parse(x.at) : NaN;
  // 時計の進んだ端末の時刻はいつまでも一番上に出るので、先の時刻（5 分より先）と古すぎる時刻は今にする
  out.at = new Date(Number.isFinite(t) && t <= nowMs + 300000 && t >= nowMs - 400 * 86400000 ? t : nowMs).toISOString();
  out.readBy = []; out.ackBy = [];
  return out;
}
// この人に見せる通知か（画面の notifForMe と同じ決まり。自分が出した分も返す＝同じものを二度足さないため。画面は自分の分を出さない）
//   c：{ name, role（宛先の役割）, all（全店）, stores（Set）, sm（Store Manager） }
export function ntVisible(n, c) {
  if (!n || typeof n !== 'object' || Array.isArray(n) || !c) return false;
  const nm = c.nameOk === false ? '' : c.name;   // 同じ名前の人がほかにいる（退職の人も）：名前あての通知・自分が出した通知は返さない（だれのものか分からない）
  if (nm && n.by === nm) return true;
  if (n.toUser) return !!nm && n.toUser === nm;
  const roles = Array.isArray(n.toRoles) ? n.toRoles : [];
  const rm = () => !!c.role && (roles.includes(c.role) || (c.sm === true && roles.includes('sm')));
  if (n.toStore) {
    if (!(c.all || (c.stores && c.stores.has(String(n.toStore))))) return false;
    return roles.length ? rm() : true;
  }
  return roles.length ? rm() : false;
}

// ================================================================ v1193：画面の表示（UI案95・docs/PAGE_VIEW_V1193_JA.md）
// 中身：{ v:1, off:bool, cols:{ <列>:{ <ノード>:'s'|'h' } }, people:{ <社員ID>:{ <ノード>:'s'|'h' } }, only:{ 'p:<画面>':[社員ID…] } }
//   列：g1〜g6（店の人のグレード）・am・chef（Head Chef）・acct（経理・事務共通）。CEO・GM はいつも全部（固定）なので列が無い。
//   v1197（UI案96 の 6B）：tab（店のタブレット＝店舗の PIN の共有ログイン）。中タブ（p:）だけ。人の例外・指定スタッフ限定は無い（人ではないため）。
//   ノード：p:<画面の ID>（中タブ）・c:<カードの ID>（マイページのカード）・g1:<グループの ID>（G1 の画面の大タブ。g1 の列と人の例外だけ）。
//   固定のもの（承認・閲覧設定・成長カルテ・中間レビュー・承認センター・セキュアページのカード）は中身に入れられない（画面がいつもの決まりで出す）。
//   v1243（UI案102・Moto さん 11/30「全部Aで」）：S の等級の列 so1〜so6（S Office）・sc1〜sc6（S Chef）。中タブ（p:）とカード（c:）。
//   列は、Career Score 2026 Q4 の評価表（csq4_assign・従業員マスターの 1 人の画面で GM・CEO が決める）が S Office／S Chef の人で、
//   役割が経理・事務Crew（S Office）・Head Chef（S Chef）の人だけに当てる（pv_get の scol）。中身にその列が無いあいだは今の列（acct・chef）のまま。
export const PV_S_COLS = ['so1', 'so2', 'so3', 'so4', 'so5', 'so6', 'sc1', 'sc2', 'sc3', 'sc4', 'sc5', 'sc6'];
export const PV_COLS = ['g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'am', 'chef', 'acct', 'tab', ...PV_S_COLS];
// 評価表（system・grade）と役割 → S の列（当てはまらなければ null）
export function pvSCol(role, system, grade) {
  const m = /^S([1-6])$/.exec(String(grade || ''));
  if (!m) return null;
  if (system === 'S_OFFICE' && (role === 'office' || role === 'office_crew')) return 'so' + m[1];
  if (system === 'S_CHEF' && role === 'chef') return 'sc' + m[1];
  return null;
}
export const PV_NEVER = ['p:ar_settings', 'p:growth_karte', 'p:mid_review', 'p:approval', 'c:secure'];
export const PV_NODE_RE = /^(?:p|c|g1):[a-z][a-z0-9_]{0,48}$/;
export const PV_EMP_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
export const PV_MAX = 400000;
function pvNodes(m, allow) {
  if (!obj(m)) return null;
  const ks = Object.keys(m);
  if (ks.length > 800) return null;
  const o = {};
  for (const k of ks) {
    if (!PV_NODE_RE.test(k) || PV_NEVER.includes(k) || !allow(k.slice(0, k.indexOf(':')))) return null;
    if (m[k] !== 's' && m[k] !== 'h') return null;
    o[k] = m[k];
  }
  return o;
}
// 形を確かめて整える（合わなければ null）。off はいつも true／false で持つ（同じ中身を同じ文字にする）
export function pvCheck(doc) {
  if (!obj(doc)) return null;
  if (Object.keys(doc).some(k => !['v', 'off', 'cols', 'people', 'only'].includes(k))) return null;
  if (doc.v !== 1) return null;
  if (doc.off !== undefined && typeof doc.off !== 'boolean') return null;
  const cols = doc.cols === undefined ? {} : doc.cols, people = doc.people === undefined ? {} : doc.people, only = doc.only === undefined ? {} : doc.only;
  if (!obj(cols) || !obj(people) || !obj(only)) return null;
  const out = { v: 1, off: doc.off === true, cols: {}, people: {}, only: {} };
  for (const c of Object.keys(cols)) {
    if (!PV_COLS.includes(c)) return null;
    const n = pvNodes(cols[c], c === 'g1' ? (t => t === 'g1' || t === 'c') : c === 'tab' ? (t => t === 'p') : (t => t === 'p' || t === 'c'));
    if (!n) return null;
    out.cols[c] = n;
  }
  const pk = Object.keys(people);
  if (pk.length > 3000) return null;
  for (const e of pk) {
    if (!PV_EMP_RE.test(e)) return null;
    const n = pvNodes(people[e], () => true);
    if (!n) return null;
    if (Object.keys(n).length) out.people[e] = n;
  }
  const ok = Object.keys(only);
  if (ok.length > 300) return null;
  for (const k of ok) {
    if (!PV_NODE_RE.test(k) || !k.startsWith('p:') || PV_NEVER.includes(k)) return null;
    const l = only[k];
    if (!Array.isArray(l) || l.length < 1 || l.length > 500) return null;
    if (l.some(e => typeof e !== 'string' || !PV_EMP_RE.test(e)) || new Set(l).size !== l.length) return null;
    out.only[k] = l.slice();
  }
  if (JSON.stringify(out).length > PV_MAX) return null;
  return out;
}
// ログインした人に返す形：列は全部（どの画面をどの列に出すかは秘密ではない）・人の例外は自分の分だけ・指定スタッフ限定は自分が入っているかだけ
export function pvProject(doc, emp) {
  const mine = emp && obj(doc.people[emp]) ? doc.people[emp] : {};
  const only = {};
  for (const k of Object.keys(doc.only)) only[k] = !!(emp && doc.only[k].includes(emp));
  return { cols: doc.cols, mine, only };
}

// ---- Career Score 2026 Q4（新制度・段階 3-1）：評価表・評価・本人への共有・見直しの申し出・今までの記録の写し（docs/CAREER_SCORE_Q4_JA.md の 7）。
//   表は csq4_*（SQL 20261214090000。公開の鍵では読めない・書けない）。計算は careerscore/q4-core.mjs そのもの（csq4.gen.mjs）で、
//   端末が送った総合点・状態は使わない（明細から毎回計算し直して SQL に渡す）。だれが何をできるかは下の cs4Ctx（Claude が決めた・Moto さんに確かめる）。
export const CS4_PERIOD = CSQ4_MASTER.period.quarter;
export const CS4_VERSION = CSQ4_MASTER.version;
const CS4_SYSTEMS = ['G', 'S_CHEF', 'S_OFFICE', 'PREP'];
const CS4_ITEMS = Object.fromEntries(CS4_SYSTEMS.map(s => [s, new Set(CSQ4.csq4System(CSQ4_MASTER, s).items.map(i => i.id))]));
const CS4_STATUS = Object.values(CSQ4.STATUS);
const CS4_NA = CSQ4.NA_REASON;
// 端末が書ける欄・サーバーが付ける欄（送られてきても使わない）・変えたら理由が要る欄・文字の欄・本人に共有する欄
const CS4_EDIT = ['status', 'score', 'naReasonType', 'naReason', 'unassignedReason', 'periodOnly', 'periodFrom', 'periodTo', 'evidence', 'feedbackComment', 'changeReason'];
const CS4_SERVER = ['prevStatus', 'byEmp', 'byName', 'at'];
const CS4_CORE = ['status', 'score', 'naReasonType', 'periodOnly', 'periodFrom', 'periodTo'];
const CS4_TEXT = ['naReason', 'unassignedReason', 'evidence', 'feedbackComment', 'changeReason'];
const CS4_KEEP = CS4_TEXT.filter(k => k !== 'changeReason');   // 明細に残す文（変えた理由は記録（csq4_log）にだけ。#214 のレビュー：前の理由を次の変更に使わせない）
const CS4_SHARE = ['status', 'score', 'naReasonType', 'naReason', 'periodFrom', 'periodTo', 'unassignedReason', 'feedbackComment'];
// 形の誤り（保存しない）。理由・期間の書き忘れは下書きに残せる（計算では未評価・確定できない＝result.entryErrors）
const CS4_HARD = ['unknown_item', 'bad_entry', 'bad_status', 'unassigned_only_g', 'bad_score', 'na_reason_type_g_only'];
const CS4_DAY = /^\d{4}-\d{2}-\d{2}$/;
const CS4_DEC = /^\d{1,12}(\.\d{1,6})?$/;
const CS4_TRACK = { kt: 'Kitchen中心', sv: 'Server中心', op: '両部門育成' };   // 賞与の G3 の職種（bonus_track）→ G の型（答え 2 A の初めの提案）
const CS4_TITLE_TYPE = { 'Kitchen Leader': 'Kitchen中心', 'Server Leader': 'Server中心', 'Operation Leader': '両部門育成' };
const CS4_TOP_TYPE = { 4: '店長', 5: '管轄責任', 6: '全社責任' };
const CS4_OFFICE_TITLES = ['Office Crew', 'Office Staff', 'Office Crew Leader', 'Accounting Leader', 'Office Manager', 'Accountant'];
const CS4_PREP_TITLES = ['Prep', 'Prep Specialist'];
const CS4_Q = CSQ4.csq4System(CSQ4_MASTER, 'PREP').quality.map(q => q.id);
const CS4_STEPS = CSQ4.csq4System(CSQ4_MASTER, 'PREP').pay.map(p => p.step);
const CS4_OPEN = ['draft', 'submitted', 'returned'];

function cs4Txt(v, max) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length > max ? null : t;
}
// 1 項目の明細を確かめて、状態に要る欄だけにする。{ entry }（null＝未評価に戻す）か { error }
export function cs4CleanEntry(sys, id, e) {
  if (!CS4_ITEMS[sys] || typeof id !== 'string' || !CS4_ITEMS[sys].has(id)) return { error: 'unknown_item' };
  if (e === null) return { entry: null };
  if (!obj(e)) return { error: 'bad_entry' };
  for (const k of Object.keys(e)) if (!CS4_EDIT.includes(k) && !CS4_SERVER.includes(k)) return { error: 'bad_field' };
  const st = e.status;
  if (!CS4_STATUS.includes(st)) return { error: 'bad_status' };
  const out = { status: st };
  for (const k of CS4_TEXT) {
    const t = cs4Txt(e[k], 1000);
    if (t === null) return { error: 'bad_text' };
    if (t) out[k] = t;
  }
  const noScore = e.score === undefined || e.score === null;
  if (st === 'SCORED') {
    if (!Number.isInteger(e.score) || e.score < 0 || e.score > 3) return { error: 'bad_score' };
    out.score = e.score;
  } else if (st === 'UNASSIGNED') {
    if (!noScore && e.score !== 0) return { error: 'bad_score' };
    out.score = 0;     // 未担当は 0 点で分母に入る（G だけ）
  } else {
    if (!noScore) return { error: 'bad_score' };
    out.score = null;
  }
  if (st !== 'NOT_APPLICABLE') delete out.naReason;
  if (st !== 'UNASSIGNED') delete out.unassignedReason;
  if (st === 'NOT_APPLICABLE') {
    const rt = e.naReasonType;
    if (rt !== undefined && rt !== null && rt !== CS4_NA.ROLE && rt !== CS4_NA.COMPANY) return { error: 'bad_na_type' };
    if (sys !== 'G' && rt === CS4_NA.COMPANY) return { error: 'na_reason_type_g_only' };   // 答え 4 A：S・Prep は会社都合の今回非該当を使わない
    out.naReasonType = rt || (sys === 'G' ? null : CS4_NA.ROLE);
    if (out.naReasonType === CS4_NA.COMPANY) {
      if (e.periodOnly !== undefined && e.periodOnly !== null && typeof e.periodOnly !== 'boolean') return { error: 'bad_period' };
      out.periodOnly = e.periodOnly === true;
      for (const k of ['periodFrom', 'periodTo']) {
        const v = e[k];
        if (v === undefined || v === null || v === '') continue;
        if (typeof v !== 'string' || !CS4_DAY.test(v)) return { error: 'bad_period' };
        out[k] = v;
      }
    }
  }
  // 変えた理由は明細に残さない（記録 csq4_log にだけ。#214 のルーティン 7096582005 の P3-2：理由だけの未評価の明細を作らない）
  const reason = out.changeReason || '';
  delete out.changeReason;
  if (st === 'UNASSESSED') {
    const keep = ['evidence', 'feedbackComment'].filter(k => out[k]);
    if (!keep.length) return { entry: null, reason };
  }
  const errs = CSQ4.csq4CheckEntry(CSQ4_MASTER, sys, id, out);
  const hard = errs.find(x => CS4_HARD.includes(x));
  if (hard) return { error: hard };
  return { entry: out, reason };
}
const cs4Pick = (e, ks) => { const o = {}; if (!e) return o; for (const k of ks) if (e[k] !== undefined) o[k] = e[k]; return o; };
// 比べるための中身（null・未設定・periodOnly false は「無い」と同じ。未評価の項目と null は同じ）
const cs4Norm = o => { const r = {}; for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined && v !== '' && v !== false) r[k] = v; return r; };
const cs4CoreOf = e => canon(cs4Norm(e ? cs4Pick(e, CS4_CORE) : { status: 'UNASSESSED' }));
const cs4BodyOf = e => canon(cs4Norm(e ? cs4Pick(e, [...CS4_CORE, ...CS4_KEEP]) : { status: 'UNASSESSED' }));
export function cs4CleanFeedback(f) {
  if (!obj(f)) return null;
  const out = {};
  for (const k of Object.keys(f)) {
    if (!['good', 'improve', 'next'].includes(k)) return null;
    const t = cs4Txt(f[k], 2000);
    if (t === null) return null;
    if (t) out[k] = t;
  }
  return out;
}
function cs4Dec(v) {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v === 'number') v = Number.isFinite(v) && v >= 0 ? String(v) : 'x';
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return CS4_DEC.test(t) ? t : null;
}
export function cs4CleanPrep(p) {
  if (!obj(p)) return null;
  for (const k of Object.keys(p)) if (!['quality', 'measure', 'currentStep'].includes(k)) return null;
  const quality = {};
  if (p.quality !== undefined && p.quality !== null) {
    if (!obj(p.quality)) return null;
    for (const [k, v] of Object.entries(p.quality)) {
      if (!CS4_Q.includes(k) || !['clear', 'not_clear', 'unconfirmed'].includes(v)) return null;
      quality[k] = v;
    }
  }
  let measure = null;
  if (p.measure !== undefined && p.measure !== null) {
    const m = p.measure;
    if (!obj(m)) return null;
    for (const k of Object.keys(m)) if (!['trials', 'independentStd', 'allStd'].includes(k)) return null;
    const trials = m.trials === undefined || m.trials === null ? [] : m.trials;
    if (!Array.isArray(trials) || trials.length > 20) return null;
    const ts = [];
    for (const t of trials) {
      if (!obj(t)) return null;
      for (const k of Object.keys(t)) if (!['date', 'goodStd', 'actual'].includes(k)) return null;
      const date = t.date === undefined || t.date === null ? '' : t.date;
      if (typeof date !== 'string' || (date && !CS4_DAY.test(date))) return null;
      const goodStd = cs4Dec(t.goodStd), actual = cs4Dec(t.actual);
      if (goodStd === null || actual === null) return null;
      ts.push({ date, goodStd, actual });
    }
    const independentStd = cs4Dec(m.independentStd), allStd = cs4Dec(m.allStd);
    if (independentStd === null || allStd === null) return null;
    measure = { trials: ts, independentStd, allStd };
  }
  let currentStep = null;
  if (p.currentStep !== undefined && p.currentStep !== null && p.currentStep !== '') {
    if (!CS4_STEPS.includes(p.currentStep)) return null;
    currentStep = p.currentStep;
  }
  return { quality, measure, currentStep };
}
// 評価表の行（GM・CEO が決める）を確かめる。G は Grade ごとの型（マスターの配点の行がある型）だけ
export function cs4CleanAssign(x) {
  if (!obj(x) || !CS4_SYSTEMS.includes(x.system)) return null;
  const blank = v => v === undefined || v === null || v === '';
  if (x.system === 'PREP') return blank(x.grade) && blank(x.type) ? { system: 'PREP', grade: null, type: null } : null;
  if (x.system === 'G') {
    if (typeof x.grade !== 'string' || !/^G[1-6]$/.test(x.grade)) return null;
    const w = CSQ4.csq4System(CSQ4_MASTER, 'G').weights[x.grade] || {};
    if (typeof x.type !== 'string' || !Object.prototype.hasOwnProperty.call(w, x.type)) return null;
    return { system: 'G', grade: x.grade, type: x.type };
  }
  if (typeof x.grade !== 'string' || !/^S[1-6]$/.test(x.grade) || !blank(x.type)) return null;
  return { system: x.system, grade: x.grade, type: null };
}
// 計算し直す（端末の総合点は使わない）
export function cs4Compute(a, entries, prep) {
  if (a.system === 'PREP') {
    const p = prep || {};
    return CSQ4.csq4Prep(CSQ4_MASTER, { entries: entries || {}, quality: p.quality || {}, measure: p.measure || null, currentStep: p.currentStep || null });
  }
  const r = CSQ4.csq4Score(CSQ4_MASTER, { system: a.system, grade: a.grade, type: a.type, entries: entries || {} });
  if (!r.ok) throw err('db', 500);
  return r;
}
// 一覧に出す短いまとめ
export function cs4Brief(row) {
  const r = obj(row && row.result) || {};
  const base = { state: r.state || null, confirmable: r.confirmable === true, counts: obj(r.counts) || null };
  if (row && row.system === 'PREP') return { ...base, score: r.score ? r.score.display : null, pay: obj(r.pay) ? { state: r.pay.state, step: r.pay.step || null } : null };
  // exact＝総合点の分数（賞与の ① の段を丸めずに決めるため・段階 3-2）・base＝その評価表の基準点
  return { ...base, total: r.total ? r.total.display : null, exact: r.total ? r.total.exact : null, base: Number.isFinite(r.base) ? r.base : null,
    provisional: r.totalProvisional !== false, baseMet: r.baseMet === undefined ? null : r.baseMet };
}
// 本人に共有する内容（根拠・変えた理由・だれがいつ書いたかは入れない）
export function cs4Shared(row, entries, feedback, result) {
  const items = {};
  for (const [id, e] of Object.entries(entries || {})) if (e && e.status && e.status !== 'UNASSESSED') items[id] = cs4Pick(e, CS4_SHARE);
  const r = result || {};
  const res = row.system === 'PREP'
    ? { state: r.state, score: r.score || null, counts: r.counts, quality: r.quality, qualityState: r.qualityState, measure: r.measure,
        pay: obj(r.pay) ? { state: r.pay.state, step: r.pay.step || null, wageUsd: r.pay.wageUsd === undefined ? null : r.pay.wageUsd } : null }
    : { state: r.state, total: r.total || null, totalProvisional: r.totalProvisional !== false, base: r.base, baseMet: r.baseMet === undefined ? null : r.baseMet,
        counts: r.counts, categories: r.categories, minimum: r.minimum, unassignedList: r.unassignedList || [], roleNaList: r.roleNaList || [] };
  return { v: 1, rev: row.rev, system: row.system, grade: row.grade || null, type: row.type || null, version: row.version || CS4_VERSION,
    result: res, feedback: cs4Pick(feedback || {}, ['good', 'improve', 'next']), items };
}
// 評価表の初めの提案（答え 1 A・2 A：役職と肩書きから。GM・CEO が確かめて決める）。決められなければ型は null
export function cs4Suggest(p, track) {
  if (!p || p.out || p.role === 'ceo') return null;
  const title = String(p.title || '');
  if (CS4_PREP_TITLES.includes(title)) return { system: 'PREP', grade: null, type: null, from: 'title' };
  const g = Number(p.gS);
  if (!Number.isInteger(g) || g < 1 || g > 6) return null;
  if (p.dept === '調理') return { system: 'S_CHEF', grade: 'S' + g, type: null, from: 'dept' };
  if (p.dept === '経理' || OFFICE_ROLES.includes(p.role) || CS4_OFFICE_TITLES.includes(title)) return { system: 'S_OFFICE', grade: 'S' + g, type: null, from: 'dept' };
  if (g >= 4) return { system: 'G', grade: 'G' + g, type: CS4_TOP_TYPE[g], from: 'grade' };
  const t = track && CS4_TRACK[track] ? CS4_TRACK[track] : null;
  if (t) return { system: 'G', grade: 'G' + g, type: t, from: 'track' };
  if (CS4_TITLE_TYPE[title]) return { system: 'G', grade: 'G' + g, type: CS4_TITLE_TYPE[title], from: 'title' };
  return { system: 'G', grade: 'G' + g, type: null, from: 'none' };
}


// ---- v1246：2026 Q4 の正式フロー（本人評価 → 担当管理者 → GM か CEO の 1 人が承認）とキャリア設定（docs/CAREER_SETTINGS_Q4_V1246_JA.md）
// 本人評価が要るのは正式な Career Score（G2〜G6・S Chef S1〜S6・S Office S1〜S6）だけ。G1（育成）と Prep（専用評価）は今までどおり（SQL の csq4_self_need と同じ）
export function cs4SelfNeed(sys, grade) { return sys === 'S_CHEF' || sys === 'S_OFFICE' || (sys === 'G' && /^G[2-6]$/.test(String(grade || ''))); }
// 進み具合（3 つの画面で同じ言葉）：self（本人入力中）・returned_self（差し戻し＝本人）・manager（管理者評価待ち）・returned（差し戻し＝管理者）・
// approval（最終承認待ち）・published（確定）・none（まだ）。G1・Prep は本人の段が無い（manager から）
export function cs4Stage(r) {
  if (!r) return 'none';
  if (r.status === 'published') return 'published';
  if (!CS4_OPEN.includes(r.status)) return r.status;
  if (cs4SelfNeed(r.system, r.grade) && r.self_state !== 'submitted') return r.status === 'returned' && r.return_to === 'self' ? 'returned_self' : 'self';
  if (r.status === 'submitted') return 'approval';
  if (r.status === 'returned') return 'returned';
  return 'manager';
}
// 本人の 1 項目（点 0〜3 と根拠のコメント・担当していない理由）。管理者の欄（本人への説明・会社都合の今回非該当・期間）は書けない
const CS4_SELF_EDIT = ['status', 'score', 'naReason', 'unassignedReason', 'evidence'];
export function cs4CleanSelfEntry(sys, id, e) {
  if (e !== null && obj(e)) {
    for (const k of Object.keys(e)) if (!CS4_SELF_EDIT.includes(k)) return { error: 'bad_field' };
    if (e.status === CSQ4.STATUS.NOT_APPLICABLE) e = { ...e, naReasonType: CS4_NA.ROLE };
  }
  return cs4CleanEntry(sys, id, e);
}
// 本人評価で入っていない・直す所のある項目（マスターの順）
export function cs4SelfMissing(sys, entries) {
  const out = [];
  for (const id of (CS4_ITEMS[sys] || [])) {
    const e = entries && entries[id];
    if (!e || !e.status || e.status === CSQ4.STATUS.UNASSESSED || CSQ4.csq4CheckEntry(CSQ4_MASTER, sys, id, e).length) out.push(id);
  }
  return out;
}
// キャリア設定の 1 行（本部が送る形）を確かめる。G の担当軸は Grade ごとの型（マスター）。2026 Q4 より前で終わる期間は担当軸なしでよい（前の制度）
const CAREER_DAY = /^\d{4}-\d{2}-\d{2}$/;
function careerDay(v) {
  if (typeof v !== 'string' || !CAREER_DAY.test(v)) return null;
  const d = new Date(v + 'T00:00:00Z');
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : v;
}
export const CAREER_Q4_START = CSQ4_MASTER.period.start;
export function careerAxes(grade) { const w = CSQ4.csq4System(CSQ4_MASTER, 'G').weights[grade]; return w ? Object.keys(w) : []; }
export function careerCleanItem(x) {
  if (!obj(x) || !['add', 'edit', 'delete', 'check'].includes(x.op)) return null;
  if (x.op === 'delete' || x.op === 'check') {
    if (!Number.isSafeInteger(x.id) || x.id < 1 || !Number.isSafeInteger(x.expect) || x.expect < 1) return null;
    return { op: x.op, id: x.id, expect: x.expect };
  }
  if (x.op === 'edit' && (!Number.isSafeInteger(x.id) || x.id < 1 || !Number.isSafeInteger(x.expect) || x.expect < 1)) return null;
  const starts = careerDay(x.starts), ends = x.ends === undefined || x.ends === null || x.ends === '' ? null : careerDay(x.ends);
  if (!starts || (x.ends && !ends) || (ends && ends < starts)) return null;
  const sys = x.system;
  if (!['G', 'S_CHEF', 'S_OFFICE', 'PREP'].includes(sys)) return null;
  const re = sys === 'G' ? /^G[1-6]$/ : sys === 'PREP' ? /^P[1-6]$/ : /^S[1-6]$/;
  if (typeof x.grade !== 'string' || !re.test(x.grade)) return null;
  let axis = null;
  if (sys === 'G') {
    const old = ends && ends < CAREER_Q4_START;
    if (x.axis === undefined || x.axis === null || x.axis === '') { if (!old) return null; }
    else if (typeof x.axis !== 'string' || !careerAxes(x.grade).includes(x.axis)) return null;
    else axis = x.axis;
  } else if (x.axis !== undefined && x.axis !== null && x.axis !== '') return null;
  const note = x.note === undefined || x.note === null ? '' : (typeof x.note === 'string' && x.note.trim().length <= 500 ? x.note.trim() : null);
  if (note === null) return null;
  const o = { op: x.op, starts, ends, system: sys, grade: x.grade, axis, note };
  if (x.op === 'add') { if (typeof x.emp !== 'string' || x.emp.length < 1 || x.emp.length > 64) return null; o.emp = x.emp; }
  else { o.id = x.id; o.expect = x.expect; }
  return o;
}
function careerAddDay(d, n) { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
function careerGNum(g) { const m = /^G?([1-6])$/.exec(String(g == null ? '' : g).toUpperCase().replace(/[\s　]/g, '').replace(/^G1-?P$/, 'G1')); return m ? Number(m[1]) : 0; }
function careerDate(v) {
  if (v == null) return null;
  const t = String(v).replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/[／．]/g, '/').replace(/[－−]/g, '-').replace(/年|月/g, '/').replace(/日/g, '').trim();
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(t);
  if (m) return careerDay(m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0'));
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
  return m ? careerDay(m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')) : null;
}
// グレード履歴の区間（アプリの ghTimeline と同じ：start の記録はその日から・ほかは確定日の翌日から。最初の記録の from は「前から」）
export function careerGhTimeline(recs) {
  const rs = (Array.isArray(recs) ? recs : []).filter(r => obj(r) && careerDate(r.d) && careerGNum(r.g))
    .map(r => ({ ...r, d: careerDate(r.d), n: careerGNum(r.g), fn: careerGNum(r.from), start: !!r.start }))
    .sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : ((b.start ? 1 : 0) - (a.start ? 1 : 0)) || String(a.at || '').localeCompare(String(b.at || '')));
  const out = [];
  for (const r of rs) {
    const from = r.start ? r.d : careerAddDay(r.d, 1);
    if (!out.length && !r.start && r.fn) out.push({ n: r.fn, from: null, to: null });
    if (out.length) out[out.length - 1].to = careerAddDay(from, -1);
    out.push({ n: r.n, from, to: null });
  }
  return out.filter(t => !(t.from && t.to && t.from > t.to));
}
// 今の記録からキャリア設定の行を作る（人ごと）。p：{ id, name, out, gS, hire, resign }・recs：grade_hist の記録・asg：2026 Q4 の評価表（無ければ null）。
// ・グレード履歴の区間を G の期間に。2026-10-01 からは Q4 の評価表の系統（S Chef・S Office は同じ数字の S の等級・Prep は等級を本部が確認）と担当軸。
// ・開始日が履歴から決まらない（最初の区間が「前から」で入社日も無い・履歴も入社日も無い）人だけ、確認の印（needs_check）。
export function careerMigrateRows(p, recs, asg, today) {
  const Q0 = CAREER_Q4_START, rows = [];
  const hire = careerDate(p.hire), resign = careerDate(p.resign);
  let tl = careerGhTimeline(recs);
  const noHist = !tl.length;
  if (noHist) { const n = careerGNum(p.gS); if (n) tl = [{ n, from: null, to: null }]; }
  if (!tl.length && !asg) return [];
  if (!tl.length) tl = [{ n: 0, from: null, to: null }];
  const lastTo = resign || null;
  const seg = [];
  for (const t of tl) {
    let from = t.from, check = '';
    if (!from) { if (hire) from = hire; else { from = Q0; check = noHist ? '履歴がありません（開始日を確かめる）' : '最初のグレードの開始日が履歴にありません（開始日を確かめる）'; } }
    if (hire && from < hire && t.from === null) from = hire;
    let to = t.to;
    if (lastTo && (!to || to > lastTo)) to = lastTo;
    if (to && to < from) continue;
    // 2026 Q4 をまたぐ区間は 9/30 までと 10/01 からに分ける（Q4 からは新しい評価表）
    if (from < Q0 && (!to || to >= Q0)) { seg.push({ n: t.n, from, to: careerAddDay(Q0, -1), check }); seg.push({ n: t.n, from: Q0, to, check: '' }); }
    else seg.push({ n: t.n, from, to, check });
  }
  for (const s of seg) {
    const q4 = s.from >= Q0;
    let system = 'G', grade = s.n ? 'G' + s.n : null, axis = null, check = s.check;
    if (q4 && asg) {
      system = asg.system;
      if (system === 'G') { grade = s.n ? 'G' + s.n : asg.grade; axis = grade === asg.grade ? asg.type : (careerAxes(grade).length === 1 ? careerAxes(grade)[0] : null); }
      else if (system === 'PREP') { grade = null; check = (check ? check + ' ' : '') + 'Prep の段（P1〜P6）を確かめる'; }
      else grade = s.n ? 'S' + s.n : asg.grade;
    } else if (q4 && system === 'G' && grade) {
      axis = careerAxes(grade).length === 1 ? careerAxes(grade)[0] : null;
    }
    if (!grade && system !== 'PREP') check = (check ? check + ' ' : '') + '等級を確かめる';
    if (q4 && system === 'G' && grade && !axis) check = (check ? check + ' ' : '') + '担当軸を確かめる';
    rows.push({ emp: p.id, name: String(p.name || '').slice(0, 120), starts: s.from, ends: s.to || null, system, grade, axis, needs_check: !!check, check_note: check.slice(0, 500) });
  }
  return rows;
}
// v1247（PR #250 のルーティンの P2-1）：本人の下書きの点は本人だけ。csq4_self_save は記録（csq4_log）に項目ごとの点（detail.items）を書くので、
// 評価する人に返す記録からは中身を外し、改訂の番号と変えた項目の数だけにする（提出のあとの本人の回答は self_entries で見える＝今のまま）。
export function cs4LogOut(l) {
  if (!l || typeof l !== 'object' || l.action !== 'self_save') return l;
  const d = obj(l.detail) || {}, it = obj(d.items);
  return { ...l, detail: { rev: Number.isSafeInteger(d.rev) ? d.rev : null, n: it ? Object.keys(it).length : 0 } };
}
// キャリア設定からグレード履歴（grade_hist）の 1 人分を作り直す。2026 Q4 より前に効く記録は当時のまま（Q3 以前の賞与・区間を変えない）。
// 2026-10-01 から効く記録は、キャリア設定の等級の数字が変わるところ（S・G とも数字）。同じ日・同じ等級の今の記録はそのまま使う（ほかの欄を残す）。
// v1247（PR #250 のルーティンの P2-2・Moto さん 12/1「A」）：入社の記録（start）は開始日が同じなら残す。キャリア設定から作れずに外れる Q4 の記録
//（前のグレードの期間の評価 prevEval・特例の理由つきなど）は黙って消さず、その人の replaced（置き換えた記録・区間と賞与には使わない）に残す。
// キャリア設定から作った記録（src 'career'）は設定の変更の記録から作り直せるので残さない。
const CAREER_REPLACED_MAX = 100;
export function careerGhPlan(cur, settings, by, atIso) {
  const Q0 = CAREER_Q4_START;
  const recs0 = cur && Array.isArray(cur.recs) ? cur.recs : [];
  const effFrom = r => { const d = careerDate(r && r.d); return d ? (r.start ? d : careerAddDay(d, 1)) : null; };
  const legacy = recs0.filter(r => { const f = effFrom(r); return f && f < Q0; });
  const later = recs0.filter(r => { const f = effFrom(r); return f && f >= Q0; });
  const tl = careerGhTimeline(legacy);
  let prev = tl.length ? tl[tl.length - 1].n : 0;
  const ss = (settings || []).filter(x => x && x.grade && /^[GS][1-6]$/.test(x.grade) && x.starts >= Q0).sort((a, b) => a.starts < b.starts ? -1 : a.starts > b.starts ? 1 : 0);
  const derived = [], made = [], used = new Set();
  for (const x of ss) {
    const n = Number(x.grade.slice(1));
    if (n === prev) continue;
    const d = careerAddDay(x.starts, -1), g = 'G' + n;
    const keep = later.find(r => !used.has(r) && careerGNum(r.g) === n && (r.start ? careerDate(r.d) === x.starts : careerDate(r.d) === d));
    if (keep) { used.add(keep); derived.push(keep); }
    else { const m = { id: 'cs' + x.id, d, g, from: prev ? 'G' + prev : '', start: false, src: 'career', by: by || '', at: atIso, note: 'キャリア設定' }; derived.push(m); made.push(m); }
    prev = n;
  }
  const gone = later.filter(r => !used.has(r) && r.src !== 'career');
  return { recs: [...legacy, ...derived], gone, made };
}
export function careerGhEntry(cur, settings, name, by, atIso) {
  const P = careerGhPlan(cur, settings, by, atIso);
  const out = { ...(obj(cur) || {}), recs: P.recs, name: (cur && cur.name) || name || '' };
  if (P.gone.length) {
    const old = cur && Array.isArray(cur.replaced) ? cur.replaced.filter(obj) : [];
    const ids = new Set(old.map(r => r.id).filter(Boolean));
    const add = P.gone.filter(r => !(r.id && ids.has(r.id))).map(r => ({ ...r, replacedAt: atIso || null, replacedBy: by || '' }));
    out.replaced = [...old, ...add].slice(-CAREER_REPLACED_MAX);
  }
  return out;
}
// 保存の前の確かめ（cs_set_preview）：今のキャリア設定に、これから保存する変更（追加・直す・消す）を当てたときの期間
export function careerApplyItems(rows, items) {
  let out = (rows || []).map(r => ({ ...r }));
  items.forEach((v, i) => {
    if (v.op === 'add') out.push({ id: 'new' + (i + 1), emp_id: v.emp, starts: v.starts, ends: v.ends || null, system: v.system, grade: v.grade });
    else if (v.op === 'edit') out = out.map(r => String(r.id) === String(v.id) ? { ...r, starts: v.starts, ends: v.ends || null, system: v.system, grade: v.grade } : r);
    else if (v.op === 'delete') out = out.filter(r => String(r.id) !== String(v.id));
  });
  return out;
}
const careerRecOut = r => ({ id: r.id || null, d: careerDate(r.d), g: r.g || '', from: r.from || '', start: !!r.start, src: r.src || '', mode: r.mode === 'special' ? 'special' : '',
  reason: typeof r.reason === 'string' ? r.reason.slice(0, 300) : '', note: typeof r.note === 'string' ? r.note.slice(0, 300) : '', by: typeof r.by === 'string' ? r.by.slice(0, 120) : '',
  prevEval: !!(r.prevEval && typeof r.prevEval === 'object') });

export function createHandler(deps) {
  const env = deps.env;
  const fetch = deps.fetch || globalThis.fetch.bind(globalThis);
  const now = deps.now || (() => Date.now());
  const url = env('SUPABASE_URL'), service = env('SUPABASE_SERVICE_ROLE_KEY'), anon = env('SUPABASE_ANON_KEY');
  const wrUrl = env('SS_WR_URL') || (url + '/functions/v1/work-requests');
  const origins = [...new Set(['https://funergy-plus.com', 'capacitor://localhost', ...String(env('SS_ALLOWED_ORIGINS') || '').split(',').map(s => s.trim()).filter(Boolean)])];
  const sv = { apikey: service, authorization: 'Bearer ' + service };
  const timeout = (ms = 8000) => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined);
  const cache = new Map();     // sha256(印) → { a, exp }（60 秒。同じ印で何度も work-requests を呼ばない）
  const fails = new Map();     // 成長カルテの PIN の間違い：社員 ID → [時刻…]

  async function rest(path, opt = {}) {
    const r = await fetch(url + '/rest/v1/' + path, { ...opt, headers: { ...sv, 'content-type': 'application/json', ...(opt.headers || {}) }, signal: timeout(opt.ms || 20000) });
    const t = await r.text();
    if (!r.ok) { const e = err(r.status === 409 ? 'conflict' : 'db', r.status); e.detail = t.slice(0, 200); throw e; }
    return t ? JSON.parse(t) : null;
  }

  // ---- v1151：だれが書いたか（変更の記録）。この関数が PIN・メールで確かめた人を、サーバーの鍵の書き込みに付ける（x-fp-actor・f:'1'）。
  //   見張り（SQL 20261118090000）は、サーバーの鍵で f:'1' の付いた書き込みを via='fn'（関数が確かめた人）として残す。
  //   端末の印（d）・種類（k）は、アプリが送った x-fp-actor から形を確かめて写すだけ（人は関数が決める）
  function fpHdr(a) {
    if (!a || typeof a !== 'object') return {};
    const o = { e: typeof a.emp === 'string' ? a.emp.slice(0, 64) : '', n: typeof a.name === 'string' ? a.name.slice(0, 120) : '', r: typeof a.role === 'string' ? a.role.slice(0, 40) : '', f: '1' };
    if (typeof a.dev === 'string' && a.dev) o.d = a.dev;
    if (typeof a.kind === 'string' && a.kind) o.k = a.kind;
    const u = te.encode(JSON.stringify(o));
    let t = ''; for (let i = 0; i < u.length; i++) t += String.fromCharCode(u[i]);
    return { 'x-fp-actor': btoa(t) };
  }
  function fpDevice(req) {
    const h = req.headers.get('x-fp-actor');
    if (typeof h !== 'string' || !h || h.length > 3000) return {};
    try {
      const bin = atob(h), u = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      const j = JSON.parse(new TextDecoder().decode(u));
      if (!obj(j)) return {};
      return { dev: typeof j.d === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(j.d) ? j.d : '', kind: FP_KINDS.includes(j.k) ? j.k : '' };
    } catch { return {}; }
  }

  // ---- v1151：変更の記録を読む（Moto さん 11/12：見られるのは CEO・GM・経理・事務Crew・残すのは 1 年）。中身（値）は記録に無い
  async function clGet(a, b) {
    if (!CL_ROLES.includes(a.role)) throw err('forbidden', 403);
    const day = 86400000, t1 = now();
    const pt = v => (v === undefined || v === null || v === '') ? null : (typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v)) ? Date.parse(v) : NaN);
    const fromIn = pt(b.from), toIn = pt(b.to);
    if (Number.isNaN(fromIn) || Number.isNaN(toIn)) throw bad();
    const to = toIn == null ? t1 : Math.min(toIn, t1 + day);
    const from = Math.max(fromIn == null ? to - 7 * day : fromIn, t1 - 366 * day);
    if (from > to) throw bad();
    const lim = Number.isInteger(b.limit) ? Math.min(Math.max(b.limit, 1), 200) : 100;
    let q = 'change_log?select=id,at,last_at,src,key,cat,by_emp,by_name,by_role,by_dev,by_kind,via,parts,more,n&order=id.desc&limit=' + lim
      + '&last_at=gte.' + encodeURIComponent(new Date(from).toISOString()) + '&at=lte.' + encodeURIComponent(new Date(to).toISOString());
    if (b.before !== undefined && b.before !== null) { if (!Number.isSafeInteger(b.before) || b.before < 1) throw bad(); q += '&id=lt.' + b.before; }
    if (b.emp !== undefined && b.emp !== null && b.emp !== '') { if (typeof b.emp !== 'string' || b.emp.length > 64) throw bad(); q += '&by_emp=eq.' + encodeURIComponent(b.emp); }
    if (b.src !== undefined && b.src !== null && b.src !== '') { if (!CL_SRC.includes(b.src)) throw bad(); q += '&src=eq.' + b.src; }
    if (b.via !== undefined && b.via !== null && b.via !== '') { if (!CL_VIA.includes(b.via)) throw bad(); q += '&via=eq.' + b.via; }
    if (b.q !== undefined && b.q !== null && b.q !== '') { if (typeof b.q !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(b.q)) throw bad(); q += '&key=ilike.*' + b.q + '*'; }
    const rows = await rest(q);
    const list = Array.isArray(rows) ? rows : [];
    return { rows: list, more: list.length === lim, from: new Date(from).toISOString(), to: new Date(to).toISOString() };
  }

  // ---- だれか
  async function pinActor(tok) {
    if (typeof tok !== 'string' || !tok || tok.length > 4000) return { deny: 'pin_shape' };
    const h = await sha256(tok);
    const c = cache.get(h);
    if (c && c.exp > now()) return c.a;
    let r;
    try {
      r = await fetch(wrUrl, { method: 'POST', headers: { apikey: anon, authorization: 'Bearer ' + anon, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'whoami', pin_session: tok }), signal: timeout() });
    } catch { return { err: 'auth_unavailable' }; }
    if (r.status === 401 || r.status === 403) {
      try { await r.text(); } catch { /* */ }
      const d = { deny: 'pin' };
      cache.set(h, { a: d, exp: now() + 30000 });   // 断られた印も 30 秒覚える（同じ印で何度も work-requests を呼ばない）
      return d;
    }
    if (!r.ok) { try { await r.text(); } catch { /* */ } return { err: 'auth_unavailable' }; }   // work-requests が無い（404）・PIN を確かめられない（503）など
    let j = null; try { j = await r.json(); } catch { return { err: 'auth_unavailable' }; }
    const me = obj(j && j.me);
    if (!me || typeof me.emp !== 'string' || !me.emp || me.emp.length > 64) return { deny: 'pin' };
    const a = { via: 'pin', emp: me.emp, role: typeof me.role === 'string' ? me.role : '', grade: Number.isInteger(me.grade) ? me.grade : 0,
      stores: arr(me.stores), am: arr(me.am_stores), name: typeof me.name === 'string' && me.name.length <= 120 ? me.name : '',
      confirmed: me.confirmed === true,   // v1142：GM・CEO が確かめた写しがあるか（G4・店長の範囲に要る）。v1140：名前（GM・CEO が確かめた写しか、PIN の印の名前）
      live: j.live === true ? true : (j.live === false ? false : null) };   // v1146：ワークセンターを使い始めたか（G4・Head Chef が Tip Rate を決めるか）
    if (cache.size > 500) { for (const [k, v] of cache) if (!(v.exp > now())) cache.delete(k); if (cache.size > 500) cache.clear(); }
    cache.set(h, { a, exp: now() + 60000 });
    return a;
  }
  async function emailActor(auth) {
    let r;
    try { r = await fetch(url + '/auth/v1/user', { headers: { apikey: anon, authorization: auth }, signal: timeout() }); } catch { return { err: 'auth_unavailable' }; }
    if (!r.ok) { try { await r.text(); } catch { /* */ } return (r.status >= 500 || r.status === 429) ? { err: 'auth_unavailable' } : { deny: 'email' }; }
    let u = null; try { u = await r.json(); } catch { return { deny: 'email' }; }
    const uid = u && typeof u.id === 'string' && /^[0-9a-f-]{36}$/i.test(u.id) ? u.id : null;
    if (!uid) return { deny: 'email' };
    const rows = await rest('manager_auth?user_id=eq.' + encodeURIComponent(uid) + '&select=role,emp_id');
    const m = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    if (!m || !MGR_ROLES.includes(m.role)) return { deny: 'email_role' };
    const emp = m.emp_id == null || m.emp_id === '' ? null : String(m.emp_id);
    let name = '';
    if (emp) {
      const es = await rest('employees?id=eq.' + encodeURIComponent(emp) + '&select=status,data,name');
      const e0 = Array.isArray(es) ? es[0] : null, d = e0 && obj(e0.data) ? e0.data : {};
      // work-requests の wr_emp_out と同じ：表の status・data の status が退職、または OS を止めた人
      if (e0 && (String(e0.status || '') === '退職' || String(d.status || '') === '退職' || String(d.osDisabled) === 'true')) return { deny: 'email_out' };
      if (e0 && typeof e0.name === 'string' && e0.name.length <= 120) name = e0.name;   // v1140：メールのログインの人の名前は社員の表（経理・事務Crew・GM・CEO）
    }
    return { via: 'email', emp, role: m.role, grade: 0, stores: [], am: [], name };
  }
  async function actorOf(req, body) {
    const tok = body.pin_session;
    const auth = req.headers.get('authorization') || '';
    const email = auth.startsWith('Bearer ') && auth.length <= 4000 && jwtRole(auth.slice(7)) === 'authenticated';
    // PIN の印がある要求は、その印だけで決める。確かめられない（work-requests の 404・503・通信の失敗・読めない答え）ときも
    // メールのログインへ切り替えない（Codex の P1：共有の端末に GM のメールのログインが残っていると、Crew の PIN の要求が GM の権限になっていた）
    if (tok !== undefined && tok !== null && tok !== '') return await pinActor(tok);
    if (email) return await emailActor(auth);
    return { deny: 'none' };
  }
  const levelOf = a => (SS_FULL_ROLES.includes(a.role) ? 'full' : (a.emp ? 'proj' : 'none'));
  // v1144（Codex #138 P1-1）：Head Chef として広い範囲（全員の個人の欄・全店の Career Score）を見るのは、GM・CEO が確かめた写し
  // （wr_people.chef・SQL 20261113080000）でも Head Chef のときだけ。社員の表の肩書き・役割は公開の鍵で書けるので、それだけでは広げない。
  // 列が無い（SQL の前）・読めない・写しが無いときは Head Chef としない（狭いほう）。今の社員の表でも Head Chef か（liveChef）は呼ぶ側が見る
  async function confChef(a) {
    if (!a || a.role !== 'staff' || !(a.grade >= 4) || typeof a.emp !== 'string' || !a.emp) return false;
    try {
      const r = await rest('wr_people?emp_id=eq.' + encodeURIComponent(a.emp) + '&select=chef');
      return Array.isArray(r) && r.length === 1 && !!r[0] && r[0].chef === true;
    } catch { return false; }
  }
  // v1147（Codex #141 6781928056 の P2-1）：店のある範囲（Tip の確定・注意ログ・応募者・Career Score の店の人）を決める店。
  //   社員の表の役割・肩書き・店・応援は公開の鍵で書けるので、それだけでは範囲に入れない。GM・CEO が確かめた写し（wr_people）があり、
  //   その写しのグレードが 2 以上の人だけ、写しの店と whoami の店（今の社員の表）の重なりを返す（増える変更は確かめるまで効かない・減るのはすぐ）。
  //   G2（リーダー）も写しに入れるのは SQL 20261116080000（wr_elevated を G2 以上に）。写しが無い・G2 未満・読めない・列が無いときは []（狭いほう）。
  //   whoami の AM（確かめた写しの AM）は a.am・a.stores がもう写しとの重なりなので、呼ぶ側がそのまま使う
  async function protStores(a) {
    if (!a || a.role !== 'staff' || a.confirmed !== true || !(Number(a.grade) >= 2) || typeof a.emp !== 'string' || !a.emp) return [];
    let c = null;
    try {
      const r = await rest('wr_people?emp_id=eq.' + encodeURIComponent(a.emp) + '&select=grade,stores');
      c = Array.isArray(r) && r.length === 1 && obj(r[0]) ? r[0] : null;
    } catch { return []; }
    if (!c || !Number.isInteger(c.grade) || c.grade < 2) return [];
    const cs = arr(c.stores);
    return [...new Set(arr(a.stores).filter(s => cs.includes(s)))];
  }

  // v1146：Tip Rate を決められる人か（今の画面と同じ。画面の Tip Rate の画面の承認・引き上げ＝ROLE_CONFIG の canApprove と v1135 の止め）。
  //   CEO・GM・確かめた AM：いつも。役割 g4（画面では AM と同じ扱い）：ワークセンターを使い始めるまで。
  //   役割 chef：GM・CEO が確かめた Head Chef の印があるとき。Head Chef（G4）は使い始めるまで、Corporate Chef（G5）はいつも。
  //   役割は今の社員の表（画面が使う役割と同じ。公開の鍵で書ける＝今の画面と同じ確かさ）、グレードは GM・CEO が確かめた写しとの狭いほう（whoami）。
  //   使い始めたか（live）は work-requests の whoami の答え（wr_settings・サーバーの鍵だけ）。分からないときは使い始めたとみなす（狭いほう）
  async function tipDecider(a) {
    if (!a) return false;
    if (TIP_DECIDE.includes(a.role)) return true;
    if (a.role !== 'staff' || !(a.grade >= 4) || a.confirmed !== true || typeof a.emp !== 'string' || !a.emp) return false;
    let e = null;
    try { const r = await rest('employees?id=eq.' + encodeURIComponent(a.emp) + '&select=role,data'); e = Array.isArray(r) && r.length === 1 ? r[0] : null; } catch { return false; }
    if (!e) return false;
    const d = obj(e.data) || {}, role = String(e.role || d.role || '');
    const notLive = a.live === false;
    if (role === 'g4') return notLive;
    if (role === 'chef') return (a.grade >= 5 || notLive) && await confChef(a);
    return false;
  }

  // v1146（Codex #140 6766283780 の P3）：本人かを見るための、この人の名前。PIN の印・確かめた写しの名前（a.name）と、社員の表の自分の行の名前（列と data）。
  //   社員と結ばれていない人（社員 ID の無いメールのログイン）は a.name だけ（空なら本人かを決められない＝決めない・申請しない）。読めなければ失敗（500。端末は送り直す）
  // v1147（Codex #141 6781928056 の P2-2）：この人の前の名前（社員の変更記録の name・col:name の前と後と、そのときの名前）。
  //   社員の表の名前は公開の鍵で書けるので、メールのログイン（社員の表の名前しか分からない）の GM・CEO が自分の行の名前を変えると、
  //   前の名前の自分の Tip Rate の申請を承認できた。決める人だけが呼ぶ。読めない（表が無い＝SQL 20261029090000 の前を含む）ときは失敗
  //  （500。決めない：本人かを確かめられないので。端末は送り直す・断った印は付けない）
  // Codex #141 6784041763 の P2：前は新しい順に 2000 件までしか読まず、残りを「前の名前ではない」としていた
  // （名前を何度も変える・サーバーの 1 回の上限が小さいと、古い名前の自分の申請を決められた）。
  // いまは id の古い順に、続きの id（id=gt.）で空のページが来るまで読む（1 回の上限・max-rows に左右されない）。
  // 読み切れない（ページが多すぎる・途中で読めない・id が進まない）ときは決めない（500）
  async function tipPastNames(a) {
    if (!a || typeof a.emp !== 'string' || !a.emp) return [];
    const out = [];
    let last = null;
    for (let page = 0; ; page++) {
      if (page >= TIP_PAST_PAGES) throw err('db', 500);
      let r;
      try {
        r = await rest('employee_field_log?emp_id=eq.' + encodeURIComponent(a.emp) + '&field=in.(name,' + encodeURIComponent('"col:name"') + ')'
          + (last === null ? '' : '&id=gt.' + last) + '&select=id,old_value,new_value,emp_name&order=id.asc&limit=' + TIP_PAST_PAGE);
      } catch { throw err('db', 500); }   // 表が無い（404）も 500 にする（404 は「関数が無い」と読まれるので）
      if (!Array.isArray(r)) throw err('db', 500);
      if (!r.length) return out;
      for (const x of r) for (const v of [x && x.old_value, x && x.new_value, x && x.emp_name]) if (typeof v === 'string' && v.length <= 200) out.push(v);
      const id = String(r[r.length - 1] && r[r.length - 1].id);
      if (!/^[0-9]{1,18}$/.test(id) || (last !== null && BigInt(id) <= BigInt(last))) throw err('db', 500);   // id が読めない・進まない
      last = id;
    }
  }
  async function tipActorNames(a) {
    const out = [a && a.name];
    if (a && typeof a.emp === 'string' && a.emp) {
      const r = await rest('employees?id=eq.' + encodeURIComponent(a.emp) + '&select=name,data');
      for (const e of (Array.isArray(r) ? r : [])) { const d = obj(e && e.data) || {}; out.push(e && e.name, d.name); }
    }
    return out.filter(x => typeof x === 'string' && x.length <= 200);
  }

  // 目標を見せてよい人：本人。AM は担当の店（と自分の店）、G4 以上は自分の店の人（Career Score の一覧で見られる人）
  async function goalsGate(a) {
    const self = id => id === a.emp;
    self.sig = 's';
    let stores = [];
    if (a.role === 'am') stores = [...new Set([...a.am, ...a.stores])];
    else if (a.role === 'staff' && a.grade >= 4) stores = a.stores;
    if (!stores.length) return self;
    let emps = [], mgr = [], ams = [];
    try { [emps, mgr, ams] = await Promise.all([rest('employees?select=id,store&limit=5000'), rest('manager_auth?select=emp_id&limit=1000'), rest('wr_people?select=emp_id&role=eq.am&limit=1000')]); }
    catch { return self; }
    // 社員の表の店は公開の鍵で書けるので、CEO・GM・経理・事務Crew（manager_auth）と AM（GM・CEO が確かめた写し）の目標は、店を書き換えても見せない
    const top = new Set([...(Array.isArray(mgr) ? mgr : []), ...(Array.isArray(ams) ? ams : [])].map(x => String((x && x.emp_id) || '')).filter(Boolean));
    const ok = new Set((Array.isArray(emps) ? emps : []).filter(e => e && stores.includes(String(e.store || '')) && !top.has(String(e.id))).map(e => String(e.id)));
    const fn = id => self(id) || ok.has(id);
    fn.sig = 'g:' + [...ok].sort().join(',');
    return fn;
  }

  // ---- 行
  const IN = keys => 'in.(' + keys.map(k => '"' + String(k).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"').join(',') + ')';
  const SEL_ALL = 'or=' + encodeURIComponent('(key.' + IN(SS_KEYS) + ',' + SS_PREFIX.map(p => 'key.like.' + p + '*').join(',') + ')');
  async function readRows(keys) {
    const q = keys ? 'key=' + encodeURIComponent(IN(keys)) : SEL_ALL;
    const rows = await rest('app_state?select=key,value,updated_at&' + q + '&limit=1000');
    return (Array.isArray(rows) ? rows : []).filter(r => r && ssIsKey(r.key) && r.key !== 'karte_pin');
  }
  // 行の一覧と印（md5）：app_state_index（v1098）があればそれ（サーバーの鍵で呼ぶ）。無ければ null
  // 独立レビュー P2-2：PostgREST は 1 回に返す行に上限（既定 1000）があるので、空のページが来るまで読む
  async function index() {
    try {
      const out = [];
      for (let off = 0, page = 0; page < 100; page++) {
        const rows = await rest('rpc/app_state_index?order=key.asc&limit=1000&offset=' + off, { method: 'POST', body: JSON.stringify({ p_skip_prefix: ['invoice_purchase_', 'lunch_photo_', 'spl_lss_history_'] }) });
        if (!Array.isArray(rows)) return null;
        if (!rows.length) break;
        off += rows.length;
        // v1140：Career Score のキーも（履歴は開いたときだけ取るので一覧に入れない）
        // v1147：Tip の期間の確定・注意ログも（店ごとの行）。v1148：グレード履歴・賞与の個人設定・G3 の職種も
        for (const r of rows) if (r && (ssIsKey(r.key) || (csIsKey(r.key) && csParse(r.key).kind !== 'hist') || scIsKey(r.key) || gbIsKey(r.key)) && r.key !== 'karte_pin' && /^[0-9a-f]{32}$/.test(String(r.h || ''))) out.push({ key: r.key, v: 'h:' + r.h });
        if (page === 99) return null;   // 読み切れない：中身から作る
      }
      return out;
    } catch { return null; }
  }


  // ================================================================ v1140：Career Score
  // 行を読む（キーが多いときは URL が長くなりすぎないよう分ける）
  async function readKeysAny(keys, pred = csIsKey) {   // v1147：pred（どの種類のキーか。初めは Career Score）
    const out = [];
    let batch = [], len = 0;
    const flush = async () => {
      if (!batch.length) return;
      const rows = await rest('app_state?select=key,value,updated_at&key=' + encodeURIComponent(IN(batch)) + '&limit=1000');
      if (Array.isArray(rows)) out.push(...rows);
      batch = []; len = 0;
    };
    for (const k of keys) {
      const el = encodeURIComponent(k).length + 8;
      if (len + el > 6000 && batch.length) await flush();
      batch.push(k); len += el;
    }
    await flush();
    return out.filter(r => r && pred(r.key));
  }
  // Career Score の行を全部（履歴は hist のときだけ）。1000 行ずつ、空のページが来るまで（独立レビュー P3：上限の行数が 1000 より小さいサーバーでも切れない）。
  // 読み切れない（50 ページ）ときは失敗にする（途中までの一覧で、端末の写しを消さない）
  async function readCsAll(hist) {
    const q = hist ? 'key=like.spl_lss_history_*'
      : 'or=' + encodeURIComponent('(key.' + IN(CS_LEGACY) + ',key.like.lss_emp_*,key.like.spl_lss_requests_*)');
    const out = [];
    for (let off = 0, page = 0; ; page++) {
      if (page >= 50) throw err('db', 500);
      const rows = await rest('app_state?select=key,value,updated_at&' + q + '&order=key.asc&limit=1000&offset=' + off);
      if (!Array.isArray(rows) || !rows.length) break;
      out.push(...rows); off += rows.length;
    }
    return out.filter(r => r && csIsKey(r.key) && (hist ? csParse(r.key).kind === 'hist' : csParse(r.key).kind !== 'hist'));
  }
  // 人の表（社員の表・manager_auth・GM・CEO が確かめた写し・Score管理の権限）。社員の表の店・肩書き・役割・名前は公開の鍵で書けるので、
  // CEO・GM・経理・事務Crew（manager_auth）と AM（確かめた写し）の人は、店で決まる範囲には入れない（v1139 の目標と同じ）。
  // 退職の人も返す（同じ名前の人を見分けるため。範囲には入れない）。確かめた写しの名前が社員の表の名前と違えば、その名前も持つ（confName）
  async function csPeople() {
    const [emps, mgr, wrp, cfgRows] = await Promise.all([
      rest('employees?select=id,name,store,support,role,title,status,data&limit=5000'),
      rest('manager_auth?select=emp_id,role&limit=1000'),
      rest('wr_people?select=emp_id,name,role,grade&limit=2000'),
      rest('app_state?select=value&key=eq.career_cfg'),
    ]);
    const mrole = new Map(), conf = new Map();
    for (const m of (Array.isArray(mgr) ? mgr : [])) if (m && m.emp_id != null && MGR_ROLES.includes(m.role)) mrole.set(String(m.emp_id), m.role);
    for (const c of (Array.isArray(wrp) ? wrp : [])) if (c && c.emp_id != null) conf.set(String(c.emp_id), { role: c.role, grade: Number.isInteger(c.grade) ? c.grade : 0, name: typeof c.name === 'string' ? c.name : '' });
    const cfg = obj(Array.isArray(cfgRows) && cfgRows[0] ? cfgRows[0].value : null) || {};
    const list = [], ids = new Set();
    for (const e of (Array.isArray(emps) ? emps : [])) {
      if (!e || e.id == null || typeof e.name !== 'string' || !e.name) continue;
      const d = obj(e.data) || {}, id = String(e.id), c = conf.get(id) || null, mr = mrole.get(id) || '';
      const role = String(e.role || d.role || ''), title = String(e.title || d.title || '');
      const support = Array.isArray(e.support) ? e.support : (Array.isArray(d.support) ? d.support : []);
      const out = String(e.status || '') === '退職' || String(d.status || '') === '退職' || String(d.osDisabled) === 'true';
      const gL = wrGrade(title, role), gS = Math.max(gL, c ? c.grade : 0);
      const dept = (typeof d.career === 'string' && d.career) || TITLE_DEPT[title] || '';
      const ag = appGrade(title, role);
      const cfgView = [], cfgEdit = [], cfgApprove = [];
      if (SPEC_DEPTS.includes(dept) && ag) {
        const x = obj(cfg[dept + '|' + (ag === 'G1-P' ? 'G1' : ag)]);
        const pick = f => (x && !x._deleted && Array.isArray(x[f])) ? x[f].filter(r => typeof r === 'string') : [];
        cfgEdit.push(...pick('csEdit')); cfgApprove.push(...pick('csApprove'));
        cfgView.push(...pick('csView'), ...cfgEdit, ...cfgApprove);   // 付ける・承認する役は見られる（アプリの cgCsGranted と同じ）
      }
      ids.add(id);
      // known：グレードが分かる（肩書きか役割が決まりにある・GM・CEO が確かめた写しにグレードがある）。どちらも空の人は wrGrade が 1 とみなすが「分からない」
      list.push({ id, name: e.name, confName: c && c.name && c.name !== e.name ? c.name : '', store: String(e.store || d.store || ''), support: support.filter(x => typeof x === 'string'), role, title, out, gS, known: !!ag || !!(c && c.grade > 0), dept,
        top: !!mr || !!(c && c.role === 'am'), boss: mr === 'ceo' || mr === 'gm', confAm: !!(c && c.role === 'am'), confG: c ? c.grade : 0, gL, cfgView, cfgEdit, cfgApprove });
    }
    // 確かめた写しにだけある人（社員の表に行が無い）：その名前はだれにも見せない
    for (const [id, c] of conf) if (!ids.has(id) && c.name) list.push({ id, name: c.name, confName: '', store: '', support: [], role: '', title: '', out: true, gS: 0, known: false, dept: '', top: true, boss: false, confAm: c.role === 'am', cfgView: [], cfgEdit: [], cfgApprove: [] });
    return list;
  }
  // 見られる人（see）・申請を見られる人（req）・点（lss_emp_）を書ける人（emp：そのまま／ojt：分野の下限を上げるだけ＝名前 → 上げてよい上限）・
  // 履歴を書ける人（hist）・本人（self）。名前の Set（Map）。
  // 点・申請・履歴は名前で持っているので、名前で決める。社員の表の名前は公開の鍵で書き換えられるので（独立レビュー P1-1）、
  // その名前を持つ人（社員の表の名前・確かめた写しの名前。退職の人も）が全員その範囲に入るときだけ、その名前を渡す。
  // 本人の名前は、その名前を持つのが本人だけのときだけ。本人とほかの人が同じ名前なら、その名前は渡さない（だれの点か分からない）
  async function csScope(a) {
    const P = await csPeople();
    const actorId = String(a.emp || '');
    const me = actorId ? (P.find(p => p.id === actorId && !p.out) || null) : null;
    const isChef = a.role === 'staff' && a.grade >= 4 && !!me && (me.role === 'chef' || CHEF_TITLES.includes(me.title)) && await confChef(a);   // v1144：確かめた写しでも Head Chef
    // Score管理（career_cfg）の役職：アプリの役割と同じ名前
    const R = ['office', 'office_crew', 'am'].includes(a.role) ? a.role
      : a.role === 'staff' ? (isChef ? 'chef' : a.grade >= 4 ? 'g4' : a.grade === 3 ? 'sl' : '') : '';
    // 店：AM は whoami（確かめた写しとの重なり）。ほかの人は GM・CEO が確かめた写し（G2 以上）との重なりだけ（社員の表の役割・肩書き・店は
    // 公開の鍵で書けるので、写しの無い人は店の人を見ない＝自分の分だけ：v1147・Codex #141 6781928056 の P2-1 と同じ）
    const S = a.role === 'am' ? [...new Set([...a.am, ...a.stores])] : (a.role === 'staff' ? await protStores(a) : a.stores);
    const inStores = p => S.length > 0 && (S.includes(p.store) || p.support.some(x => S.includes(x)));
    const okOf = p => {
      if (p.out) return null;
      let vis = false;
      if (a.role === 'am') vis = !p.top && inStores(p);
      else if (a.role === 'staff') {
        if (isChef) vis = !p.top && !OFFICE_ROLES.includes(p.role);              // Head Chef：全店の人（申請と、その判断に要る点。本部の事務の人は入れない）
        else if (a.grade >= 4) vis = !p.top && inStores(p) && p.gS <= 4;          // G4：自分の店の G4 以下
        else if (a.grade === 3) vis = !p.top && inStores(p) && p.gS <= 2;         // G3：自分の店の G1・G2
        else if (a.grade === 2) vis = !p.top && inStores(p) && p.gS === 1;        // Crew Leader：自分の店の G1
      } else if (a.role === 'office' || a.role === 'office_crew') vis = HQ_ROLES.includes(p.role) && !p.boss && !p.confAm;   // 本部の人（Office管理のメンバー）
      // Score管理で選ばれた役（GM・CEO・確かめた AM の人は除く。G4 は G4 以下。G4・G3 は自分の店の人だけ＝一覧と同じ）
      const gOk = !!R && !p.boss && !p.confAm && (R !== 'g4' || p.gS <= 4) && (!['g4', 'sl'].includes(R) || inStores(p));
      const gView = gOk && p.cfgView.includes(R);
      // 点・履歴を直接書く：承認する役（承認すると点と履歴を書く）。付ける役は AM だけが直接（AM より下の役は申請＝アプリの lssNeedsApproval）
      const gWrite = gOk && (p.cfgApprove.includes(R) || (R === 'am' && p.cfgEdit.includes(R)));
      const full = (a.role === 'am' && vis) || gWrite;
      // OJT の合格（ワークセンターを使い始める前は直接）：サインできる人（G3 以上＝アプリの g2CanEdit）が、範囲の G1・G2（OJT の相手）の分野の下限を上げるだけ
      const ojt = !full && a.role === 'staff' && a.grade >= 3 && vis && p.gS <= 2;
      return { see: vis || gView, req: vis || gView, emp: full ? 2 : ojt ? 1 : 0, hist: full, cap: p.gS <= 1 ? 2 : 3 };
    };
    const byName = new Map();
    const hold = (n, p) => { if (!n) return; if (!byName.has(n)) byName.set(n, []); byName.get(n).push(p); };
    for (const p of P) { hold(p.name, p); hold(p.confName, p); }
    const onlyMe = n => { const hs = byName.get(n); return !!hs && hs.length > 0 && hs.every(h => h.id === actorId); };
    const see = new Set(), req = new Set(), emp = new Set(), ojt = new Map(), hist = new Set(), self = new Set();
    if (me && onlyMe(me.name)) self.add(me.name);
    if (me && a.name && a.name !== me.name) {
      if (onlyMe(a.name)) self.add(a.name);                                       // GM・CEO が確かめた写しの名前（社員の表はまだ前の名前）
      else if (a.name.trim() === me.name.trim() && onlyMe(me.name) && !byName.has(a.name)) self.add(a.name);   // 名前の前後の空白だけ違う
    }
    for (const [n, hs] of byName) {
      if (hs.some(h => h.id === actorId)) continue;                               // 本人の名前（上）。本人とほかの人が同じ名前なら渡さない
      const oks = hs.map(okOf);
      if (oks.some(o => !o)) continue;                                            // 退職の人・社員の表に無い人と同じ名前
      if (oks.every(o => o.see)) see.add(n);
      if (oks.every(o => o.req)) req.add(n);
      if (oks.every(o => o.emp === 2)) emp.add(n);
      else if (oks.every(o => o.emp >= 1)) ojt.set(n, Math.min(...oks.map(o => o.cap)));
      if (oks.every(o => o.hist)) hist.add(n);
    }
    for (const n of self) { see.add(n); req.add(n); }                            // 自分の点・履歴は書けない（自己評価は申請）
    // v1148：見られる人の従業員 ID（その名前を持つ人。名前を渡すのはその名前の人が全員見られるときだけなので、全員の ID）と本人の ID。
    // グレード履歴・賞与の個人設定・G3 の職種（ID で持っている記録）を、Career Score と同じ範囲で分ける（gbScope）
    const ids = new Set();
    for (const n of see) for (const p of (byName.get(n) || [])) if (p.id) ids.add(p.id);
    if (me) ids.add(me.id);
    return { see, req, emp, ojt, hist, self, ids };
  }
  const csSig = sc => [...sc.see].sort().join('\u0001') + '\u0002' + [...sc.req].sort().join('\u0001');
  function csProject(key, value, sc) {
    if (key === 'lss_scores') { const m = obj(value) || {}; const o = {}; for (const [n, v] of Object.entries(m)) if (sc.see.has(n)) o[n] = v; return o; }
    const list = Array.isArray(value) ? value : [];
    const set = key === 'lss_requests' ? sc.req : sc.see;
    return list.filter(r => obj(r) && typeof r.name === 'string' && set.has(r.name));
  }
  function csCanRead(p, sc) {
    if (p.kind === 'legacy') return true;
    return p.kind === 'req' ? sc.req.has(p.name) : sc.see.has(p.name);
  }

  async function csPull(a, b, idx, csP) {   // v1148：csP（同じ取り込みの中で見られる人を 1 回だけ決める。gbScope と分け合う）
    const level = levelOf(a);
    if (level === 'none') return { level: 'none', names: [], req_names: [], index: [], rows: [] };
    const have = obj(b.cs_have) || {};
    if (level === 'full') {
      if (idx) {
        const need = idx.filter(x => have[x.key] !== x.v).map(x => x.key);
        const ver = Object.fromEntries(idx.map(x => [x.key, x.v]));
        const rows = need.length ? await readKeysAny(need) : [];
        return { level, names: null, req_names: null, index: idx, rows: rows.filter(r => ver[r.key]).map(r => ({ key: r.key, value: r.value, updated_at: r.updated_at, v: ver[r.key] })) };
      }
      const rows = await readCsAll(false), out = [];
      for (const r of rows) out.push({ key: r.key, value: r.value, updated_at: r.updated_at, v: 'x:' + await sha256(JSON.stringify(r.value)) });
      return { level, names: null, req_names: null, index: out.map(r => ({ key: r.key, v: r.v })), rows: out.filter(r => have[r.key] !== r.v) };
    }
    const sc = await (csP ? csP() : csScope(a)), sig = await sha256(csSig(sc));
    const names = [...sc.see].sort(), req_names = [...sc.req].sort();
    let base;   // [{key, v（元の行の印）}]
    if (idx) base = idx;
    else {
      const rows = await readCsAll(false);
      base = [];
      for (const r of rows) base.push({ key: r.key, v: 'x:' + await sha256(JSON.stringify(r.value)), row: r });
    }
    const sidx = [];
    for (const x of base) {
      const p = csParse(x.key);
      if (!p || !csCanRead(p, sc)) continue;
      sidx.push({ key: x.key, v: p.kind === 'legacy' ? 'p:' + await sha256(x.v + '|' + sig) : x.v, row: x.row });
    }
    const need = sidx.filter(x => have[x.key] !== x.v);
    let rows = need.filter(x => x.row).map(x => x.row);
    const toRead = need.filter(x => !x.row).map(x => x.key);
    if (toRead.length) rows = rows.concat(await readKeysAny(toRead));
    const ver = Object.fromEntries(sidx.map(x => [x.key, x.v]));
    return { level: 'scoped', names, req_names, index: sidx.map(x => ({ key: x.key, v: x.v })),
      rows: rows.filter(r => ver[r.key]).map(r => ({ key: r.key, value: csParse(r.key).kind === 'legacy' ? csProject(r.key, r.value, sc) : r.value, updated_at: r.updated_at, v: ver[r.key] })) };
  }
  // 履歴（開いたときだけ）：見られる人の spl_lss_history_
  async function csHist(a) {
    const level = levelOf(a);
    if (level === 'none') throw err('forbidden', 403);
    const rows = await readCsAll(true);
    if (level === 'full') return { level, names: null, rows: rows.map(r => ({ key: r.key, value: r.value, updated_at: r.updated_at })) };
    const sc = await csScope(a);
    return { level: 'scoped', names: [...sc.see].sort(), rows: rows.filter(r => sc.see.has(csParse(r.key).name)).map(r => ({ key: r.key, value: r.value, updated_at: r.updated_at })) };
  }
  async function csGet(a, key) {
    const level = levelOf(a);
    if (level === 'none') throw err('forbidden', 403);
    const p = csParse(key);
    let sc = null;
    if (level !== 'full') { sc = await csScope(a); if (!csCanRead(p, sc)) throw err('forbidden', 403); }
    const rows = await readKeysAny([key]);
    if (!rows.length) return { exists: false, value: null, updated_at: null };
    const r = rows[0];
    if (sc && p.kind === 'legacy') return { exists: true, value: csProject(key, r.value, sc), updated_at: r.updated_at, proj: true };
    return { exists: true, value: r.value, updated_at: r.updated_at };
  }
  // 書く前の確かめ（CEO・GM 以外）。cur：今の行の値（無ければ null）。ダメなら forbidden（403）か bad_value（400）
  // OJT の合格で分野の下限を上げるだけか（アプリの g2RaiseAxisFloor）：点を下げない・消さない・上げるのは上限（G1 は 2、G2 は 3）まで。
  // 点のほかの欄は変えない（日付・OJT の印・保存の印は変えてよい。評価者・状態は無かったときだけ入れてよい）。base：今の点（無ければ前の統合行のその人の分）
  const OJT_FREE = new Set(['scores', 'date', 'autoOjt', '_at', '_by', '_set', 'evaluator', 'status']);
  function ojtRaiseOk(base, value, cap) {
    const c = obj(base) || {};
    if (!obj(value)) return false;
    for (const k of new Set([...Object.keys(c), ...Object.keys(value)])) {
      if (OJT_FREE.has(k)) continue;
      if (canon(c[k] === undefined ? null : c[k]) !== canon(value[k] === undefined ? null : value[k])) return false;
    }
    for (const k of ['evaluator', 'status']) {
      const had = c[k] !== undefined && c[k] !== null && c[k] !== '';
      if (had ? canon(c[k]) !== canon(value[k] === undefined ? null : value[k]) : (value[k] != null && (typeof value[k] !== 'string' || value[k].length > 60))) return false;
    }
    if (value.autoOjt !== undefined && value.autoOjt !== true && canon(value.autoOjt) !== canon(c.autoOjt === undefined ? null : c.autoOjt)) return false;
    const cs = obj(c.scores) || {}, vs = obj(value.scores);
    if (!vs) return false;
    for (const id of Object.keys(cs)) if (!Object.prototype.hasOwnProperty.call(vs, id)) return false;     // 消さない
    for (const [id, v] of Object.entries(vs)) {
      const had = Object.prototype.hasOwnProperty.call(cs, id);
      if (had && canon(cs[id]) === canon(v)) continue;
      const before = had ? (parseInt(cs[id], 10) || 0) : 0;
      if (typeof v !== 'number' || !Number.isInteger(v) || v > cap || v <= before) return false;            // 上げるだけ・上限まで
    }
    return true;
  }
  function csCheck(p, value, cur, sc, base) {
    if (p.kind === 'legacy') throw err('forbidden', 403);                          // 前の統合行は CEO・GM だけ（見せる形で書き戻さない）
    const may = p.kind === 'req' ? sc.req.has(p.name) : p.kind === 'emp' ? (sc.emp.has(p.name) || sc.ojt.has(p.name)) : sc.hist.has(p.name);
    if (!may) throw err('forbidden', 403);
    if (JSON.stringify(value === undefined ? null : value).length > 2000000) throw bad();
    if (p.kind === 'emp') {
      if (!obj(value)) throw bad();
      if (!sc.emp.has(p.name) && !ojtRaiseOk(cur != null ? cur : base, value, sc.ojt.get(p.name))) throw err('forbidden', 403);   // OJT の合格だけ（独立レビュー P2-2）
      return;
    }
    if (!Array.isArray(value) || value.length > 5000) throw bad();
    if (!value.every(r => obj(r) && r.name === p.name)) throw bad();              // 別の人の記録を混ぜない
    const curList = Array.isArray(cur) ? cur.filter(r => obj(r)) : [];
    if (p.kind === 'hist') {                                                       // 履歴は足すだけ（消さない・書き換えない）
      const have = new Set(value.map(canon));
      if (!curList.every(r => have.has(canon(r)))) throw err('forbidden', 403);
      return;
    }
    // 申請：今ある申請を消さない
    const byId = new Map(value.filter(r => r.id != null).map(r => [String(r.id), r]));
    if (!curList.every(r => r.id == null || byId.has(String(r.id)))) throw err('forbidden', 403);
    if (!sc.self.has(p.name)) return;
    // 自分の申請の行：新しい申請（申請中）を足す・自分で取り下げる（取消）だけ。自分で承認・却下しない・ほかの人が出した申請を書き換えない
    const curById = new Map(curList.filter(r => r.id != null).map(r => [String(r.id), r]));
    const strip = o => { const x = { ...o }; delete x.status; delete x.supersededAt; delete x.wr; delete x._mut; return canon(x); };
    for (const r of value) {
      const c = r.id == null ? null : curById.get(String(r.id));
      if (!c) { if (!pendingSt(r.status)) throw err('forbidden', 403); continue; }
      if (canon(c) === canon(r)) continue;
      if (strip(c) !== strip(r)) throw err('forbidden', 403);
      if (r.status !== c.status && !(pendingSt(c.status) && r.status === '取消')) throw err('forbidden', 403);
    }
  }
  async function csPut(a, b) {
    const key = b.key, p = csParse(key);
    if (!Object.prototype.hasOwnProperty.call(b, 'value')) throw bad();
    const e = b.expect;
    if (e !== undefined && e !== null && (!obj(e) || typeof e.exists !== 'boolean')) throw bad();
    if (levelOf(a) === 'full') return writeRow(key, b.value, e, a);
    if (levelOf(a) === 'none') throw err('forbidden', 403);
    const sc = await csScope(a);
    const rows = await readKeysAny([key]), cur = rows[0] || null;
    let base = null;   // OJT の合格で点の行がまだ無い人：アプリは前の統合行のその人の分から下限を上げる（getLssScores）
    if (p.kind === 'emp' && !cur && !sc.emp.has(p.name) && sc.ojt.has(p.name)) {
      const lg = await readKeysAny(['lss_scores']);
      const m = lg[0] && obj(lg[0].value);
      base = m && obj(m[p.name]) ? m[p.name] : null;
    }
    csCheck(p, b.value, cur ? cur.value : null, sc, base);
    // 確かめた行に書く（読んだあとに変わっていれば conflict）。expect があればそれとも合わせる
    if (e) {
      if (e.exists && e.updated_at != null && tsMicro(e.updated_at) == null) throw bad();
      if (!!cur !== e.exists) throw err('conflict', 409);
      if (cur && (e.updated_at == null ? cur.updated_at != null : tsMicro(cur.updated_at) !== tsMicro(e.updated_at))) throw err('conflict', 409);
    }
    return writeRow(key, b.value, cur ? { exists: true, updated_at: cur.updated_at } : { exists: false }, a);
  }

  async function pull(a, b) {
    // v1140：Career Score（cs_have を送ってきたアプリ＝v1140 から。前の版のアプリには付けない）
    const wantCs = obj(b.cs_have) !== null;
    const wantSc = obj(b.sc_have) !== null;   // v1147：sc_have を送ってきたアプリ（v1147 から）にだけ、Tip の期間の確定・注意ログを付ける
    const wantGb = obj(b.gb_have) !== null;   // v1148：gb_have を送ってきたアプリ（v1148 から）にだけ、グレード履歴・賞与の個人設定・G3 の職種を付ける
    // 見られる人（Career Score の範囲）は 1 回だけ決める（Career Score と v1148 の 3 つで分け合う。社員の表などを 2 回読まない）
    let csMemo = null;
    const csP = () => (csMemo || (csMemo = csScope(a)));
    // 見られる店を先に決める（何も見ない人＝G1 などに、全部の行の一覧を読まない：Claude のレビュー 6781770026 の P3）
    let scS = null, scErr = false;
    if (wantSc) { try { scS = await scScope(a); } catch (e) { console.error('secure-state sc scope', safeErr(e)); scErr = true; } }
    const scAny = !!scS && scOut(scS).level !== 'none';
    let gbS = null, gbErr = false;
    if (wantGb) { try { gbS = await gbScope(a, csP); } catch (e) { console.error('secure-state gb scope', safeErr(e)); gbErr = true; } }
    const gbAny = !!gbS && GB_KEYS.some(k => gbLevel(gbS, k) !== 'none');
    const idxAll = (levelOf(a) === 'none' && !scAny && !gbAny) ? null : await index();
    const out = await pullKb(a, b, idxAll && idxAll.filter(x => ssIsKey(x.key)));
    if (wantCs) {
      try { out.cs = await csPull(a, b, idxAll && idxAll.filter(x => csIsKey(x.key)), csP); }
      catch (e) { console.error('secure-state cs pull', safeErr(e)); out.cs = { error: 'scope' }; }   // 見られる人を決められなかった：端末の写しはそのまま
    }
    if (wantSc) {
      if (scErr) out.sc = { error: 'scope' };   // 見られる店を決められなかった：端末の写しはそのまま
      else {
        try { out.sc = await scPull(a, b, idxAll && idxAll.filter(x => scIsKey(x.key)), scS); }
        catch (e) { console.error('secure-state sc pull', safeErr(e)); out.sc = { error: 'scope' }; }
      }
    }
    if (wantGb) {
      if (gbErr) out.gb = { error: 'scope' };   // 見られる人を決められなかった：端末の写しはそのまま
      else {
        try { out.gb = await gbPull(a, b, idxAll && idxAll.filter(x => gbIsKey(x.key)), gbS); }
        catch (e) { console.error('secure-state gb pull', safeErr(e)); out.gb = { error: 'scope' }; }
      }
    }
    return out;
  }
  async function pullKb(a, b, idx0) {
    const level = levelOf(a);
    if (level === 'none') return { level, index: [], rows: [] };
    const have = obj(b.have) || {};
    if (level === 'full') {
      const idx = idx0;
      if (idx) {
        const need = idx.filter(x => have[x.key] !== x.v).map(x => x.key);
        const rows = need.length ? await readRows(need) : [];
        const ver = Object.fromEntries(idx.map(x => [x.key, x.v]));
        return { level, index: idx, rows: rows.map(r => ({ key: r.key, value: r.value, updated_at: r.updated_at, v: ver[r.key] || null })).filter(r => r.v) };
      }
      const rows = await readRows(null);
      const out = [];
      for (const r of rows) out.push({ key: r.key, value: r.value, updated_at: r.updated_at, v: 'x:' + await sha256(JSON.stringify(r.value)) });
      return { level, index: out.map(r => ({ key: r.key, v: r.v })), rows: out.filter(r => have[r.key] !== r.v) };
    }
    // proj：見せる形にしてから印を付ける。印は元の行の印（md5）と見せる範囲から作り、変わっていなければ行を読まない
    //（成長カルテは大きく、CEO・GM 以外のログインと 10 分ごとの同期のたびに読んでいた：独立レビュー P3）
    const gate = await goalsGate(a);
    const idx = idx0;
    if (idx) {
      const pidx = [];
      for (const x of idx) if (SS_PROJ.includes(x.key)) pidx.push({ key: x.key, v: 'p:' + await sha256(x.v + '|' + (x.key === 'growth_karte' ? a.emp + '|' + gate.sig : '')) });
      const need = pidx.filter(x => have[x.key] !== x.v).map(x => x.key);
      const rows = need.length ? await readRows(need) : [];
      const pv = Object.fromEntries(pidx.map(x => [x.key, x.v]));
      return { level, index: pidx, rows: rows.filter(r => pv[r.key]).map(r => ({ key: r.key, value: r.key === 'growth_karte' ? projKarte(r.value, gate) : projKbCfg(r.value), updated_at: r.updated_at, v: pv[r.key] })) };
    }
    const rows = await readRows(SS_PROJ);
    const out = [];
    for (const r of rows) {
      const value = r.key === 'growth_karte' ? projKarte(r.value, gate) : projKbCfg(r.value);
      out.push({ key: r.key, value, updated_at: r.updated_at, v: 'p:' + await sha256(JSON.stringify(value)) });
    }
    return { level, index: out.map(r => ({ key: r.key, v: r.v })), rows: out.filter(r => have[r.key] !== r.v) };
  }

  async function get(a, b) {
    const key = b.key;
    if (scIsKey(key)) return scGet(a, key);   // v1147
    if (gbIsKey(key)) return gbGet(a, key);   // v1148
    if (csIsKey(key)) return csGet(a, key);   // v1140
    if (!ssIsKey(key) || key === 'karte_pin') throw bad();
    const level = levelOf(a);
    if (level === 'none' || (level === 'proj' && !SS_PROJ.includes(key))) throw err('forbidden', 403);
    const rows = await readRows([key]);
    if (!rows.length) return { exists: false, value: null, updated_at: null };
    const r = rows[0];
    if (level === 'proj') return { exists: true, value: key === 'growth_karte' ? projKarte(r.value, await goalsGate(a)) : projKbCfg(r.value), updated_at: r.updated_at, proj: true };
    return { exists: true, value: r.value, updated_at: r.updated_at };
  }

  // 書く。expect が無い：今までの upsert と同じ（読んだ行によらず書く）。expect.exists=false：行が無いときだけ。expect.exists=true：updated_at が同じときだけ
  // v1141：決めた人だけが書ける設定。決めた人でなくても、クラウドと同じ値なら書かずに通す（一括の送り直しなどで、変えていない設定を送っても止まらない）
  async function swPut(a, b) {
    const key = b.key;
    if (!Object.prototype.hasOwnProperty.call(b, 'value')) throw bad();
    const e = b.expect;
    if (e !== undefined && e !== null && (!obj(e) || typeof e.exists !== 'boolean')) throw bad();
    const cur = async () => { const rows = await rest('app_state?select=key,value,updated_at&key=eq.' + encodeURIComponent(key)); return Array.isArray(rows) && rows[0] ? rows[0] : null; };
    if (!SW_WRITE[key].includes(a.role)) {
      // 決めた人でなければ書かない。クラウドと同じ値なら（まとめて送り直す端末のため）書かずに通す。
      // 書かないので値の形は見ない（クラウドの値そのものの形がおかしくても、送り直しが止まらないように＝独立レビュー P3-6）
      // v1148：グレード履歴・賞与の個人設定・G3 の職種は、全部を読めない人には同じ値でも 403（「同じ値か」で中身を当てる道にしない）
      if (gbIsKey(key) && gbLevel(await gbScope(a), key) !== 'all') throw err('forbidden', 403);
      const c = await cur();
      if (c && canon(c.value) === canon(b.value)) return { ok: true, updated_at: c.updated_at, same: true };
      throw err('forbidden', 403);
    }
    let cloud;
    if (swMapKey(key) && (swCgBadKeys(b.value, swMapMax(key)).length || (key === 'cs_tab_cfg' && csTabBadKeys(b.value).length))) { const c = await cur(); cloud = c ? c.value : null; }
    if (!swShapeOk(key, b.value, cloud)) throw bad();
    // by：書いた人の役割（アプリが「設定 › 診断と記録」に残す。③ の前の確かめで、関数が決めた人として書いたことが分かる：Codex #135 の P2）
    return { ...(await writeRow(key, b.value, e, a)), by: a.role };
  }

  // v1146：Tip Rate・プレップ。読んだ行で確かめ（tpCheck）、その行が変わっていないときだけ書く
  async function tpPut(a, b) {
    const key = b.key;
    if (!Object.prototype.hasOwnProperty.call(b, 'value') || key.length > 200) throw bad();
    const e = b.expect;
    if (e !== undefined && e !== null && (!obj(e) || typeof e.exists !== 'boolean')) throw bad();
    const rows = await rest('app_state?select=key,value,updated_at&key=eq.' + encodeURIComponent(key));
    const c = Array.isArray(rows) && rows[0] ? rows[0] : null;
    if (c && canon(c.value) === canon(b.value)) return { ok: true, updated_at: c.updated_at, same: true, by: a.role };   // クラウドと同じ：書かずに通す
    // 端末が読んだ行（expect）から変わっていれば 409（端末は読み直して合わせてから送り直す。古い写しを「断られた」にしない）
    if (e && (e.exists !== !!c || (c && e.exists && tsMicro(e.updated_at) !== tsMicro(c.updated_at)))) throw err('conflict', 409);
    const dec = key.startsWith(TP_TIP_PRE) ? await tipDecider(a) : false;   // 名前の分からない人は申請を足せない・決めない（本人かを決められない：tpCheck）
    const names = key.startsWith(TP_TIP_PRE) ? await tipActorNames(a) : [];
    const past = dec ? await tipPastNames(a) : [];
    const v = tpCheck(key, c ? c.value : null, b.value, { role: a.role, name: a.name, names, dec, past });
    if (v === 'bad') throw bad();
    if (v !== 'ok') throw err('forbidden', 403);
    // 確かめた行に条件を付けて書く（確かめたあと・書く前にほかの端末が書いていれば 409）
    return { ...(await writeRow(key, b.value, c ? { exists: true, updated_at: c.updated_at } : { exists: false }, a)), by: a.role };
  }

  // ================================================================ v1147：Tip の期間の確定・注意ログ（店ごと。docs/SECURE_TIP_CF_V1147_JA.md）
  // 見られる店（今の画面と同じ。Moto さん 11/10「読む人も書く人も絞る」）：
  //   Tip の確定（チップ管理を開ける人）：CEO・GM・経理・事務Crew＝全店／確かめた AM＝担当の店と自分の店・応援の店／
  //     GM・CEO が確かめた Head Chef＝全店／ほかの G2〜G4・店長・リーダー・Head Chef（社員の表の役割で、GM・CEO が確かめた写しが G2 以上の人）＝
  //     写しの店と whoami の店の重なり（protStores）／確かめがまだの人・G1 など＝なし（Codex #141 6781928056 の P2-1）。
  //   注意ログ（必須チェックを開ける人。事務Crew は開けない）：同じ店。
  // 書ける人：Tip の確定＝見られる人（確定のボタンは画面を開ける人みんな）。確定の解除・例外承認＝CEO・GM・経理（画面と同じ）。
  //   注意ログを足す＝記録のボタンを押せる人（CEO・GM・確かめた AM・GM・CEO が確かめた G4 以上の G4・Head Chef）。
  // 社員の表の役割・店・応援は公開の鍵で書けるので、範囲は GM・CEO が確かめた写し（whoami の grade・confirmed、wr_people の grade・stores・chef）で決め、
  // 社員の表の役割は狭めることにだけ使う。店のログイン（店舗の PIN）は whoami が断る（401）＝何も見えない。
  const SC_NONE = { tip: false, wn: false, all: false, stores: [], confirm: false, unlock: false, wnWrite: false };
  async function scScope(a) {
    const empOk = async () => {
      const es = await rest('employees?id=eq.' + encodeURIComponent(a.emp) + '&select=id,role,status,data');
      const e0 = Array.isArray(es) ? es[0] : null;
      return e0 && !empOut(e0) ? e0 : null;
    };
    if (MGR_ROLES.includes(a.role)) {
      // 社員と結ばれた CEO・GM・経理・事務Crew も、今の社員の表で退職・OS 停止・行が無ければ止める（v1142 の hrScope と同じ。PIN は 60 秒覚えているので）
      if (a.emp && !(await empOk())) return SC_NONE;
      const tip = true, wn = a.role !== 'office_crew';
      return { tip, wn, all: true, stores: [], confirm: tip, unlock: ['ceo', 'gm', 'office'].includes(a.role), wnWrite: ['ceo', 'gm'].includes(a.role) };
    }
    if (!a.emp) return SC_NONE;
    const e = await empOk();
    if (!e) return SC_NONE;
    const d = obj(e.data) || {}, rr = String(e.role || d.role || '');
    const S = [...new Set([...(a.role === 'am' ? a.am : []), ...a.stores])].filter(x => typeof x === 'string' && x);
    if (a.role === 'am') return { tip: true, wn: true, all: false, stores: S, confirm: true, unlock: false, wnWrite: true };
    if (a.role !== 'staff') return SC_NONE;
    // 画面と同じ役割（今の社員の表）の人だけ。役割は公開の鍵で書けるので、狭めることにだけ使う（Codex #141 6781928056 の P2-1）
    if (!['g4', 'am', 'chef', 'sl', 'g2'].includes(rr)) return SC_NONE;
    const g4ok = a.confirmed === true && Number(a.grade) >= 4;
    if (rr === 'chef' && g4ok && await confChef(a)) return { tip: true, wn: true, all: true, stores: [], confirm: true, unlock: false, wnWrite: true };
    // 店は GM・CEO が確かめた写し（G2 以上）と今の社員の表の重なり。写しの無い人（確かめがまだの AM・G4・Head Chef・店長・リーダーも）は何も見ない
    const P = await protStores(a);
    if (!P.length) return SC_NONE;
    return { tip: true, wn: true, all: false, stores: P, confirm: true, unlock: false, wnWrite: ['g4', 'am', 'chef'].includes(rr) && g4ok };
  }
  const scOut = sc => ({ level: (!sc.tip && !sc.wn) ? 'none' : (sc.all ? 'all' : 'scoped'), stores: sc.all ? null : [...sc.stores].sort(),
    tip: sc.tip, wn: sc.wn, confirm: sc.confirm, unlock: sc.unlock, wnWrite: sc.wnWrite });
  // 2 つの種類の行を全部（1000 行ずつ・空のページまで）。読み切れないときは失敗（途中までの一覧で端末の写しを消さない）
  async function readScAll() {
    const q = 'or=' + encodeURIComponent('(key.like.' + SC_TIP_PRE + '*,key.like.' + SC_WN_PRE + '*)');
    const out = [];
    for (let off = 0, page = 0; ; page++) {
      if (page >= 50) throw err('db', 500);
      const rows = await rest('app_state?select=key,value,updated_at&' + q + '&order=key.asc&limit=1000&offset=' + off);
      if (!Array.isArray(rows) || !rows.length) break;
      out.push(...rows); off += rows.length;
    }
    return out.filter(r => r && scIsKey(r.key));
  }
  async function scPull(a, b, idx, sc0) {
    const sc = sc0 || await scScope(a), o = scOut(sc);
    if (o.level === 'none') return { ...o, index: [], rows: [] };
    const have = obj(b.sc_have) || {};
    let base;   // [{key, v（元の行の印）, row?}]
    if (idx) base = idx.filter(x => scCanRead(x.key, sc));
    else {
      base = [];
      for (const r of await readScAll()) if (scCanRead(r.key, sc)) base.push({ key: r.key, v: 'x:' + await sha256(JSON.stringify(r.value)), row: r });
    }
    const need = base.filter(x => have[x.key] !== x.v);
    let rows = need.filter(x => x.row).map(x => x.row);
    const toRead = need.filter(x => !x.row).map(x => x.key);
    if (toRead.length) rows = rows.concat(await readKeysAny(toRead, scIsKey));
    const ver = Object.fromEntries(base.map(x => [x.key, x.v]));
    return { ...o, index: base.map(x => ({ key: x.key, v: x.v })),
      rows: rows.filter(r => ver[r.key] && scCanRead(r.key, sc)).map(r => ({ key: r.key, value: r.value, updated_at: r.updated_at, v: ver[r.key] })) };
  }
  // ================================================================ v1148：グレード履歴・賞与の個人設定・G3 の職種を読む範囲（docs/SECURE_GRADE_BONUS_READ_V1148_JA.md）
  // { all：全部を読むキー, ids：見られる人の従業員 ID（Set）か null }。
  //   CEO・GM＝3 つとも全部／経理・事務Crew＝グレード履歴は全部（HR・福利厚生の画面）・ほかの 2 つは Career Score で見られる人と本人／
  //   AM・スタッフ＝3 つとも Career Score で見られる人と本人（csScope の ids）／ほか（店のログインなど）＝なし
  async function gbScope(a, csP) {
    if (SS_FULL_ROLES.includes(a.role)) return { all: GB_KEYS.slice(), ids: null };
    if (!['office', 'office_crew', 'am', 'staff'].includes(a.role)) return { all: [], ids: null };
    const sc = await (csP ? csP() : csScope(a));
    return { all: OFFICE_ROLES.includes(a.role) ? ['grade_hist'] : [], ids: sc.ids };
  }
  const gbSig = gb => [...(gb.ids || [])].sort().join('\u0001');
  async function gbPull(a, b, idx, gb) {
    const keys = Object.fromEntries(GB_KEYS.map(k => [k, gbLevel(gb, k)]));
    const any = GB_KEYS.some(k => keys[k] !== 'none');
    if (!any) return { keys, index: [], rows: [] };
    const have = obj(b.gb_have) || {};
    const sig = await sha256(gbSig(gb));
    let base;   // [{key, v（元の行の印）, row?}]
    if (idx) base = idx.filter(x => keys[x.key] && keys[x.key] !== 'none');
    else {
      base = [];
      for (const r of await readKeysAny(GB_KEYS, gbIsKey)) if (keys[r.key] && keys[r.key] !== 'none') base.push({ key: r.key, v: 'x:' + await sha256(JSON.stringify(r.value)), row: r });
    }
    // 見られる人の分だけのときは、元の行の印と見られる人から印を作る（人が変われば送り直す・元の行が同じで人も同じなら読まない）
    const pidx = [];
    for (const x of base) pidx.push({ key: x.key, v: keys[x.key] === 'all' ? x.v : 'g:' + await sha256(x.v + '|' + sig), row: x.row });
    const need = pidx.filter(x => have[x.key] !== x.v);
    let rows = need.filter(x => x.row).map(x => x.row);
    const toRead = need.filter(x => !x.row).map(x => x.key);
    if (toRead.length) rows = rows.concat(await readKeysAny(toRead, gbIsKey));
    const ver = Object.fromEntries(pidx.map(x => [x.key, x.v]));
    return { keys, index: pidx.map(x => ({ key: x.key, v: x.v })),
      rows: rows.filter(r => ver[r.key]).map(r => ({ key: r.key, value: keys[r.key] === 'all' ? r.value : gbProject(r.key, r.value, gb.ids), updated_at: r.updated_at, v: ver[r.key] })) };
  }
  async function gbGet(a, key) {
    const gb = await gbScope(a), l = gbLevel(gb, key);
    if (l === 'none') throw err('forbidden', 403);
    const rows = await readKeysAny([key], gbIsKey);
    if (!rows.length) return { exists: false, value: null, updated_at: null };
    // 見られる人の分だけ（proj）：GM・CEO 以外は書かない（swPut が断る）。アプリはこの値で送るかを決めない（読むだけ）
    return l === 'all' ? { exists: true, value: rows[0].value, updated_at: rows[0].updated_at }
      : { exists: true, value: gbProject(key, rows[0].value, gb.ids), updated_at: rows[0].updated_at, proj: true };
  }

  async function scGet(a, key) {
    const sc = await scScope(a);
    if (!scCanRead(key, sc)) throw err('forbidden', 403);
    const rows = await readKeysAny([key], scIsKey);
    if (!rows.length) return { exists: false, value: null, updated_at: null };
    return { exists: true, value: rows[0].value, updated_at: rows[0].updated_at };
  }
  async function scPut(a, b) {
    const key = b.key, p = scParse(key);
    if (!Object.prototype.hasOwnProperty.call(b, 'value')) throw bad();
    const e = b.expect;
    if (e !== undefined && e !== null && (!obj(e) || typeof e.exists !== 'boolean')) throw bad();
    const sc = await scScope(a);
    // 見られない店・種類の行には書かない（同じ値でも 403：値を当てる道にしない）
    if (!scCanRead(key, sc)) throw err('forbidden', 403);
    if (JSON.stringify(b.value === undefined ? null : b.value).length > 4000000) throw bad();
    const rows = await rest('app_state?select=key,value,updated_at&key=eq.' + encodeURIComponent(key));
    const c = Array.isArray(rows) && rows[0] ? rows[0] : null;
    if (c && canon(c.value) === canon(b.value)) return { ok: true, updated_at: c.updated_at, same: true, by: a.role };   // クラウドと同じ：書かずに通す
    if (e && (e.exists !== !!c || (c && e.exists && tsMicro(e.updated_at) !== tsMicro(c.updated_at)))) throw err('conflict', 409);
    if (!p.store) throw bad();                                                     // 形の合わないキー（tip_cf_x など）：だれも書かない
    const v = p.kind === 'tip' ? tcfCheck(p.year, c ? c.value : null, b.value, sc) : wnCheck(c ? c.value : null, b.value, sc);
    if (v === 'bad') throw bad();
    if (v !== 'ok') throw err('forbidden', 403);
    // 確かめた行に条件を付けて書く（確かめたあと・書く前にほかの端末が書いていれば 409）
    return { ...(await writeRow(key, b.value, c ? { exists: true, updated_at: c.updated_at } : { exists: false }, a)), by: a.role };
  }
  // 前の期間から Tip Rate を効かせるときの確かめ（アプリの tipBackPull）：その人の店のその期間が確定しているか（店の ID だけ。額は返さない）。
  // Tip Rate を決められる人（店では分けない）と、その店の確定を見られる人
  async function tcfStatus(a, b) {
    const from = typeof b.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.from) ? b.from : null;
    const stores = Array.isArray(b.stores) && b.stores.length <= 30 && b.stores.every(s => typeof s === 'string' && s && s.length <= 60) ? [...new Set(b.stores)] : null;
    if (!from || !stores) throw bad();
    const keyOf = s => SC_TIP_PRE + s + '_' + from.slice(0, 4);
    if (!(await tipDecider(a))) {
      const sc = await scScope(a);
      if (!stores.every(s => scCanRead(keyOf(s), sc))) throw err('forbidden', 403);
    }
    const rows = stores.length ? await readKeysAny(stores.map(keyOf), scIsKey) : [];
    const by = new Map(rows.map(r => [r.key, asVal(r.value)]));
    return { confirmed: stores.filter(s => { const m = obj(by.get(keyOf(s))), r = m && obj(m[from]); return !!(r && r._deleted !== true && r.status === '確定済み'); }) };
  }

  async function put(a, b) {
    const key = b.key;
    if (scIsKey(key)) return scPut(a, b);   // v1147
    if (tpIsKey(key)) return tpPut(a, b);   // v1146
    if (swIsKey(key)) return swPut(a, b);   // v1141
    if (csIsKey(key)) return csPut(a, b);   // v1140
    if (!ssIsKey(key) || key === 'karte_pin') throw bad();
    if (levelOf(a) !== 'full') throw err('forbidden', 403);
    if (!Object.prototype.hasOwnProperty.call(b, 'value')) throw bad();
    return writeRow(key, b.value, b.expect, a);
  }
  async function writeRow(key, value, e, a) {
    const b = { value };
    const ah = fpHdr(a);   // v1151：だれが書いたか（この関数が確かめた人）。見張り（20261118090000）が変更の記録に残す
    const pref = { prefer: 'return=representation', ...ah };
    if (e === undefined || e === null) {
      const ts = new Date(now()).toISOString();
      const rows = await rest('app_state?select=key,updated_at', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates,return=representation', ...ah },
        body: JSON.stringify({ key, value: b.value, updated_at: ts }) });
      return { ok: true, updated_at: Array.isArray(rows) && rows[0] ? rows[0].updated_at : ts };
    }
    if (!obj(e) || typeof e.exists !== 'boolean') throw bad();
    if (!e.exists) {
      const ts = new Date(now()).toISOString();
      try {
        const rows = await rest('app_state?select=key,updated_at', { method: 'POST', headers: pref, body: JSON.stringify({ key, value: b.value, updated_at: ts }) });
        return { ok: true, updated_at: Array.isArray(rows) && rows[0] ? rows[0].updated_at : ts };
      } catch (x) { if (x.code === 'conflict') throw err('conflict', 409); throw x; }
    }
    const rt = e.updated_at;
    let ts;
    if (rt == null) ts = new Date(now()).toISOString();
    else {
      const base = tsMicro(rt);
      if (base == null) throw bad();
      ts = new Date(Math.max(now(), Math.floor(base / 1000) + 1)).toISOString();   // 読んだ時刻より後の、次のミリ秒の境目以降（アプリの _casTs と同じ）
    }
    const cond = rt == null ? 'updated_at=is.null' : 'updated_at=eq.' + encodeURIComponent(String(rt));
    const rows = await rest('app_state?key=eq.' + encodeURIComponent(key) + '&' + cond + '&select=key,updated_at', { method: 'PATCH', headers: pref,
      body: JSON.stringify({ value: b.value, updated_at: ts }) });
    if (!(Array.isArray(rows) && rows.length === 1)) throw err('conflict', 409);
    return { ok: true, updated_at: rows[0].updated_at };
  }

  // ---- 成長カルテの PIN（4 桁）。サーバーで確かめる。値は app_state の karte_pin に、PIN そのものではなく PBKDF2 の印で置く
  //   （前の版の平文の値・行が無いとき（初期値 1234）も確かめられる。合えば印に置き換える）
  const PIN_RE = /^\d{4}$/;
  async function pbkdf2(pin, saltHex, it) {
    const salt = new Uint8Array(saltHex.match(/../g).map(x => parseInt(x, 16)));
    const k = await crypto.subtle.importKey('raw', te.encode(pin), 'PBKDF2', false, ['deriveBits']);
    return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: it }, k, 256));
  }
  const same = (x, y) => { if (typeof x !== 'string' || typeof y !== 'string' || x.length !== y.length) return false; let d = 0; for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i); return d === 0; };
  async function pinRow() {
    const rows = await rest('app_state?select=value,updated_at&key=eq.karte_pin');
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }
  async function pinMatches(row, pin) {
    const v = row ? row.value : null;
    if (v == null || v === '') return same(pin, '1234');                         // 行が無い：今までの初期値
    if (typeof v === 'string' || typeof v === 'number') return same(pin, String(v));   // 前の版の平文
    const o = obj(v);
    if (!o || typeof o.h !== 'string' || typeof o.s !== 'string' || !/^[0-9a-f]{32}$/.test(o.s) || !Number.isInteger(o.it) || o.it < 1000 || o.it > 2000000) return false;
    return same(await pbkdf2(pin, o.s, o.it), o.h);
  }
  async function pinStore(pin, row, by, a) {
    const s = hex(crypto.getRandomValues(new Uint8Array(16))), it = 150000;
    const value = { h: await pbkdf2(pin, s, it), s, it, at: new Date(now()).toISOString(), by: String(by || '').slice(0, 64) };
    if (row) {
      const cond = row.updated_at == null ? 'updated_at=is.null' : 'updated_at=eq.' + encodeURIComponent(String(row.updated_at));
      const base = tsMicro(row.updated_at);
      const ts = new Date(Math.max(now(), base == null ? 0 : Math.floor(base / 1000) + 1)).toISOString();
      const r = await rest('app_state?key=eq.karte_pin&' + cond + '&select=key', { method: 'PATCH', headers: { prefer: 'return=representation', ...fpHdr(a) }, body: JSON.stringify({ value, updated_at: ts }) });
      return Array.isArray(r) && r.length === 1;
    }
    try { await rest('app_state?select=key', { method: 'POST', headers: { prefer: 'return=representation', ...fpHdr(a) }, body: JSON.stringify({ key: 'karte_pin', value, updated_at: new Date(now()).toISOString() }) }); return true; }
    catch (x) { if (x.code === 'conflict') return false; throw x; }
  }
  function pinGuard(a) {
    const k = String(a.emp || a.role), t = now(), list = (fails.get(k) || []).filter(x => t - x < 10 * 60000);
    fails.set(k, list);
    if (list.length >= 5) throw err('locked', 429);
    return () => { list.push(t); fails.set(k, list); };
  }
  async function pinCheck(a, b) {
    if (levelOf(a) !== 'full') throw err('forbidden', 403);
    if (typeof b.pin !== 'string' || !PIN_RE.test(b.pin)) return { ok: false };
    const miss = pinGuard(a);
    const row = await pinRow();
    if (!(await pinMatches(row, b.pin))) { miss(); return { ok: false }; }
    fails.delete(String(a.emp || a.role));
    if (!row || !obj(row.value)) { try { await pinStore(b.pin, row, a.emp, a); } catch { /* 印に置き換えられなくても、合ったことは返す */ } }
    return { ok: true };
  }
  async function pinSet(a, b) {
    if (levelOf(a) !== 'full') throw err('forbidden', 403);
    if (typeof b.pin !== 'string' || !PIN_RE.test(b.pin) || typeof b.cur !== 'string' || !PIN_RE.test(b.cur)) throw bad();
    const miss = pinGuard(a);
    const row = await pinRow();
    if (!(await pinMatches(row, b.cur))) { miss(); return { ok: false, why: 'cur' }; }
    fails.delete(String(a.emp || a.role));
    if (!(await pinStore(b.pin, row, a.emp, a))) throw err('conflict', 409);
    return { ok: true };
  }

  // ================================================================ v1142：採用（応募者・不採用ログ）とお悩み相談室（docs/SECURE_HR_V1142_JA.md）
  // 見られる範囲はサーバーが決める（今の画面と同じ。Moto さん 11/04：不採用ログの全部は CEO・GM・経理、AM・店長は担当・自分の店の分だけ。
  // お悩み相談室は今のまま）。社員の表（役割・肩書き・店）と店の表（ブランド）は公開の鍵で書けるので、AM の担当の店は GM・CEO が確かめた写し、
  // G3 以上の店は確かめた写しと今の社員の表の重なり（work-requests の whoami が決めた a.am・a.stores）を使う。
  async function hrScope(a) {
    const sc = { all: false, ap: [], gh: [], mgr: false, name: typeof a.name === 'string' ? a.name.trim() : '', store: '' };
    // 何も見せない・本人の分も無い（名前を残さない）：退職・OS を止めた・社員がいない人。PIN の確かめは 60 秒覚えているので、
    // そのあいだに退職にしても、ここで今の社員の表を見て止める（Codex #136 6736973993 の P2-1：前は名前が残り、本人の相談を読み書きできた）
    const none = { ...sc, name: '' };
    const out = e => { const d = obj(e && e.data) || {}; return String((e && e.status) || '') === '退職' || String(d.status || '') === '退職' || String(d.osDisabled) === 'true'; };
    if (HR_ALL.includes(a.role)) {
      if (a.emp) {   // 社員と結ばれている CEO・GM・経理も、今の社員の表で退職・OS 停止なら止める（メールのログインは emailActor が止める。PIN は 60 秒のあいだ）
        const es = await rest('employees?id=eq.' + encodeURIComponent(a.emp) + '&select=id,status,data');
        // 社員の行が無くなった（消した）人も止める（Codex #136 6738169923 の P2-1：前は行が無いと「退職でない」になり、PIN を覚えている 60 秒のあいだ全部が見えた）。
        // 社員と結ばれていないメールのログイン（a.emp が空）は今までどおり
        const e0 = Array.isArray(es) ? es[0] : null;
        if (!e0 || out(e0)) return none;
      }
      return { ...sc, all: true, mgr: true, name: sc.name || HR_LABEL[a.role] };   // 社員と結ばれていないメールのログインも（担当の名前）
    }
    if (!a.emp) return none;
    const [es, st] = await Promise.all([
      rest('employees?id=eq.' + encodeURIComponent(a.emp) + '&select=id,name,role,title,store,status,data'),
      rest('stores?select=id,name,brand,data&limit=1000'),
    ]);
    const e = Array.isArray(es) ? es[0] : null;
    if (!e) return none;
    const d = obj(e.data) || {};
    if (out(e)) return none;
    const rr = String(e.role || d.role || ''), title = String(e.title || d.title || '');
    const home = String(e.store || d.store || '');
    sc.store = home;
    if (!sc.name && typeof e.name === 'string') sc.name = e.name.trim();
    if (a.role !== 'am' && a.role !== 'staff') return sc;                        // 事務Crew：応募者・不採用ログは見ない（今の画面と同じ）。相談は自分の分だけ
    const S = (Array.isArray(st) ? st : []).filter(s => s && s.id != null);
    const labels = (ids, withName) => {
      const out = [];
      for (const s of S) if (ids.includes(String(s.id))) {
        const sd = obj(s.data) || {};   // 列が空なら中身（data）の値（アプリは同じものを両方に書く）
        const brand = typeof s.brand === 'string' && s.brand.trim() ? s.brand : sd.brand, name = typeof s.name === 'string' && s.name.trim() ? s.name : sd.name;
        if (typeof brand === 'string' && brand.trim()) out.push(brand.trim());
        if (withName && typeof name === 'string' && name.trim()) out.push(name.trim());
      }
      return [...new Set(out)];
    };
    // 自分の店（配属の店）：AM は whoami の店（確かめた写しとの重なり）の中にあるとき。ほかの人は GM・CEO が確かめた写し（G2 以上）の店の中にもあるときだけ
    //（社員の表の役割・店は公開の鍵で書けるので：v1147・Codex #141 6781928056 の P2-1 と同じ。写しの無い人は自分の相談だけ）
    const PS = a.role === 'am' ? a.stores : await protStores(a);
    const own = PS.includes(home) ? [home] : [];
    // G4・店長（Store Manager＝G4）の範囲は、GM・CEO が確かめた写しのある人だけ（社員の表の役割・肩書きは公開の鍵で書けるので、
    // 確かめた写しの無い人のグレードは whoami が 3 までにする。独立レビュー 7e3f878 P2-3）。確かめがまだの AM・G4 は G3 と同じ（配属の店）
    const g4ok = a.confirmed === true && Number(a.grade) >= 4;
    if (a.role === 'am') { sc.ap = [...labels(a.am, false), HR_UNSORTED]; sc.gh = [...a.am]; sc.mgr = true; }
    else if ((rr === 'g4' || rr === 'am') && g4ok) { sc.ap = [...labels(own, false), HR_UNSORTED]; sc.gh = own; sc.mgr = true; }   // アプリ：G4 は AM 扱い（担当＝配属の店）
    else if (rr === 'g4' || rr === 'am' || rr === 'sl' || rr === 'g2') {        // アプリ：G2 は SL 扱い。店長（SL・Store Manager）は相談も
      sc.ap = labels(own, true);
      if (rr === 'sl' && title === 'Store Manager' && g4ok) { sc.gh = own; sc.mgr = true; }
    }
    return sc;
  }
  const hrApIn = (sc, r) => sc.all || sc.ap.includes(String((r && r.store) || '').trim());
  const hrGhMgr = (sc, p) => sc.all || (sc.mgr && sc.gh.includes(String((p && p.store) || '')));
  const hrOwn = (sc, p) => !!sc.name && !!p && typeof p.author === 'string' && p.author.trim() === sc.name;
  function hrProject(key, value, sc, log) {
    const list = Array.isArray(value) ? value.filter(x => obj(x)) : [];
    if (key === 'applicants') {
      return list.filter(r => hrApIn(sc, r)).map(r => {
        const x = { ...r };
        delete x._prior;
        if (AP_ACTIVE.includes(x.status)) { const m = hrMatches(x, log); if (m.length) x._prior = m.slice(-5).map(hrPrior); }
        return x;
      });
    }
    if (key === 'reject_log') return list.filter(r => hrApIn(sc, r));
    return list.filter(p => hrGhMgr(sc, p) || hrOwn(sc, p));                       // growthhub
  }
  const hrLevel = (key, sc) => (sc.all ? 'all' : key === 'growthhub' ? 'scoped' : (sc.ap.length ? 'scoped' : 'none'));
  async function hrRow(key) {
    const rows = await rest('app_state?select=key,value,updated_at&key=eq.' + encodeURIComponent(key));
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }
  async function hrView(key, sc) {
    const [row, lg] = await Promise.all([hrRow(key), key === 'applicants' ? hrRow('reject_log') : Promise.resolve(null)]);
    const log = lg && Array.isArray(lg.value) ? lg.value.filter(x => obj(x)) : [];
    return { exists: !!row, value: hrProject(key, row ? row.value : null, sc, log), updated_at: row ? row.updated_at : null, level: hrLevel(key, sc) };
  }
  // 読んで・直して・読んだ行が変わっていないときだけ書く（変わっていれば読み直してやり直す。5 回まで）。fn が undefined を返せば書かない
  async function hrRmw(key, fn, a) {
    for (let i = 0; i < 5; i++) {
      const row = await hrRow(key);
      if (row && row.value != null && !Array.isArray(row.value)) throw err('db', 500);   // 配列でない行（形が違う）：空とみなして上書きしない
      const cur = row && Array.isArray(row.value) ? row.value : [];
      const next = fn(cur.slice());
      if (next === undefined) return false;
      if (JSON.stringify(next).length > 8000000) throw bad();
      try { await writeRow(key, next, row ? { exists: true, updated_at: row.updated_at } : { exists: false }, a); return true; }
      catch (x) { if (x.code !== 'conflict') throw x; }
    }
    throw err('conflict', 409);
  }
  async function hrGet(a, b) {
    if (!hrIsKey(b.key)) throw bad();
    return hrView(b.key, await hrScope(a));
  }
  // 応募の入力の「前に不採用」の確かめ：全店の不採用ログから、当たった分だけ（Moto さん 11/04）。応募者を足せる人だけ
  async function hrMatch(a, b) {
    const sc = await hrScope(a);
    if (!sc.all && !sc.ap.length) throw err('forbidden', 403);
    const probe = { name: hrStr(b.name, 120), phone: hrStr(b.phone, 60), email: hrStr(b.email, 200) };
    const lg = await hrRow('reject_log');
    return { matches: hrMatches(probe, lg && Array.isArray(lg.value) ? lg.value.filter(x => obj(x)) : []).slice(-5).map(hrPrior) };
  }
  async function hrOp(a, b) {
    const key = b.key, op = b.op;
    if (!hrIsKey(key) || key === 'reject_log' || typeof op !== 'string') throw bad();
    const sc = await hrScope(a);
    if (key === 'applicants') {
      if (op === 'put') {
        const rec = hrApClean(b.rec);
        if (!rec) throw bad();
        const base = b.create === true ? null : hrApClean(b.base);                 // 直すときは、端末が読んだときの記録が要る
        if (b.create !== true && (!base || base.id !== rec.id)) throw bad();
        // 足す・直すのは、応募者を見られる人（今の画面で一覧が出る人）だけ。応募店舗は今までどおりどの店でも選べる（見られない店にすると一覧から消える）
        if (!sc.all && !sc.ap.length) throw err('forbidden', 403);
        let created = false;
        await hrRmw('applicants', cur => {
          const i = cur.findIndex(r => obj(r) && String(r.id) === rec.id);
          if (i >= 0) {
            if (b.create === true) throw err('conflict', 409);                     // 新しく足すつもりが同じ ID：上書きしない（どの店の人かも言わない）
            if (!hrApIn(sc, cur[i])) throw err('forbidden', 403);                 // 見られない店の応募者は書き換えない
            // 端末が読んだときの記録（base）と比べて、この端末が変えた欄だけを今の記録に重ねる。同じ欄をほかの端末も変えていたら 409
            // （古い写しで、ほかの人が変えた状態・Onboarding の印を戻さない。独立レビュー 7e3f878 P2-2）
            const cur0 = hrApStrip(cur[i]), next = { ...cur0 };
            for (const k of new Set([...Object.keys(base), ...Object.keys(rec)])) {
              if (canon(base[k]) === canon(rec[k])) continue;
              if (canon(cur0[k]) !== canon(base[k]) && canon(cur0[k]) !== canon(rec[k])) throw err('conflict', 409);
              if (rec[k] === undefined) delete next[k]; else next[k] = rec[k];
            }
            const merged = hrApClean(next);
            if (!merged) throw bad();
            if (canon(cur[i]) === canon(merged)) return undefined;
            cur[i] = merged;
          } else {
            if (b.create !== true) throw err('gone', 410);                        // 直そうとした応募者がもう無い（ほかの端末で不採用にした など）
            cur.push(rec); created = true;
          }
          return cur;
        }, a);
        return { ...(await hrView('applicants', sc)), created };
      }
      if (op === 'reject') {
        const id = typeof b.id === 'string' && HR_ID_RE.test(b.id) ? b.id : null;
        if (!id) throw bad();
        const why = { rejectDate: hrStr(b.rejectDate, 40), reason: hrStr(b.reason, 300), memo: hrStr(b.memo, 2000), by: hrStr(b.by, 80) || sc.name };
        // 不採用ログに写す → 応募者の一覧から外す。外すのは、ログに写したときの記録のまま（ほかの端末が直していない）ときだけ。
        // 直されていたら、今の記録をログに写し直してからもう一度（5 回まで）。前は写したあとに直された電話番号などが消えた（Codex #136 6736973993 の P2-2）。
        // ログの記録は同じ応募者に 1 つ（やり直しても 2 つにならない）。理由・日付・メモは最初の不採用のまま、応募者から写した欄だけ今の記録に
        // 読む順：不採用ログ → 応募者。ログは「先に読んだログの行のまま」のときだけ書く（変わっていれば読み直す）。
        // こうすると、ログにもうある記録は、こちらが応募者を読むより前に読んだ応募者から写したもの＝こちらの写しのほうが新しい（か同じ）。
        // 古い不採用の処理が、あとから完了した新しいログを古い電話番号などに戻すことはない（Codex #136 6738169923 の P2-2：
        // 前は応募者を先に読み、そのあいだに直し＋ほかの不採用が完了すると、古い写しでログを上書きして成功にしていた）。
        let done = false;
        for (let t = 0; t < 8 && !done; t++) {
          const lg = await hrRow('reject_log');
          if (lg && lg.value != null && !Array.isArray(lg.value)) throw err('db', 500);   // 配列でない行（形が違う）：上書きしない
          const logs = lg && Array.isArray(lg.value) ? lg.value : [];
          const row = await hrRow('applicants');
          const ap = (row && Array.isArray(row.value) ? row.value : []).find(r => obj(r) && String(r.id) === id) || null;
          if (!ap) {
            // 応募者がもう無い：ほかの端末が不採用を終えた（ログを読んだあとに終わったこともあるので、ログを読み直す）
            const lg2 = await hrRow('reject_log');
            const was = (lg2 && Array.isArray(lg2.value) ? lg2.value : []).find(r => obj(r) && r.aid === id);
            if (!was) throw err('gone', 410);
            if (!hrApIn(sc, was)) throw err('forbidden', 403);
            done = true; break;
          }
          if (!hrApIn(sc, ap)) throw err('forbidden', 403);
          const copy = { aid: id, name: hrStr(ap.name, 200), phone: hrStr(ap.phone, 60), email: hrStr(ap.email, 200), store: hrStr(ap.store, 80), applyDate: hrStr(ap.date, 40), resumeName: hrStr(ap.resumeName, 200) };
          const entry = { ...copy, ...why };
          if (!entry.reason || !entry.rejectDate) throw bad();
          const cur = logs.slice();
          const i = cur.findIndex(r => obj(r) && r.aid === id);
          let next = null;
          if (i < 0) next = cur.concat([entry]);
          else { const e1 = { ...cur[i], ...copy }; if (canon(e1) !== canon(cur[i])) { cur[i] = e1; next = cur; } }
          if (next) {
            if (JSON.stringify(next).length > 8000000) throw bad();
            try { await writeRow('reject_log', next, lg ? { exists: true, updated_at: lg.updated_at } : { exists: false }, a); }
            catch (x) { if (x.code !== 'conflict') throw x; continue; }   // 読んだあとにログが変わった：はじめから読み直す
          }
          let moved = false;
          await hrRmw('applicants', cur => {
            const i = cur.findIndex(r => obj(r) && String(r.id) === id);
            if (i < 0) return undefined;
            if (!hrApIn(sc, cur[i])) throw err('forbidden', 403);
            if (canon(cur[i]) !== canon(ap)) { moved = true; return undefined; }   // ログに写したあとに直された：写し直してから
            cur.splice(i, 1); return cur;
          }, a);
          if (!moved) done = true;
        }
        if (!done) throw err('conflict', 409);
        const [v1, v2] = await Promise.all([hrView('applicants', sc), hrView('reject_log', sc)]);
        return { ...v1, reject_log: v2 };
      }
      throw bad();
    }
    // growthhub
    if (op === 'post') {
      const title = hrStr(b.title, 200), body = hrStr(b.body, 5000);
      if (!title || !body || !sc.name) throw err(sc.name ? 'bad_value' : 'forbidden', sc.name ? 400 : 403);
      const cid = typeof b.cid === 'string' && HR_CID_RE.test(b.cid) ? b.cid : '';   // 同じ送信を 2 回押しても 1 つ（答えが届かなかったとき）
      let id = '';
      await hrRmw('growthhub', cur => {
        const same = cid ? cur.find(p => obj(p) && p.cid === cid && p.author === sc.name) : null;
        if (same) { id = String(same.id); return undefined; }
        let n = now();
        const ids = new Set(cur.map(p => obj(p) && String(p.id)));
        while (ids.has('gh' + n)) n++;
        id = 'gh' + n;
        return cur.concat([{ id, title, body, author: sc.name, store: sc.store, date: hrStr(b.date, 40), status: '未対応', replies: [], ...(cid ? { cid } : {}) }]);
      }, a);
      return { ...(await hrView('growthhub', sc)), id };
    }
    const id = typeof b.id === 'string' && HR_ID_RE.test(b.id) ? b.id : null;
    if (!id) throw bad();
    if (!['reply', 'status', 'assign'].includes(op)) throw bad();
    let mgrOut = false;
    await hrRmw('growthhub', cur => {
      const p = cur.find(x => obj(x) && String(x.id) === id);
      if (!p) throw err('gone', 410);
      const mgr = hrGhMgr(sc, p), mine = hrOwn(sc, p);
      if (op === 'reply') {
        if (!mgr && !mine) throw err('forbidden', 403);
        const text = hrStr(b.text, 5000);
        if (!text) throw bad();
        mgrOut = mgr;
        const cid = typeof b.cid === 'string' && HR_CID_RE.test(b.cid) ? b.cid : '';
        if (cid && Array.isArray(p.replies) && p.replies.some(r => obj(r) && r.cid === cid)) return undefined;   // 同じ返信をもう一度（答えが届かなかった）
        p.replies = (Array.isArray(p.replies) ? p.replies : []).concat([{ author: mgr ? (hrStr(b.author, 60) || sc.name || '管理者') : sc.name, byMgr: mgr, text, date: hrStr(b.date, 40), ...(cid ? { cid } : {}) }]);
        if (mgr && (p.status || '未対応') === '未対応') p.status = '対応中';
        return cur;
      }
      if (!mgr) throw err('forbidden', 403);
      if (op === 'status') {
        if (!['未対応', '対応中', '解決'].includes(b.status)) throw bad();
        if (p.status === b.status) return undefined;
        p.status = b.status; return cur;
      }
      if (b.off === true) { if (!p.assignee) return undefined; p.assignee = ''; return cur; }
      if (!sc.name) throw err('forbidden', 403);
      p.assignee = sc.name; p.assignedAt = hrStr(b.at, 40);
      if ((p.status || '未対応') === '未対応') p.status = '対応中';
      return cur;
    }, a);
    return { ...(await hrView('growthhub', sc)), mgr: mgrOut };
  }

  // ---- v1144：従業員の個人の欄（生年月日・カードの下 4 桁・保険の加入・保険料）
  // 見られる範囲。lv：full（5 つ）／hr（保険料を除く 4 つ）／flag（生年月日があるかだけ）／none。ok(e)：その社員の行が範囲か。
  // newOk：社員の表にまだ無い人（今登録した人）にも書ける（CEO・GM・経理）。amt：保険料を見る・直す（GM・CEO）
  async function piiScope(a) {
    const none = { lv: 'none', ok: () => false, newOk: false, amt: false };
    let me = null;
    if (a.emp) {   // 社員と結ばれた人：行が無い・退職・OS を止めた人は何も（PIN の確かめは 60 秒覚えているので、今の社員の表で見る。hrScope と同じ）
      const es = await rest('employees?id=eq.' + encodeURIComponent(a.emp) + '&select=id,role,title,store,status,data');
      me = Array.isArray(es) ? es[0] || null : null;
      if (!me || empOut(me)) return none;
    }
    // all：全員が範囲（見られる人の一覧 ids を返さない）
    if (a.role === 'ceo' || a.role === 'gm') return { lv: 'full', ok: () => true, all: true, newOk: true, amt: true };
    if (a.role === 'office') return { lv: 'hr', ok: () => true, all: true, newOk: true, amt: false };
    if (a.role === 'office_crew') return { lv: 'flag', ok: () => true, all: true, newOk: false, amt: false };
    if (!me) return none;
    if (a.role === 'am') {   // 担当の店（応援も）と全店（ALL）の人（v1197 と同じ）
      // v1207 の一覧（アプリの従業員マスター）には本部（OFFICE）の人も全部の AM に出すが、個人の欄はこの範囲のまま（Moto さん 11/23「C」：
      // 本部の人の生年月日・カード・保険は、応援が担当の店でなければ AM に出さない・直させない）。アプリは pii_get の ids でその人の欄を止める
      const S = [...new Set([...a.am, ...a.stores])];
      const ok = e => {
        const d = obj(e && e.data) || {};
        const st = String((d.store != null && d.store !== '') ? d.store : ((e && e.store) || ''));
        const sup = Array.isArray(d.support) ? d.support : (Array.isArray(e && e.support) ? e.support : []);
        return st === 'ALL' || S.includes(st) || sup.some(x => S.includes(String(x)));
      };
      return { lv: 'hr', ok, all: false, newOk: false, amt: false };
    }
    // Head Chef（Corporate Chef も）：全員（v950 から従業員マスターで全店の人を見る）。今の社員の表と、GM・CEO が確かめた写し（wr_people.chef）の
    // 両方で Head Chef のときだけ（Codex #138 P1-1：確かめた店長が自分の肩書きを Head Chef に書き換えるだけでは広げない）
    if (a.role === 'staff' && a.grade >= 4 && liveChef(me) && await confChef(a)) return { lv: 'hr', ok: () => true, all: true, newOk: false, amt: false };
    return none;
  }
  async function piiLoad() {
    const [row, emps] = await Promise.all([hrRow(PII_KEY), rest('employees?select=id,name,role,title,store,support,status,data&limit=5000')]);
    if (row && row.value != null && !obj(row.value)) throw err('db', 500);   // オブジェクトでない行（形が違う）：読まない・上書きしない
    return { row, map: row ? obj(row.value) || {} : {}, emps: (Array.isArray(emps) ? emps : []).filter(e => e && e.id != null) };
  }
  // その人の欄：emp_pii にあればそれ（書いたときに全部の欄を持たせる）。無ければ従業員の表の値（SQL 20261113090000 の前）
  function piiOf(map, id, e) {
    const en = obj(map[id]);
    const src = en || obj(e && e.data) || {};
    const o = {};
    for (const k of PII_FIELDS) if (Object.prototype.hasOwnProperty.call(src, k)) o[k] = piiOut(src[k]);
    return o;
  }
  function piiProject(f, lv) {
    if (lv === 'flag') return piiCmp('dob', f.dob) !== '' ? { _dobSet: true } : null;
    const ks = lv === 'full' ? PII_FIELDS : PII_HR;
    const o = {};
    let n = 0;
    for (const k of ks) if (Object.prototype.hasOwnProperty.call(f, k)) { o[k] = f[k]; n++; }
    return n ? o : null;
  }
  async function piiGet(a) {
    const sc = await piiScope(a);
    if (sc.lv === 'none') return { level: 'none', data: {}, updated_at: null };
    const { row, map, emps } = await piiLoad();
    const data = {}, seen = new Set(), ids = [];
    for (const e of emps) {
      const id = String(e.id);
      seen.add(id);
      if (!sc.ok(e)) continue;
      ids.push(id);
      const p = piiProject(piiOf(map, id, e), sc.lv);
      if (p) data[id] = p;
    }
    // 社員の表にまだ無い人（登録した端末がまだ送れていない）：書ける人（CEO・GM・経理）にだけ
    if (sc.newOk) for (const id of Object.keys(map)) if (!seen.has(id) && PII_ID_RE.test(id) && obj(map[id])) { const p = piiProject(piiOf(map, id, null), sc.lv); if (p) data[id] = p; }
    const out = { level: sc.lv, data, updated_at: row ? row.updated_at : null };
    // v1207：全員ではない人（AM）には、見られる人の社員 ID も返す。アプリはここに無い人（本部の人など）の個人の欄を止める（空の欄を直せると見せない）
    if (!sc.all) out.ids = ids;
    return out;
  }
  // 1 人の欄を直す。base＝画面を開いたときの値。サーバーの今の値が base と違い、送った値とも違う欄があれば 409（ほかの端末が同じ欄を直した）。
  // 読んだ行が変わっていないときだけ書く（5 回まで）。書くとき、その人の欄を全部 emp_pii に持たせる（従業員の表の値も写す）
  async function piiOp(a, b) {
    const id = b.id;
    if (typeof id !== 'string' || !PII_ID_RE.test(id)) throw bad();
    const set = obj(b.set), base = obj(b.base) || {};
    if (!set) throw bad();
    const ks = Object.keys(set);
    if (!ks.length || ks.some(k => !PII_FIELDS.includes(k))) throw bad();
    const val = {};
    for (const k of ks) { const v = piiValid(k, set[k]); if (v === undefined) throw bad(); val[k] = v; }
    const sc = await piiScope(a);
    if (sc.lv !== 'full' && sc.lv !== 'hr') throw err('forbidden', 403);
    if (ks.includes('insuranceAmt') && !sc.amt) throw err('forbidden', 403);
    const who = typeof a.name === 'string' && a.name.trim() ? a.name.trim().slice(0, 120) : (HR_LABEL[a.role] || a.role);
    for (let t = 0; t < 5; t++) {
      const { row, map, emps } = await piiLoad();
      const e = emps.find(x => String(x.id) === id) || null;
      if (e) { if (!sc.ok(e)) throw err('forbidden', 403); }
      else if (!sc.newOk) throw err('not_found', 404);   // 社員の表にまだ無い人：社員の行が届いてから（アプリはもう一度送る）
      const cur = piiOf(map, id, e);
      let changed = false;
      for (const k of ks) {
        const c = canon(piiCmp(k, cur[k]));
        if (c === canon(piiCmp(k, val[k]))) continue;
        if (c !== canon(piiCmp(k, base[k]))) throw err('conflict', 409);
        changed = true;
      }
      if (!changed) return { same: true, entry: piiProject(cur, sc.lv) || {}, level: sc.lv, by: a.role };
      const next = { ...cur, ...val, _at: new Date(now()).toISOString(), _by: who };
      const value = { ...map, [id]: next };
      if (JSON.stringify(value).length > 2000000) throw bad();
      try { await writeRow(PII_KEY, value, row ? { exists: true, updated_at: row.updated_at } : { exists: false }, a); }
      catch (x) { if (x.code !== 'conflict') throw x; continue; }   // 読んだあとに行が変わった：読み直して比べ直す
      return { same: false, entry: piiProject(next, sc.lv) || {}, level: sc.lv, by: a.role };
    }
    throw err('conflict', 409);
  }
  // カードの下 4 桁の照合：レシート管理を使える人（CEO・GM・経理・事務Crew・AM・G3 以上）。在籍の G2 以上の人（アプリの empsByCardLast4 と同じ）の ID と名前だけ。
  // 全部の 4 桁を当てて調べられないように、10 分で 200 件まで（関数の 1 つの実行環境の中で数える）
  const cardHits = new Map();
  async function cardMatch(a, b) {
    if (!(['ceo', 'gm', 'office', 'office_crew', 'am'].includes(a.role) || (a.role === 'staff' && a.grade >= 3))) throw err('forbidden', 403);
    const list = Array.isArray(b.last4s) ? b.last4s : [b.last4];
    if (!list.length || list.length > 20 || list.some(x => typeof x !== 'string' || !/^\d{4}$/.test(x))) throw bad();
    if (a.emp) {
      const es = await rest('employees?id=eq.' + encodeURIComponent(a.emp) + '&select=id,status,data');
      const me = Array.isArray(es) ? es[0] || null : null;
      if (!me || empOut(me)) throw err('forbidden', 403);
    }
    const hk = a.emp ? 'e:' + a.emp : 'r:' + a.role + ':' + a.via;
    const t0 = now(), hits = (cardHits.get(hk) || []).filter(x => t0 - x < 600000);
    if (hits.length + list.length > 200) throw err('locked', 429);
    for (let i = 0; i < list.length; i++) hits.push(t0);
    cardHits.set(hk, hits);
    if (cardHits.size > 500) for (const [k, v] of cardHits) if (!v.some(x => t0 - x < 600000)) cardHits.delete(k);
    const { map, emps } = await piiLoad();
    const out = {};
    for (const l4 of list) out[l4] = [];
    for (const e of emps) {
      const d = obj(e.data) || {}, id = String(e.id);
      const st = String(d.status != null ? d.status : (e.status || ''));
      if (st && st !== '在籍') continue;
      const g = Number(String(appGrade(String(d.title || e.title || ''), String(d.role || e.role || ''))).replace('G', '')) || 0;
      if (g < 2) continue;
      const cards = String(piiOf(map, id, e).cardLast4 || '').split(',').map(x => x.trim());
      for (const l4 of Object.keys(out)) if (cards.includes(l4)) out[l4].push({ id, name: String(d.name || e.name || '').slice(0, 120) });
    }
    return { matches: out };
  }
  // 店ごとの保険料の合計（月額）：アプリの storeInsuranceMonthly と同じ（配属の店・退職でない人）。だれにでも（ログイン不要）
  async function insTotals() {
    const { map, emps } = await piiLoad();
    const totals = {};
    for (const e of emps) {
      const d = obj(e.data) || {}, id = String(e.id);
      const st = String(d.store != null ? d.store : (e.store || ''));
      const status = String(d.status != null ? d.status : (e.status || ''));
      if (!st || status === '退職') continue;
      const f = piiOf(map, id, e);
      const amt = f.insuranceAmt != null ? (Number(f.insuranceAmt) || 0) : 0;
      if (!amt) continue;
      totals[st] = (totals[st] || 0) + amt;
    }
    return { totals };
  }

  // ================================================================ v1152：通知
  // 宛先を決める人の形（画面の curRole・curStore・応援・担当の店に当たるもの）。60 秒覚える（通知は 1 分ごとに読むので）
  const ntCtxCache = new Map();
  // 名前を持つ人（社員の表の名前・GM・CEO が確かめた写しの名前。退職の人も）。60 秒覚える（1 分ごとの読みで毎回読まない）。
  // 個人あての通知（toUser）と出した人（by）は名前で持っているので、その名前を持つのが本人だけのときだけ返す（v1140 の Career Score と同じ考え。
  // Codex #146 6845284151：前は名前だけで決め、同じ名前の別の人（別の店）にも同じ個人あての通知を返した）
  let ntNames = null;
  async function ntNameHolders() {
    if (ntNames && ntNames.exp > now()) return ntNames.m;
    // どちらかが読めない：名前を持つ人が分からないので、nt 全体を失敗にする（Codex #146 a78b401 P2：前は確かめた写しが読めないと社員の表の名前だけで決め、
    // 写しにだけある同じ名前の人がいても個人あての通知を返し、印も付けられた）。端末は前の写しのまま
    const [emps, wrp] = await Promise.all([rest('employees?select=id,name&limit=5000'), rest('wr_people?select=emp_id,name&limit=2000')]);
    const m = new Map();
    const hold = (n, id) => { const k = typeof n === 'string' ? n.trim() : ''; if (!k) return; if (!m.has(k)) m.set(k, new Set()); m.get(k).add(id); };
    for (const e of (Array.isArray(emps) ? emps : [])) if (e && e.id != null) hold(e.name, String(e.id));
    for (const w of (Array.isArray(wrp) ? wrp : [])) if (w && w.emp_id != null) hold(w.name, String(w.emp_id));
    ntNames = { m, exp: now() + 60000 };
    return m;
  }
  async function ntCtx(a) {
    const c0 = await ntCtx0(a);
    const name = (c0.name || '').trim();
    if (!name) return { ...c0, nameOk: false };
    const hs = (await ntNameHolders()).get(name);   // 社員の表・確かめた写しが読めない：nt 全体を失敗にする（アプリは端末の写しのまま。名前あての通知を黙って消さない）
    const emp = typeof a.emp === 'string' ? a.emp : '';
    return { ...c0, nameOk: emp ? (!hs || [...hs].every(x => x === emp)) : !hs };   // 社員と結ばれていない人（GM・CEO）：その名前の社員がいないときだけ
  }
  async function ntCtx0(a) {
    const name = typeof a.name === 'string' ? a.name : '';
    if (NT_ALL_ROLES.includes(a.role)) return { name, role: a.role, all: true, stores: new Set(), sm: false };
    if (a.role === 'am') return { name, role: 'am', all: false, stores: new Set([...arr(a.stores), ...arr(a.am)]), sm: false };   // 確かめた AM（whoami）：担当の店と自分の店
    if (a.role !== 'staff' || typeof a.emp !== 'string' || !a.emp) return { name, role: '', all: false, stores: new Set(), sm: false };
    const ck = a.emp + '|' + name + '|' + arr(a.stores).join(',') + '|' + (a.confirmed === true ? 1 : 0) + '|' + a.grade;
    const hit = ntCtxCache.get(ck);
    if (hit && hit.exp > now()) return hit.c;
    let e = null, w = null;
    try { const r = await rest('employees?id=eq.' + encodeURIComponent(a.emp) + '&select=role,title,data'); e = Array.isArray(r) && r.length === 1 ? r[0] : null; } catch { e = null; }
    if (a.confirmed === true) {
      try { const r = await rest('wr_people?emp_id=eq.' + encodeURIComponent(a.emp) + '&select=grade,stores,chef'); w = Array.isArray(r) && r.length === 1 && obj(r[0]) ? r[0] : null; } catch { w = null; }   // 列が無い（SQL の前）・読めない：確かめた写しが無いのと同じ（狭いほう）
    }
    const d = obj(e && e.data) || {};
    const tr = String((e && e.role) || d.role || ''), title = String((e && e.title) || d.title || '').trim();
    const cg = w && Number.isInteger(w.grade) ? w.grade : 0;
    let role = 'crew', stores = arr(a.stores);   // 確かめがまだの人・G1：crew あての通知だけ（自分の店。whoami の店＝今の社員の表）
    const need = NT_STAFF_NEED[tr];
    if (need && cg >= need && Number(a.grade) >= need && (tr !== 'chef' || w.chef === true)) {
      role = NT_ROLE_ALIAS[tr] || tr;
      const ws = arr(w.stores);
      stores = arr(a.stores).filter(s => ws.includes(s));   // 役割の通知の店：確かめた写しと今の社員の表の重なり（v1147 の protStores と同じ）
    }
    const c = { name, role, all: false, stores: new Set(stores), sm: role === 'sl' && title === 'Store Manager' };
    if (ntCtxCache.size > 500) ntCtxCache.clear();
    ntCtxCache.set(ck, { c, exp: now() + 60000 });
    return c;
  }
  // ログインを確かめられない端末から足す数（この関数の 1 つの実行環境の中で 10 分に 300 件まで。たくさん足して本物の通知を押し出さないように）
  let ntAnonHits = [];
  // nt：{ add:[通知…], read:[id…], ack:[id…] }。a が null＝ログインを確かめられない端末（足すだけ）
  async function ntOp(a, b) {
    const L = (v, max) => { if (v === undefined || v === null) return []; if (!Array.isArray(v) || v.length > max) throw bad(); return v; };
    const add = L(b.add, NT_ADD_MAX), read = L(b.read, NT_MARK_MAX), ack = L(b.ack, NT_MARK_MAX);
    if ([...read, ...ack].some(x => typeof x !== 'string' || !NT_ID_RE.test(x))) throw bad();
    const t0 = now();
    if (!a) {
      ntAnonHits = ntAnonHits.filter(x => t0 - x < 600000);
      if (ntAnonHits.length + add.length > 300) throw err('locked', 429);
      for (let i = 0; i < add.length; i++) ntAnonHits.push(t0);
    }
    const items = add.map(x => ntClean(x, t0));
    const ids = add.map(x => (x && (typeof x.id === 'string' || typeof x.id === 'number')) ? String(x.id) : '').filter(x => x && x.length <= 100);
    const c = a ? await ntCtx(a) : null;
    const me = c ? c.name : '';
    for (let tries = 0; tries < 5; tries++) {
      const rows = await rest('app_state?key=eq.' + NT_KEY + '&select=key,value,updated_at');
      const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
      let list = row ? asVal(row.value) : [];
      if (!Array.isArray(list)) list = [];
      list = list.filter(n => n && typeof n === 'object' && !Array.isArray(n));
      const byId = new Map();
      for (const n of list) if (n.id != null) byId.set(String(n.id), n);
      let changed = false, bad0 = 0;
      for (const it0 of items) {
        if (!it0) { bad0++; continue; }
        if (byId.has(it0.id)) continue;   // もうある（送り直し・ほかの端末が出した）
        if (it0.by === NT_SYS && it0.refId && list.some(n => n.refId === it0.refId)) continue;   // 自動の知らせ：同じ refId はもう出した（端末は見えない分を確かめられない）
        const it = { ...it0 };
        if (a && me && it.by !== NT_SYS) it.by = me;   // 出した人は関数が確かめた人（自動の知らせはシステムのまま）
        if (!a) it._u = 1;                              // 出した人を確かめていない
        list.push(it); byId.set(it.id, it); changed = true;
      }
      if (me) {
        const mark = (id, f) => {
          const n = byId.get(id); if (!n || !ntVisible(n, c)) return;   // 見られない通知には印を付けない
          for (const k of f) { const v = Array.isArray(n[k]) ? n[k] : []; if (!v.includes(me)) { n[k] = [...v, me]; changed = true; } }
        };
        for (const id of new Set(read)) mark(id, ['readBy']);
        for (const id of new Set(ack)) mark(id, ['ackBy', 'readBy']);
      }
      if (changed) {
        list.sort((x, y) => String(x.at || '').localeCompare(String(y.at || '')));
        if (list.length > NT_MAX) list = list.slice(list.length - NT_MAX);
        try { await writeRow(NT_KEY, list, row ? { exists: true, updated_at: row.updated_at } : { exists: false }, a); }   // a が null：だれか分からない書き込み（変更の記録は「サーバー」）
        catch (x) { if (x.code === 'conflict') continue; throw x; }   // 読んだあとに行が変わった：読み直して重ね直す
      }
      const out = { done: ids, bad: bad0, level: c ? 'fn' : 'add' };
      if (c) out.items = list.filter(n => ntVisible(n, c));
      return out;
    }
    throw err('conflict', 409);
  }

  // ---- v1192：人件費の合計（店・月ごと）。見られるのは CEO・GM・経理（全店）と AM（担当の店と応援の店・ダッシュボードで全店を見る人は全店）。
  //   頼めない店は no に入れて返す（端末は今までどおり自分で数える）。社員と結ばれた人は今の社員の表で退職・OS 停止なら何も出さない
  async function ltGet(a, b) {
    const asks = ltAsks(b.asks);
    if (!asks) throw bad();
    const empOk = async () => {
      const es = await rest('employees?id=eq.' + encodeURIComponent(a.emp) + '&select=id,role,status,data');
      const e0 = Array.isArray(es) ? es[0] : null;
      return !!(e0 && !empOut(e0));
    };
    let all = false; const S = new Set();
    if (['ceo', 'gm', 'office'].includes(a.role)) {
      if (a.emp && !(await empOk())) throw err('forbidden', 403);
      all = true;
    } else if (a.role === 'am' && a.emp) {
      if (!(await empOk())) throw err('forbidden', 403);
      for (const x of [...a.am, ...a.stores]) if (typeof x === 'string' && x) S.add(x);
      // 全店で返すのは、GM・CEO だけが書ける写し（app_state の md_all_viewers_gm・上の LV_KEYS）で ON の人だけ。
      // app_settings の md_all_viewers（ダッシュボードの表示に使う・公開の鍵で書ける）は見ない（Codex 6986713362 の P2-1：AM の自分での書き足し）
      // 写しを信じるのは、SQL が公開の鍵の書き込みを止めているときだけ（rpc/md_all_viewers_gm_trusted が true。Codex 6989812896 の P2-1・P2-3）。
      // 関数が無い（SQL の前・戻す SQL のあと＝404）・false・読めないときは写しを見ずに担当の店だけ
      const [trusted, rows] = await Promise.all([
        rest('rpc/md_all_viewers_gm_trusted', { method: 'POST', body: '{}' }).then(x => x === true, () => false),
        rest('app_state?select=value&key=eq.' + LV_KEYS[0]),
      ]);
      const v = trusted && Array.isArray(rows) && rows[0] && obj(rows[0].value) ? rows[0].value[a.emp] : null;
      if (obj(v) && v.on === true && !v._deleted) all = true;
    } else throw err('forbidden', 403);
    const ok = asks.filter(x => all || S.has(x.s)), no = asks.filter(x => !(all || S.has(x.s))).map(x => x.s + '|' + x.m);
    const today = ltToday(b.to, now());
    if (!ok.length) return { r: {}, no, today, max: LT_MAX_ASKS };
    const data = await ltLoad(rest, ok, today);
    return { r: ltCompute(data, ok), no, today, max: LT_MAX_ASKS };
  }

  // ---- v1193：画面の表示（UI案95）。pv_get＝ログインした人の分だけ・pv_full／pv_save／pv_log＝GM・CEO だけ
  async function pvRead() {
    let rows;
    try { rows = await rest('pv_doc?id=eq.1&select=doc,ver,updated_at,by_name,by_role'); }
    catch (e) { if (e && e.status === 404) return { nosql: true }; throw e; }   // 表が無い（SQL の前）
    const r = Array.isArray(rows) && rows[0] ? rows[0] : null;
    if (!r) return { row: null };
    return { row: r, doc: pvCheck(r.doc) };
  }
  // v1243：今の評価の期間（ハワイの日付で始まっている期間のうち、いちばん新しい期間）。表が無い（SQL の前）・読めないときは null
  async function pvPeriod() {
    const d = new Date(now() - 10 * 3600000).toISOString().slice(0, 10);   // ハワイの今日
    const r = await rest('csq4_periods?starts=lte.' + d + '&select=period&order=starts.desc&limit=1');
    return Array.isArray(r) && r[0] ? String(r[0].period) : null;
  }
  // v1243：ログインした人の S の列（評価表が S Office／S Chef・役割が合うときだけ）。読めなければ null（今の列のまま）
  async function pvMyS(a) {
    if (!a.emp || !['office', 'office_crew', 'chef'].includes(a.role)) return null;
    try {
      const per = await pvPeriod();
      if (!per) return null;
      const r = await rest('csq4_assign?emp_id=eq.' + encodeURIComponent(a.emp) + '&period=eq.' + encodeURIComponent(per) + '&select=system,grade&limit=1');
      const x = Array.isArray(r) ? r[0] : null;
      return x ? pvSCol(a.role, x.system, x.grade) : null;
    } catch (e) { return null; }
  }
  // v1243：画面の表示の編集用。S Office／S Chef の評価表の人 → { 社員 ID: 'soN'|'scN' }（役割は社員の表の role で見る）
  async function pvSAsg() {
    try {
      const per = await pvPeriod();
      if (!per) return {};
      const r = await rest('csq4_assign?period=eq.' + encodeURIComponent(per) + '&system=in.(S_OFFICE,S_CHEF)&select=emp_id,system,grade&limit=5000');
      const ids = (Array.isArray(r) ? r : []).map(x => String(x.emp_id));
      const role = new Map();
      for (let i = 0; i < ids.length; i += 150) {
        const es = await rest('employees?id=' + encodeURIComponent(IN(ids.slice(i, i + 150))) + '&select=id,role');
        for (const e of (Array.isArray(es) ? es : [])) role.set(String(e.id), String(e.role || ''));
      }
      const o = {};
      for (const x of (Array.isArray(r) ? r : [])) { const c = pvSCol(role.get(String(x.emp_id)), x.system, x.grade); if (c) o[String(x.emp_id)] = c; }
      return o;
    } catch (e) { return {}; }
  }
  async function pvGet(a) {
    const x = await pvRead();
    if (x.nosql) return { pv: null, nosql: true };
    if (!x.row) return { pv: null };
    if (!x.doc) return { pv: null, broken: true };      // 形の合わない中身（SQL で手で直した など）：画面は今までの決まりで出す
    if (x.doc.off) return { pv: null, off: true, ver: x.row.ver };
    const scol = await pvMyS(a);   // v1243：S の列（中身にその列が無ければアプリは今の列のまま）
    return { pv: { ver: x.row.ver, at: x.row.updated_at, ...pvProject(x.doc, a.emp || ''), scol }, sfn: 1 };
  }
  // v1197（UI案96 の 6B）：店のタブレットの列だけ（ログインを確かめない・ins_totals と同じ）。店舗の PIN のタブレットはこの関数を自分で呼べない（ログインの印が無い）。
  // どの画面をどの列に出すかは秘密ではない（pv_get もログインした人に列を全部返す）。人の例外・指定スタッフ限定・記録・だれが保存したかは返さない
  async function pvTab() {
    const x = await pvRead();
    if (x.nosql) return { pv: null, nosql: true };
    if (!x.row) return { pv: null };
    if (!x.doc) return { pv: null, broken: true };
    if (x.doc.off) return { pv: null, off: true, ver: x.row.ver };
    return { pv: { ver: x.row.ver, at: x.row.updated_at, col: x.doc.cols.tab || {} } };
  }
  async function pvMgr(a) {
    if (levelOf(a) !== 'full') throw err('forbidden', 403);
    if (a.emp) {
      const es = await rest('employees?id=eq.' + encodeURIComponent(a.emp) + '&select=id,status,data');
      const e0 = Array.isArray(es) ? es[0] : null;
      if (!e0 || empOut(e0)) throw err('forbidden', 403);
    }
  }
  async function pvFull(a) {
    await pvMgr(a);
    const x = await pvRead();
    if (x.nosql) return { pv: null, nosql: true };
    // tabok:1＝店のタブレットの列（v1197）を受け取れる関数（アプリは無い答えのとき、その列を出さない・保存に入れない）
    // sok:1＝S の等級の列（v1243）を受け取れる関数。sasg＝S の列に当たる人（編集の人数・人の例外の列）
    const sasg = await pvSAsg();
    if (!x.row) return { pv: null, ver: 0, tabok: 1, sok: 1, sasg };
    return { pv: x.doc ? { ver: x.row.ver, at: x.row.updated_at, by_name: x.row.by_name || '', by_role: x.row.by_role || '', doc: x.doc } : null,
      ver: x.row.ver, broken: !x.doc, tabok: 1, sok: 1, sasg };
  }
  async function pvSave(a, b) {
    await pvMgr(a);
    const doc = pvCheck(b.doc);
    if (!doc) throw bad();
    if (!Number.isSafeInteger(b.expect) || b.expect < 0) throw bad();
    const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
    if (!reason || reason.length > 500) throw bad();
    const sm = b.summary === undefined ? [] : b.summary;
    if (!Array.isArray(sm) || sm.length > 300 || sm.some(t => typeof t !== 'string' || !t || t.length > 200)) throw bad();
    let r;
    try {
      r = await rest('rpc/pv_save', { method: 'POST', headers: fpHdr(a), body: JSON.stringify({ p_doc: doc, p_expect: b.expect, p_reason: reason, p_summary: sm,
        p_by_emp: a.emp || null, p_by_name: a.name || null, p_by_role: a.role || null }) });
    } catch (e) { if (e && e.status === 404) throw err('not_installed', 503); throw e; }
    if (!obj(r)) throw err('db', 500);
    if (r.conflict === true) throw err('conflict', 409);
    if (r.ok !== true || !Number.isSafeInteger(r.ver)) throw err('db', 500);
    return { ok: true, ver: r.ver, at: r.at || null, same: r.same === true };
  }
  async function pvLog(a, b) {
    await pvMgr(a);
    const C = 'id,at,ver,by_name,by_role,via,reason,summary';
    try {
      if (b.id !== undefined && b.id !== null) {
        if (!Number.isSafeInteger(b.id) || b.id < 1) throw bad();
        const rows = await rest('pv_log?id=eq.' + b.id + '&select=' + C + ',before,after');
        return { row: Array.isArray(rows) && rows[0] ? rows[0] : null };
      }
      let q = 'pv_log?select=' + C + '&order=id.desc&limit=20';
      if (b.before !== undefined && b.before !== null) { if (!Number.isSafeInteger(b.before) || b.before < 1) throw bad(); q += '&id=lt.' + b.before; }
      const rows = await rest(q);
      const list = Array.isArray(rows) ? rows : [];
      return { rows: list, more: list.length === 20 };
    } catch (e) { if (e && e.status === 404) return { rows: [], nosql: true }; throw e; }
  }

  // ---- v1195（UI案96 の段階 2 の ①）：所属の確認。aff_get＝ログインした人の行だけ・aff_full／aff_save＝GM・CEO だけ。
  // 表 aff_people（人ごとの所属の写し）と aff_log（記録）。従業員マスターの所属はアプリが今までの道で書く（ここでは書かない）。
  // 見え方が変わるのは、マスターと写しが同じときだけ（次の版 v1196 から。違えば狭いほう）。docs/UNIFIED_UI_V1191_JA.md の 18
  const AFF_ID = /^[A-Za-z0-9][A-Za-z0-9_+-]{0,31}$/;
  const affStoreOk = v => typeof v === 'string' && AFF_ID.test(v) && v.toUpperCase() !== 'ALL' && v.toUpperCase() !== 'OFFICE';
  async function affGet(a) {
    if (!a.emp) return { row: null };
    let rows;
    try { rows = await rest('aff_people?emp_id=eq.' + encodeURIComponent(a.emp) + '&select=aff,store,support,ver,updated_at'); }
    catch (e) { if (e && e.status === 404) return { row: null, nosql: true }; throw e; }
    const r = Array.isArray(rows) && rows[0] ? rows[0] : null;
    return { row: r ? { aff: r.aff, store: r.store || '', support: Array.isArray(r.support) ? r.support : [], ver: r.ver, at: r.updated_at } : null };
  }
  async function affFull(a) {
    await pvMgr(a);
    let rows, log;
    try {
      rows = await rest('aff_people?select=emp_id,aff,store,support,ver,updated_at,by_name,by_role&order=emp_id.asc&limit=5000');
      log = await rest('aff_log?select=id,at,emp_id,emp_name,ver,by_name,by_role,reason,before,after&order=id.desc&limit=100');
    } catch (e) { if (e && e.status === 404) return { rows: [], log: [], nosql: true }; throw e; }
    return { rows: Array.isArray(rows) ? rows : [], log: Array.isArray(log) ? log : [] };
  }
  async function affSave(a, b) {
    await pvMgr(a);
    const its = b.items;
    if (!Array.isArray(its) || its.length < 1 || its.length > 200) throw bad();
    const reason = b.reason === undefined || b.reason === null ? '' : (typeof b.reason === 'string' ? b.reason.trim() : null);
    if (reason === null || reason.length > 500) throw bad();
    const seen = new Set(), out = [];
    for (const x of its) {
      if (!obj(x)) throw bad();
      const emp = x.emp;
      if (typeof emp !== 'string' || !emp || emp.length > 64 || emp.charAt(0) === '_' || seen.has(emp)) throw bad();
      seen.add(emp);
      if (x.aff !== 'hq' && x.aff !== 'store') throw bad();
      const store = x.aff === 'hq' ? (x.store === undefined || x.store === null ? '' : x.store) : x.store;
      if (x.aff === 'hq' ? store !== '' : !affStoreOk(store)) throw bad();
      const sup = x.support === undefined || x.support === null ? [] : x.support;
      if (!Array.isArray(sup) || sup.length > 20 || sup.some(s => !affStoreOk(s) || s === store) || new Set(sup).size !== sup.length) throw bad();
      /* 版は SQL で integer（(it->>'expect')::integer）。範囲の外は 500 ではなく 400 で断る（Claude のルーティン 7002642425 の P3-2） */
      if (!Number.isSafeInteger(x.expect) || x.expect < 0 || x.expect > 2147483647) throw bad();
      out.push({ emp, aff: x.aff, store, support: sup, expect: x.expect });
    }
    // 人は在籍していること・店は店舗マスターにあること（端末の名簿が古くても、サーバーで確かめる）
    const es = await rest('employees?id=' + encodeURIComponent(IN([...seen])) + '&select=id,name,status,data');
    const em = new Map((Array.isArray(es) ? es : []).map(e => [String(e.id), e]));
    for (const x of out) { const e0 = em.get(x.emp); if (!e0 || empOut(e0)) throw err('not_found', 404); x.name = String((obj(e0.data) || {}).name || e0.name || '').slice(0, 120); }
    const st = await rest('stores?select=id');
    const S = new Set((Array.isArray(st) ? st : []).map(r => String(r.id)));
    for (const x of out) { if ((x.store && !S.has(x.store)) || x.support.some(s => !S.has(s))) throw bad(); }
    let r;
    try {
      r = await rest('rpc/aff_save', { method: 'POST', headers: fpHdr(a), body: JSON.stringify({ p_items: out, p_reason: reason,
        p_by_emp: a.emp || null, p_by_name: a.name || null, p_by_role: a.role || null }) });
    } catch (e) { if (e && e.status === 404) throw err('not_installed', 503); throw e; }
    if (!obj(r)) throw err('db', 500);
    if (r.conflict === true) { const e = err('conflict', 409); e.ids = Array.isArray(r.ids) ? r.ids : []; throw e; }
    if (r.ok !== true || !Array.isArray(r.rows)) throw err('db', 500);
    return { ok: true, rows: r.rows, same: Number(r.same) || 0, at: r.at || null };
  }

  // ---- Career Score 2026 Q4（新制度・段階 3-1）：評価表・評価・本人への共有・見直しの申し出・今までの記録（docs/CAREER_SCORE_Q4_JA.md の 7）。
  //   表と関数は SQL 20261214090000（csq4_*）。SQL がまだ（404）なら読むものは nosql、書くものは not_installed。
  //   だれができるか（Claude が決めた・Moto さんに確かめる。答え 7 A＝店で採点 → GM が確定 → 本人に公開・GM の評価は CEO が確定）：
  //   ・採点（始める・下書き・本人に共有・確認待ちへ）：CEO・GM＝だれでも／確かめた AM＝担当の店の人（AM・本部の人は除く）／
  //     確かめた Head Chef＝下のグレードの調理の人（調理の評価表・Prep・G の Kitchen中心）／ほかの G4 以上（確かめた写しの店）＝自分の店の下のグレードの人／
  //     確かめた G3（確かめた写しの店）＝自分の店の G2 の人の G の評価表だけ（Moto さん 11/23「G3はG2を採点できる様(申請できる様に)」・「G の評価表だけ」。確定は CEO・GM）／
  //     経理（office）＝事務Crew（Moto さん 11/23「経理は事務crewを採点できる様に」）。自分は採点しない（本人は見直しの申し出とコメントだけ）。退職の人は採点しない
  //   ・確定・差戻し・取りやめ：CEO・GM＝だれでも（自分を除く）
  //   GM は CEO と同じにすべて（閲覧・採点・変更・確定・取り消し。ほかの GM・CEO の人も。Moto さん 11/23「GMは全ての閲覧、評価、変更、承認の権限を持たせてください」）。
  //   自分の評価だけは採点・確定しない（Claude が決めた・Moto さんに伝える）
  //   ・評価表を決める・今までの記録を写す：GM・CEO
  const CS4_EV_COLS = 'id,emp_id,emp_name,period,system,grade,type,version,rev,status,entries,prep,feedback,result,shared,shared_at,shared_by_name,prev_id,change_reason,note,ver,'
    + 'created_at,created_by_name,updated_at,updated_by_name,submitted_at,submitted_by_name,returned_at,returned_by_name,confirmed_at,confirmed_by_name,confirmed_by_role,closed_at,closed_by_name,superseded_by';
  const CS4_HIST_COLS = 'id,kind,emp_id,emp_name,period,period_state,data,src_updated_at,copied_at';
  const cs4Iso = () => new Date(now()).toISOString();
  const cs4Int = (v, min = 0) => Number.isSafeInteger(v) && v >= min && v <= 2147483647;
  const cs4Id = v => typeof v === 'string' && v.length >= 1 && v.length <= 64 && v.charAt(0) !== '_';
  const cs4By = a => ({ p_by_emp: a.emp || null, p_by_name: a.name || null, p_by_role: a.role || null });
  async function cs4Read(path) {
    try { return await rest(path); } catch (e) { if (e && e.status === 404) return null; throw e; }
  }
  async function cs4Rpc(a, fn, args) {
    let r;
    try { r = await rest('rpc/' + fn, { method: 'POST', headers: fpHdr(a), body: JSON.stringify(args) }); }
    catch (e) { if (e && e.status === 404) throw err('not_installed', 503); if (e && e.status === 400) throw bad(); throw e; }
    if (!obj(r)) throw err('db', 500);
    return r;
  }
  // SQL の答えの断り → 答えのコード
  function cs4Fail(r) {
    if (r.conflict === true) { const e = err('conflict', 409); if (Array.isArray(r.ids)) e.ids = r.ids; return e; }
    if (r.open === true) { const e = err('open', 409); e.ids = Array.isArray(r.ids) ? r.ids : []; return e; }
    const c = String(r.error || '');
    if (c === 'not_found') return err('not_found', 404);
    if (['state', 'not_complete', 'open_requests', 'no_assign', 'published', 'open', 'too_many', 'self_missing', 'self_done', 'not_target'].includes(c)) {
      const e = err(c, 409);
      if (c === 'published' && Number.isSafeInteger(r.id)) e.ids = [String(r.id)];
      return e;
    }
    return err('db', 500);
  }
  async function cs4Ctx(a) {
    if (!a.emp) throw err('no_emp', 403);
    const P = await csPeople();
    const me = P.find(p => p.id === String(a.emp) && !p.out) || null;
    if (!me) throw err('forbidden', 403);
    const asg = await cs4Read('csq4_assign?period=eq.' + encodeURIComponent(CS4_PERIOD) + '&select=emp_id,system,grade,type,ver,updated_at,by_name&limit=5000');
    const A = new Map((Array.isArray(asg) ? asg : []).map(x => [String(x.emp_id), x]));
    const isChef = a.role === 'staff' && a.grade >= 4 && (me.role === 'chef' || CHEF_TITLES.includes(me.title)) && await confChef(a);
    const S = a.role === 'am' ? [...new Set([...arr(a.am), ...arr(a.stores)])] : (a.role === 'staff' && a.grade >= 3 ? await protStores(a) : []);
    const inStores = p => S.length > 0 && (S.includes(p.store) || p.support.some(x => S.includes(x)));
    const kitchen = p => {
      const x = A.get(p.id);
      if (x) return x.system === 'S_CHEF' || x.system === 'PREP' || (x.system === 'G' && x.type === 'Kitchen中心');
      return p.dept === '調理' || p.title === 'Kitchen Leader' || CS4_PREP_TITLES.includes(p.title);
    };
    const live = p => !!p && !p.out && p.id !== me.id;
    // sys：評価の行の評価表（保存・共有・確認待ち）。無ければ割り当ての評価表で見る
    const canScore = (p, sys) => {
      if (!live(p)) return false;
      if (a.role === 'ceo' || a.role === 'gm') return true;
      if (a.role === 'am') return !p.top && inStores(p);
      if (a.role === 'staff') {
        // グレードの分からない人（肩書きも役割も決まりに無い）は「自分より下」と決められないので採点しない（#214 のレビュー）
        if (isChef) return !p.top && !OFFICE_ROLES.includes(p.role) && p.known && p.gS < a.grade && kitchen(p);
        if (a.grade >= 4) return !p.top && inStores(p) && p.known && p.gS < a.grade;
        // 確かめた G3：自分の店の G2 の人だけ（本部の人・グレードの分からない人は除く。Moto さん 11/23）。
        // G の評価表だけ（Moto さん 11/23 07:3x「G の評価表だけ」・Codex #214）：評価の行・割り当てのどちらかが G 以外（S_CHEF・S_OFFICE・PREP）なら採点しない。
        // 評価表がまだ決まっていない人は一覧に出す（始めるには割り当てが要る＝no_assign）
        if (a.grade === 3) {
          const f = (A.get(p.id) || {}).system;
          if ((sys !== undefined && sys !== 'G') || (f !== undefined && f !== 'G')) return false;
          return !p.top && !OFFICE_ROLES.includes(p.role) && inStores(p) && p.known && p.gS === 2;
        }
        return false;
      }
      if (a.role === 'office') return p.role === 'office_crew' && !p.boss && !p.confAm;
      return false;
    };
    const canConfirm = p => live(p) && (a.role === 'ceo' || a.role === 'gm');
    // 退職した人の開いたままの評価：CEO・GM が取り消せる（読むのと取り消しだけ。#214 のレビュー）
    const canCancelOut = p => !!p && p.out && p.id !== me.id && (a.role === 'ceo' || a.role === 'gm');
    const byId = new Map(P.filter(p => !p.out).map(p => [p.id, p]));
    const all = new Map(P.map(p => [p.id, p]));
    return { P, me, A, nosql: asg === null, byId, all, canScore, canConfirm, canCancelOut, canSee: p => canScore(p) || canConfirm(p) };
  }
  // 読める人か（採点・確定できる人・退職の人の取り消し）。書く頼みはこのあとでそれぞれの権限を確かめる
  function cs4Person(C, id) {
    if (!cs4Id(id)) throw bad();
    const p = C.byId.get(id) || C.all.get(id);
    if (!p || !(C.canSee(p) || C.canCancelOut(p))) throw err('forbidden', 403);
    return p;
  }
  async function cs4Row(id, cols = CS4_EV_COLS) {
    if (!cs4Int(id, 1)) throw bad();
    const rows = await cs4Read('csq4_evals?id=eq.' + id + '&select=' + cols);
    if (rows === null) throw err('not_installed', 503);
    const r = Array.isArray(rows) ? rows[0] : null;
    if (!r || r.period !== CS4_PERIOD) throw err('not_found', 404);
    return r;
  }
  async function cs4Tracks() {
    const rows = await rest("app_state?select=value&key=eq.bonus_track");
    const v = obj(kbPlain(Array.isArray(rows) && rows[0] ? rows[0].value : null)) || {};
    const m = new Map(), pre = CS4_PERIOD + '|';
    for (const [k, x] of Object.entries(v)) if (k.startsWith(pre) && obj(x) && typeof x.t === 'string') m.set(k.slice(pre.length), x.t);
    return m;
  }
  const cs4Can = (a, C, p) => ({ score: C.canScore(p), confirm: C.canConfirm(p), assign: SS_FULL_ROLES.includes(a.role) && C.canConfirm(p), cancel: C.canConfirm(p) || C.canCancelOut(p) });
  const cs4AssignOut = x => x ? { system: x.system, grade: x.grade || null, type: x.type || null, ver: x.ver, at: x.updated_at || null, by_name: x.by_name || '' } : null;

  // 本人：自分の評価表・本人に共有された内容（共有していない下書きは中身を出さない）・自分の申し出・今までの自分の記録
  async function cs4Me(a) {
    const base = { period: CS4_PERIOD, version: CS4_VERSION };
    if (!a.emp) return { ...base, none: true };
    const id = encodeURIComponent(a.emp), per = '&period=eq.' + encodeURIComponent(CS4_PERIOD);
    const asg = await cs4Read('csq4_assign?emp_id=eq.' + id + per + '&select=system,grade,type,ver,updated_at,by_name');
    if (asg === null) return { ...base, nosql: true };
    const [evs, reqs, hist] = await Promise.all([
      cs4RestSelf('csq4_evals?emp_id=eq.' + id + per + '&select=id,rev,status,system,grade,type,version,shared,shared_at,confirmed_at,confirmed_by_name,closed_at,note,returned_at,returned_by_name,submitted_at,submitted_by_name,' + CS4_SELF_COLS + '&order=rev.desc&limit=50',
        'csq4_evals?emp_id=eq.' + id + per + '&select=id,rev,status,system,grade,type,version,shared,shared_at,confirmed_at,confirmed_by_name,closed_at&order=rev.desc&limit=50'),
      rest('csq4_reqs?emp_id=eq.' + id + per + '&select=id,eval_id,item_id,kind,note,status,answer,created_at,answered_at,answered_by_name&order=id.desc&limit=500'),
      rest('csq4_hist?emp_id=eq.' + id + '&kind=in.(lss_emp,lss_history,lss_requests)&select=' + CS4_HIST_COLS + '&order=id.desc&limit=200'),
    ]);
    const E = Array.isArray(evs) ? evs : [];
    const pub = E.find(r => r.status === 'published') || null;
    const op = E.find(r => CS4_OPEN.includes(r.status)) || null;
    const shown = r => ({ id: r.id, rev: r.rev, system: r.system, grade: r.grade || null, type: r.type || null, version: r.version });
    const state = pub && !op ? 'published' : op ? (op.shared_at ? 'shared' : 'in_progress') : 'none';
    // v1246：本人評価（自分の点・コメントだけ。管理者の明細は入れない）と進み具合・キャリア設定の適用期間
    const a0 = Array.isArray(asg) ? asg[0] : null, need = !!a0 && cs4SelfNeed(a0.system, a0.grade);
    const selfOf = r => r ? { id: r.id, rev: r.rev, state: r.self_state || 'none', self_ver: r.self_ver || 0, entries: obj(r.self_entries) || {}, saved_at: r.self_saved_at || null,
      submitted_at: r.self_submitted_at || null, result: cs4SelfBrief(r.self_result), missing: cs4SelfMissing(r.system, obj(r.self_entries) || {}),
      returned: r.status === 'returned' && r.return_to === 'self' ? { note: r.note || '', at: r.returned_at || null, by_name: r.returned_by_name || '' } : null,
      submitted_by_name: r.submitted_by_name || '', manager_submitted_at: r.submitted_at || null } : null;
    const self = { need, open: op ? selfOf(op) : null, published: pub ? selfOf(pub) : null };
    let applied = null; try { applied = await cs4Applied(String(a.emp)); } catch { applied = null; }
    return { ...base, state, stage: cs4Stage(op || pub), self, applied, assign: cs4AssignOut(a0),
      published: pub ? { ...shown(pub), confirmed_at: pub.confirmed_at, confirmed_by_name: pub.confirmed_by_name || '', shared: pub.shared || null } : null,
      open: op ? { ...shown(op), shared_at: op.shared_at || null, shared: op.shared_at ? (op.shared || null) : null } : null,
      past: E.filter(r => r.status === 'superseded' && r.confirmed_at).map(r => ({ ...shown(r), confirmed_at: r.confirmed_at, closed_at: r.closed_at, shared: r.shared || null })),
      reqs: Array.isArray(reqs) ? reqs : [],
      hist: (Array.isArray(hist) ? hist : []).map(h => ({ ...h, oldSystem: h.period === CS4_PERIOD })) };
  }
  // 評価する人の一覧（見られる人・初めの提案・評価表・今の評価の短いまとめ・申し出の数・できること）
  async function cs4Roster(a) {
    const C = await cs4Ctx(a);
    const base = { period: CS4_PERIOD, version: CS4_VERSION };
    if (C.nosql) return { ...base, rows: [], counts: null, nosql: true };
    const ppl = [...C.byId.values()].filter(p => C.canSee(p));
    if (SS_FULL_ROLES.includes(a.role)) {   // CEO・GM：退職した人で開いたままの評価がある人も出す（取り消すため）
      const op = await rest('csq4_evals?period=eq.' + encodeURIComponent(CS4_PERIOD) + '&status=in.(draft,submitted,returned)&select=emp_id&limit=5000');
      const seen = new Set(ppl.map(p => p.id));
      for (const r of (Array.isArray(op) ? op : [])) {
        const p = C.all.get(String(r.emp_id));
        if (p && !seen.has(p.id) && C.canCancelOut(p)) { seen.add(p.id); ppl.push(p); }
      }
    }
    const tracks = await cs4Tracks();
    const ids = ppl.map(p => p.id), E = new Map(), R = new Map();
    for (let i = 0; i < ids.length; i += 150) {
      const part = ids.slice(i, i + 150);
      const q0 = 'csq4_evals?period=eq.' + encodeURIComponent(CS4_PERIOD) + '&status=in.(draft,submitted,returned,published)&emp_id=' + encodeURIComponent(IN(part))
        + '&select=id,emp_id,rev,status,system,grade,type,result,ver,shared_at,updated_at,updated_by_name,confirmed_at';
      const evs = await cs4RestSelf(q0 + ',self_state,self_submitted_at,return_to,submitted_at,submitted_by_name&limit=2000', q0 + '&limit=2000');
      for (const r of (Array.isArray(evs) ? evs : [])) { const k = String(r.emp_id); if (!E.has(k)) E.set(k, []); E.get(k).push(r); }
      const rq = await rest('csq4_reqs?period=eq.' + encodeURIComponent(CS4_PERIOD) + '&status=eq.open&emp_id=' + encodeURIComponent(IN(part)) + '&select=emp_id&limit=5000');
      for (const r of (Array.isArray(rq) ? rq : [])) R.set(String(r.emp_id), (R.get(String(r.emp_id)) || 0) + 1);
    }
    const counts = { not_started: 0, draft: 0, submitted: 0, returned: 0, published: 0 }, stages = {};
    const sum = r => r ? { id: r.id, rev: r.rev, status: r.status, ver: r.ver, system: r.system, grade: r.grade || null, type: r.type || null,
      shared: !!r.shared_at, at: r.updated_at, by_name: r.updated_by_name || '', confirmed_at: r.confirmed_at || null, ...cs4Brief(r),
      stage: cs4Stage(r), self_state: r.self_state || 'none', self_submitted_at: r.self_submitted_at || null, submitted_at: r.submitted_at || null, submitted_by_name: r.submitted_by_name || '' } : null;
    const rows = ppl.map(p => {
      const es = E.get(p.id) || [];
      const op = es.find(r => CS4_OPEN.includes(r.status)) || null, pub = es.find(r => r.status === 'published') || null;
      counts[op ? op.status : pub ? 'published' : 'not_started']++;
      const sg = op ? cs4Stage(op) : pub ? 'published' : 'none'; stages[sg] = (stages[sg] || 0) + 1;
      return { emp: p.id, name: p.name, store: p.store, title: p.title, role: p.role, grade: p.gS, out: !!p.out,
        suggest: cs4Suggest(p, tracks.get(p.id)), assign: cs4AssignOut(C.A.get(p.id)), open: sum(op), published: sum(pub), reqs: R.get(p.id) || 0,
        can: cs4Can(a, C, p) };
    });
    rows.sort((x, y) => String(x.store).localeCompare(String(y.store)) || String(x.name).localeCompare(String(y.name)));
    return { ...base, rows, counts, stages };
  }
  // 1 人の評価（全部の改訂・申し出・記録）
  async function cs4Get(a, b) {
    const C = await cs4Ctx(a);
    if (C.nosql) return { period: CS4_PERIOD, nosql: true };
    const p = cs4Person(C, b.emp);
    const id = encodeURIComponent(p.id), per = '&period=eq.' + encodeURIComponent(CS4_PERIOD);
    const [evs, reqs, log] = await Promise.all([
      cs4RestSelf('csq4_evals?emp_id=eq.' + id + per + '&select=' + CS4_EV_COLS + ',' + CS4_SELF_COLS + '&order=rev.desc&limit=50', 'csq4_evals?emp_id=eq.' + id + per + '&select=' + CS4_EV_COLS + '&order=rev.desc&limit=50'),
      rest('csq4_reqs?emp_id=eq.' + id + per + '&select=id,eval_id,item_id,kind,note,status,answer,created_at,created_by_name,answered_at,answered_by_name&order=id.desc&limit=500'),
      rest('csq4_log?emp_id=eq.' + id + per + '&select=id,at,eval_id,action,by_name,by_role,detail&order=id.desc&limit=200'),
    ]);
    // v1246：本人の回答は、本人が提出したあとだけ評価する人に見せる（下書きは本人だけ）。進み具合・キャリア設定の適用期間も
    const E2 = (Array.isArray(evs) ? evs : []).map(r => {
      const o = { ...r, stage: cs4Stage(r), self_need: cs4SelfNeed(r.system, r.grade) };
      if (r.self_state !== 'submitted') { o.self_entries = {}; o.self_result = null; }
      else o.self_result = cs4SelfBrief(r.self_result);
      return o;
    });
    let applied = null; try { applied = await cs4Applied(p.id); } catch { applied = null; }
    return { period: CS4_PERIOD, version: CS4_VERSION, person: { emp: p.id, name: p.name, store: p.store, title: p.title, role: p.role, grade: p.gS, out: !!p.out },
      assign: cs4AssignOut(C.A.get(p.id)), evals: E2, reqs: Array.isArray(reqs) ? reqs : [], log: Array.isArray(log) ? log.map(cs4LogOut) : [],
      can: cs4Can(a, C, p), applied };
  }
  // 評価表を決める（GM・CEO。答え 1 A・2 A）
  async function cs4Assign(a, b) {
    await pvMgr(a);
    const C = await cs4Ctx(a);
    if (C.nosql) throw err('not_installed', 503);
    const its = b.items;
    if (!Array.isArray(its) || its.length < 1 || its.length > 200) throw bad();
    const seen = new Set(), out = [];
    for (const x of its) {
      if (!obj(x) || !cs4Id(x.emp) || seen.has(x.emp) || !cs4Int(x.expect)) throw bad();
      seen.add(x.emp);
      const p = C.byId.get(x.emp);
      if (!p || !C.canConfirm(p)) throw err('forbidden', 403);
      const v = cs4CleanAssign(x);
      if (!v) throw bad();
      out.push({ emp: p.id, name: String(p.name || '').slice(0, 120), period: CS4_PERIOD, ...v, expect: x.expect });
    }
    const r = await cs4Rpc(a, 'csq4_assign_save', { p_items: out, ...cs4By(a) });
    if (r.ok !== true || !Array.isArray(r.rows)) throw cs4Fail(r);
    return { ok: true, rows: r.rows, same: Number(r.same) || 0, at: r.at || null };
  }
  // 評価を始める・再開する（開いている評価があればそれを返す＝何度押しても初期化しない）
  async function cs4Start(a, b) {
    const C = await cs4Ctx(a);
    if (C.nosql) throw err('not_installed', 503);
    const p = cs4Person(C, b.emp);
    if (!C.canScore(p)) throw err('forbidden', 403);
    const x = C.A.get(p.id);
    if (!x) throw err('no_assign', 409);
    if (b.assign !== undefined && b.assign !== null && b.assign !== x.ver) throw err('conflict', 409);
    const result = cs4Compute(x, {}, x.system === 'PREP' ? {} : null);
    const r = await cs4Rpc(a, 'csq4_eval_start', { p_emp: p.id, p_name: String(p.name || '').slice(0, 120), p_period: CS4_PERIOD, p_assign_ver: x.ver, p_result: result, ...cs4By(a) });
    if (r.ok !== true) throw cs4Fail(r);
    return { ok: true, id: r.id, rev: r.rev, ver: r.ver, status: r.status, resumed: r.resumed === true };
  }
  // 確定・公開のあとの再評価（新しい改訂。同じ評価表なら確定の明細を写して始める）
  async function cs4Reeval(a, b) {
    const C = await cs4Ctx(a);
    if (C.nosql) throw err('not_installed', 503);
    const p = cs4Person(C, b.emp);
    if (!C.canScore(p)) throw err('forbidden', 403);
    const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
    if (!reason || reason.length > 1000 || !cs4Int(b.pub, 1)) throw bad();
    const x = C.A.get(p.id);
    if (!x) throw err('no_assign', 409);
    if (b.assign !== undefined && b.assign !== null && b.assign !== x.ver) throw err('conflict', 409);
    const pub = await cs4Row(b.pub, 'id,emp_id,period,status,system,entries,prep');
    if (pub.emp_id !== p.id || pub.status !== 'published') throw err('conflict', 409);
    const copy = pub.system === x.system;
    const entries = copy ? (obj(pub.entries) || {}) : {};
    const prep = x.system === 'PREP' ? (copy ? (obj(pub.prep) || {}) : {}) : null;
    const result = cs4Compute(x, entries, prep);
    const r = await cs4Rpc(a, 'csq4_eval_reeval', { p_emp: p.id, p_name: String(p.name || '').slice(0, 120), p_period: CS4_PERIOD, p_pub_id: pub.id, p_assign_ver: x.ver,
      p_copy: copy, p_reason: reason, p_result: result, ...cs4By(a) });
    if (r.ok !== true) throw cs4Fail(r);
    return { ok: true, id: r.id, rev: r.rev, ver: r.ver, status: r.status, copied: r.copied === true };
  }
  // 下書きを保存する（明細は変わった項目だけ送る。null＝未評価に戻す）。総合点・状態はサーバーが計算する
  async function cs4Save(a, b) {
    const C = await cs4Ctx(a);
    const row = await cs4Row(b.id);
    const p = C.byId.get(String(row.emp_id));
    if (!p || !C.canScore(p, row.system)) throw err('forbidden', 403);
    if (!cs4Int(b.expect, 1)) throw bad();
    if (b.expect !== row.ver) throw err('conflict', 409);
    if (!['draft', 'returned'].includes(row.status)) throw err('state', 409);
    const sensitive = !!row.shared_at || row.rev > 1 || row.status === 'returned';   // 本人に共有した・再評価・差戻しのあとは、変えた理由が要る
    const old = obj(row.entries) || {}, entries = { ...old }, changes = {}, need = [];
    if (b.entries !== undefined) {
      if (!obj(b.entries) || Object.keys(b.entries).length > 200) throw bad();
      for (const [id, v] of Object.entries(b.entries)) {
        const c = cs4CleanEntry(row.system, id, v);
        if (c.error) { const e = bad(); e.ids = [id]; throw e; }
        const before = obj(old[id]) || null, after = c.entry;
        const coreChanged = cs4CoreOf(before) !== cs4CoreOf(after);
        const bodyChanged = cs4BodyOf(before) !== cs4BodyOf(after);
        if (!coreChanged && !bodyChanged) continue;
        const why = c.reason && c.reason !== (before && before.changeReason) ? c.reason : '';   // この保存で送った理由だけ（前の版が明細に残した理由は使わない）
        if (coreChanged && sensitive && before && before.status !== 'UNASSESSED' && !why) { need.push(id); continue; }
        if (after === null) delete entries[id];
        else entries[id] = { ...cs4Pick(after, [...CS4_CORE, ...CS4_KEEP]), prevStatus: coreChanged ? (before ? before.status : 'UNASSESSED') : (before && before.prevStatus ? before.prevStatus : 'UNASSESSED'),
          byEmp: a.emp, byName: a.name || '', at: cs4Iso() };
        changes[id] = coreChanged ? { before: before ? cs4Pick(before, CS4_CORE) : null, after: after ? cs4Pick(after, CS4_CORE) : null, reason: why } : { text: true };
      }
    }
    if (need.length) { const e = err('reason_required', 400); e.ids = need; throw e; }
    let feedback = obj(row.feedback) || {};
    if (b.feedback !== undefined) {
      const f = cs4CleanFeedback(b.feedback);
      if (!f) throw bad();
      if (canon(f) !== canon(feedback)) changes._feedback = true;
      feedback = f;
    }
    let prep = row.system === 'PREP' ? (obj(row.prep) || {}) : null;
    if (b.prep !== undefined) {
      if (row.system !== 'PREP') throw bad();
      const q = cs4CleanPrep(b.prep);
      if (!q) throw bad();
      if (canon(q) !== canon(prep)) changes._prep = true;
      prep = q;
    }
    if (!Object.keys(changes).length) return { ok: true, id: row.id, ver: row.ver, same: true, result: row.result };
    const result = cs4Compute(row, entries, prep);
    const r = await cs4Rpc(a, 'csq4_eval_save', { p_id: row.id, p_expect: b.expect, p_entries: entries, p_prep: prep, p_feedback: feedback, p_result: result,
      p_changes: changes, ...cs4By(a) });
    if (r.ok !== true) throw cs4Fail(r);
    return { ok: true, id: row.id, ver: r.ver, at: r.at || null, result };
  }
  // 状態を進める：share（本人に共有）・submit（確認待ちへ）＝採点する人／return・confirm・cancel＝確定する人
  async function cs4Act(a, b) {
    const C = await cs4Ctx(a);
    if (!['share', 'submit', 'return', 'return_self', 'confirm', 'cancel'].includes(b.act) || !cs4Int(b.expect, 1)) throw bad();
    const note = b.note === undefined || b.note === null ? '' : (typeof b.note === 'string' ? b.note.trim() : null);
    if (note === null || note.length > 1000) throw bad();
    if ((b.act === 'return' || b.act === 'return_self' || b.act === 'cancel') && !note) throw bad();
    const row = await cs4Row(b.id);
    const p = C.byId.get(String(row.emp_id)) || C.all.get(String(row.emp_id));
    const may = b.act === 'share' || b.act === 'submit' ? (p && C.canScore(p, row.system)) : b.act === 'cancel' ? (p && (C.canConfirm(p) || C.canCancelOut(p))) : (p && C.canConfirm(p));
    if (!may) throw err('forbidden', 403);
    const result = cs4Compute(row, obj(row.entries) || {}, row.system === 'PREP' ? (obj(row.prep) || {}) : null);
    const shared = b.act === 'share' || b.act === 'confirm' ? cs4Shared(row, obj(row.entries) || {}, obj(row.feedback) || {}, result) : null;
    const r = await cs4Rpc(a, 'csq4_eval_act', { p_id: row.id, p_expect: b.expect, p_act: b.act, p_note: note, p_shared: shared, p_ok: result.confirmable === true, ...cs4By(a) });
    if (r.ok !== true) throw cs4Fail(r);
    return { ok: true, id: row.id, ver: r.ver, at: r.at || null };
  }
  // 本人の見直しの申し出（「任されていないため見直しを希望」＝not_assigned・項目）とコメント（comment）。本人の評価だけ
  async function cs4Req(a, b) {
    if (!a.emp) throw err('no_emp', 403);
    const P = await csPeople();   // 退職した人（OS 無効を含む）は申し出ない（#214 のレビュー）
    if (!P.some(p => p.id === String(a.emp) && !p.out)) throw err('forbidden', 403);
    if (!['not_assigned', 'comment'].includes(b.kind)) throw bad();
    const note = b.note === undefined || b.note === null ? '' : (typeof b.note === 'string' ? b.note.trim() : null);
    if (note === null || note.length > 1000 || (b.kind === 'comment' && !note)) throw bad();
    const row = await cs4Row(b.id, 'id,emp_id,period,system,status,shared_at');
    if (String(row.emp_id) !== String(a.emp)) throw err('not_found', 404);
    let item = null;
    if (b.item !== undefined && b.item !== null && b.item !== '') {
      if (typeof b.item !== 'string' || !CS4_ITEMS[row.system] || !CS4_ITEMS[row.system].has(b.item)) throw bad();
      item = b.item;
    }
    if (b.kind === 'not_assigned' && !item) throw bad();
    const r = await cs4Rpc(a, 'csq4_req_add', { p_eval_id: row.id, p_item: item, p_kind: b.kind, p_note: note, p_by_emp: a.emp, p_by_name: a.name || null });
    if (r.ok !== true) throw cs4Fail(r);
    return { ok: true, id: r.id, same: r.same === true, at: r.at || null };
  }
  // 申し出に答える（その人を採点・確定できる人）
  async function cs4Answer(a, b) {
    const C = await cs4Ctx(a);
    const answer = typeof b.answer === 'string' ? b.answer.trim() : '';
    if (!answer || answer.length > 1000 || !cs4Int(b.id, 1)) throw bad();
    const rows = await cs4Read('csq4_reqs?id=eq.' + b.id + '&select=id,emp_id,period,status');
    if (rows === null) throw err('not_installed', 503);
    const x = Array.isArray(rows) ? rows[0] : null;
    if (!x || x.period !== CS4_PERIOD) throw err('not_found', 404);
    const p = C.byId.get(String(x.emp_id));
    if (!p || !C.canSee(p)) throw err('forbidden', 403);
    const r = await cs4Rpc(a, 'csq4_req_answer', { p_id: x.id, p_answer: answer, ...cs4By(a) });
    if (r.ok !== true) throw cs4Fail(r);
    return { ok: true, id: x.id, at: r.at || null };
  }
  // 今までの記録（読むだけ）：{ emp }＝その人（見られる人）／{ legacy: true }＝人を決めない記録と写した回（GM・CEO）
  async function cs4Hist(a, b) {
    if (b.legacy === true) {
      await pvMgr(a);
      const [rows, runs] = await Promise.all([
        cs4Read('csq4_hist?emp_id=is.null&select=' + CS4_HIST_COLS + '&order=id.desc&limit=500'),
        cs4Read('csq4_runs?select=id,at,via,by_name,report&order=id.desc&limit=20'),
      ]);
      if (rows === null || runs === null) return { rows: [], runs: [], nosql: true };
      return { rows: rows.map(h => ({ ...h, oldSystem: h.period === CS4_PERIOD })), runs };
    }
    const C = await cs4Ctx(a);
    if (C.nosql) return { rows: [], nosql: true };
    const p = cs4Person(C, b.emp);
    const rows = await rest('csq4_hist?emp_id=eq.' + encodeURIComponent(p.id) + '&select=' + CS4_HIST_COLS + '&order=id.desc&limit=500');
    return { rows: (Array.isArray(rows) ? rows : []).map(h => ({ ...h, oldSystem: h.period === CS4_PERIOD })) };
  }

  // ================================================================ v1246：本人評価（2026 Q4 の正式フロー）
  const CS4_SELF_COLS = 'self_entries,self_state,self_ver,self_result,self_saved_at,self_submitted_at,self_submitted_by_name,return_to';
  // 本人評価の列（v1246 の SQL）がまだ無い DB では、前の列だけで読む（どの順で入れても壊れない）
  async function cs4RestSelf(withSelf, without) {
    try { return await rest(withSelf); }
    catch (e) { if (e && (e.status === 400 || e.status === 404) && without) return rest(without); throw e; }
  }
  const cs4SelfBrief = r => { const x = obj(r) || {}; return { state: x.state || null, total: x.total ? x.total.display : null, counts: obj(x.counts) || null }; };
  async function cs4Applied(emp) {
    const rows = await cs4Read('career_settings?emp_id=eq.' + encodeURIComponent(emp) + '&status=eq.active&select=starts,ends,system,grade,axis,needs_check&order=starts.asc&limit=200');
    return Array.isArray(rows) ? rows : null;
  }
  async function cs4SelfMe(a) {
    if (!a.emp) throw err('no_emp', 403);
    const P = await csPeople();
    const me = P.find(p => p.id === String(a.emp) && !p.out);
    if (!me) throw err('forbidden', 403);
    return me;
  }
  // 本人が自分の評価を始める・再開する（管理者の下書き・承認待ちがあればその行のまま）
  async function cs4SelfStart(a, b) {
    const me = await cs4SelfMe(a);
    const asg = await cs4Read('csq4_assign?emp_id=eq.' + encodeURIComponent(me.id) + '&period=eq.' + encodeURIComponent(CS4_PERIOD) + '&select=system,grade,type,ver');
    if (asg === null) throw err('not_installed', 503);
    const x = Array.isArray(asg) ? asg[0] : null;
    if (!x) throw err('no_assign', 409);
    if (!cs4SelfNeed(x.system, x.grade)) throw err('not_target', 409);
    if (b.assign !== undefined && b.assign !== null && b.assign !== x.ver) throw err('conflict', 409);
    const r = await cs4Rpc(a, 'csq4_self_start', { p_emp: me.id, p_name: String(me.name || '').slice(0, 120), p_period: CS4_PERIOD, p_assign_ver: x.ver,
      p_result: cs4Compute(x, {}, null), p_by_emp: me.id, p_by_name: a.name || me.name || null });
    if (r.ok !== true) throw cs4Fail(r);
    return { ok: true, id: r.id, rev: r.rev, self_ver: r.self_ver, status: r.status, self_state: r.self_state, resumed: r.resumed === true };
  }
  async function cs4SelfRow(a, id) {
    const me = await cs4SelfMe(a);
    const row = await cs4Row(id, 'id,emp_id,period,rev,status,system,grade,type,ver,' + CS4_SELF_COLS);
    if (String(row.emp_id) !== me.id) throw err('not_found', 404);
    if (!CS4_OPEN.includes(row.status)) throw err('state', 409);
    if (!cs4SelfNeed(row.system, row.grade)) throw err('not_target', 409);
    if (row.self_state === 'submitted') throw err('self_done', 409);
    return { me, row };
  }
  // 本人の下書きを保存（変わった項目だけ送る。null＝未入力に戻す）
  async function cs4SelfSave(a, b) {
    if (!cs4Int(b.id, 1) || !cs4Int(b.expect)) throw bad();
    const { me, row } = await cs4SelfRow(a, b.id);
    if (b.expect !== row.self_ver) throw err('conflict', 409);
    if (!obj(b.entries) || Object.keys(b.entries).length > 200) throw bad();
    const old = obj(row.self_entries) || {}, entries = { ...old }, changes = {};
    for (const [id, v] of Object.entries(b.entries)) {
      const c = cs4CleanSelfEntry(row.system, id, v);
      if (c.error) { const e = bad(); e.ids = [id]; throw e; }
      if (cs4BodyOf(old[id] || null) === cs4BodyOf(c.entry)) continue;
      if (c.entry === null) delete entries[id]; else entries[id] = { ...c.entry, at: cs4Iso() };
      changes[id] = c.entry ? (c.entry.status === 'SCORED' ? c.entry.score : c.entry.status) : null;
    }
    const missing = cs4SelfMissing(row.system, entries);
    if (!Object.keys(changes).length) return { ok: true, same: true, id: row.id, self_ver: row.self_ver, missing, result: cs4SelfBrief(row.self_result) };
    const result = cs4Compute(row, entries, null);
    const r = await cs4Rpc(a, 'csq4_self_save', { p_id: row.id, p_expect: b.expect, p_entries: entries, p_result: result, p_changes: changes, p_by_emp: me.id, p_by_name: a.name || me.name || null });
    if (r.ok !== true) throw cs4Fail(r);
    return { ok: true, id: row.id, self_ver: r.self_ver, at: r.at || null, missing, result: cs4SelfBrief(result) };
  }
  // 本人評価を提出（全項目そろっていないときは not_complete と、入っていない項目＝その項目へ戻る）
  async function cs4SelfSubmit(a, b) {
    if (!cs4Int(b.id, 1) || !cs4Int(b.expect)) throw bad();
    const { me, row } = await cs4SelfRow(a, b.id);
    if (b.expect !== row.self_ver) throw err('conflict', 409);
    const missing = cs4SelfMissing(row.system, obj(row.self_entries) || {});
    if (missing.length) { const e = err('not_complete', 409); e.ids = missing.slice(0, 200); throw e; }
    const r = await cs4Rpc(a, 'csq4_self_submit', { p_id: row.id, p_expect: b.expect, p_ok: true, p_by_emp: me.id, p_by_name: a.name || me.name || null });
    if (r.ok !== true) throw cs4Fail(r);
    return { ok: true, id: row.id, self_ver: r.self_ver, ver: r.ver, status: r.status, at: r.at || null };
  }

  // ================================================================ v1246：キャリア設定（本部＝CEO・GM だけ。画面もデータの読み書きもこの関数だけ）
  const CS_SET_COLS = 'id,emp_id,emp_name,starts,ends,system,grade,axis,note,status,src,needs_check,check_note,ver,created_at,created_by_name,updated_at,updated_by_name';
  async function csSetList(a) {
    await pvMgr(a);
    const rows = await cs4Read('career_settings?status=eq.active&select=' + CS_SET_COLS + '&order=emp_id.asc&limit=20000');
    const base = { period: { quarter: CS4_PERIOD, start: CSQ4_MASTER.period.start, endExclusive: CSQ4_MASTER.period.endExclusive }, q4Start: CAREER_Q4_START };
    if (rows === null) return { ...base, nosql: true, people: [], rows: [] };
    const [P, mig, asg, evs] = await Promise.all([csPeople(),
      rest('career_settings_migrated?select=emp_id,at&limit=20000'),
      rest('csq4_assign?period=eq.' + encodeURIComponent(CS4_PERIOD) + '&select=emp_id,system,grade,type,ver&limit=20000'),
      rest('csq4_evals?period=eq.' + encodeURIComponent(CS4_PERIOD) + '&status=in.(draft,submitted,returned,published)&select=emp_id,status,system,grade,type,self_state,return_to&limit=20000')]);
    const has = new Set(rows.map(r => String(r.emp_id)));
    const people = P.filter(p => p.name && (!p.out || has.has(p.id))).map(p => ({ id: p.id, name: p.name, store: p.store, title: p.title, role: p.role, out: !!p.out, grade: p.gS }));
    const ev = {};
    for (const r of (Array.isArray(evs) ? evs : [])) { const k = String(r.emp_id); (ev[k] = ev[k] || []).push({ status: r.status, stage: cs4Stage(r), system: r.system, grade: r.grade, type: r.type }); }
    return { ...base, people, rows, migrated: (Array.isArray(mig) ? mig : []).map(m => String(m.emp_id)), assign: Array.isArray(asg) ? asg : [], evals: ev };
  }
  async function csSetGet(a, b) {
    await pvMgr(a);
    if (!cs4Id(b.emp)) throw bad();
    const id = encodeURIComponent(b.emp);
    const [rows, log] = await Promise.all([
      cs4Read('career_settings?emp_id=eq.' + id + '&select=' + CS_SET_COLS + '&order=starts.asc&limit=500'),
      cs4Read('career_settings_log?emp_id=eq.' + id + '&select=id,at,setting_id,action,by_name,by_role,before,after,reason&order=id.desc&limit=300')]);
    if (rows === null || log === null) return { nosql: true, rows: [], log: [] };
    return { rows, log };
  }
  async function careerGhSync(a, emps) {
    if (!emps.length) return { changed: [] };
    for (let tries = 0; tries < 2; tries++) {
      const cr = await rest('app_state?select=key,value,updated_at&key=eq.grade_hist');
      const c = Array.isArray(cr) && cr[0] ? cr[0] : null;
      const val = c ? c.value : {};
      if (obj(val) && val.__st === 1) return { changed: [], skipped: 'wrapped' };
      const map = obj(val) || {};
      const S = await rest('career_settings?status=eq.active&emp_id=' + encodeURIComponent(IN(emps)) + '&select=id,emp_id,emp_name,starts,ends,system,grade&order=starts.asc&limit=20000');
      const by = new Map();
      for (const x of (Array.isArray(S) ? S : [])) { const k = String(x.emp_id); if (!by.has(k)) by.set(k, []); by.get(k).push(x); }
      const out = { ...map }, changed = [], at = cs4Iso();
      for (const e of emps) {
        const cur = obj(map[e]) ? map[e] : null;
        const list = by.get(e) || [];
        const nx = careerGhEntry(cur, list, (list[0] && list[0].emp_name) || '', a.name || '', at);
        if (cur && canon(cur.recs || []) === canon(nx.recs)) continue;
        if (!cur && !nx.recs.length) continue;
        out[e] = { ...nx, _at: now() };
        changed.push(e);
      }
      if (!changed.length) return { changed: [] };
      try {
        await writeRow('grade_hist', out, c ? { exists: true, updated_at: c.updated_at } : { exists: false }, a);
        return { changed };
      } catch (x) { if (!(x && (x.code === 'conflict' || x.status === 409)) || tries) throw x; }
    }
    return { changed: [] };
  }
  async function csSetSave(a, b) {
    await pvMgr(a);
    if (!Array.isArray(b.items) || b.items.length < 1 || b.items.length > 50) throw bad();
    const reason = b.reason === undefined || b.reason === null ? '' : (typeof b.reason === 'string' && b.reason.trim().length <= 1000 ? b.reason.trim() : null);
    if (reason === null) throw bad();
    const P = await csPeople(), byId = new Map(P.map(p => [p.id, p]));
    const items = [];
    for (const x of b.items) {
      const v = careerCleanItem(x);
      if (!v) throw bad();
      if (v.op === 'add') { const p = byId.get(v.emp); if (!p) throw err('not_found', 404); v.name = String(p.name || '').slice(0, 120); }
      items.push(v);
    }
    const r = await cs4Rpc(a, 'career_settings_save', { p_items: items, p_reason: reason, ...cs4By(a) });
    if (r.ok !== true) {
      if (r.error === 'overlap') { const e = err('overlap', 409); e.overlap = Array.isArray(r.overlap) ? r.overlap : []; throw e; }
      throw cs4Fail(r);
    }
    const emps = Array.isArray(r.emps) ? r.emps.map(String) : [];
    let gh;
    try { gh = await careerGhSync(a, emps); } catch (e) { console.error('secure-state', 'career gh', safeErr(e)); gh = { changed: [], error: true }; }
    return { ok: true, rows: r.rows, emps, sync: r.sync || {}, gh, at: r.at || null };
  }
  // v1247（PR #250 の P2-2・答え A）：保存の前に、グレード履歴の 2026 Q4 から効く記録がどう変わるかを返す（書かない）。
  // gone＝キャリア設定から作れずに外れる記録（保存すると replaced に移る）・made＝新しく作る記録。gone の無い人は返さない
  async function csSetPreview(a, b) {
    await pvMgr(a);
    if (!Array.isArray(b.items) || b.items.length < 1 || b.items.length > 50) throw bad();
    const items = [];
    for (const x of b.items) { const v = careerCleanItem(x); if (!v) throw bad(); items.push(v); }
    const ids = items.filter(v => v.op !== 'add').map(v => v.id);
    const R = ids.length ? await cs4Read('career_settings?id=in.(' + ids.map(Number).join(',') + ')&select=id,emp_id') : [];
    if (R === null) throw err('not_installed', 503);
    const emps = [...new Set([...items.filter(v => v.op === 'add').map(v => v.emp), ...(Array.isArray(R) ? R : []).map(r => String(r.emp_id))])];
    if (!emps.length) return { ok: true, people: [] };
    const [S, cr, M] = await Promise.all([
      cs4Read('career_settings?status=eq.active&emp_id=' + encodeURIComponent(IN(emps)) + '&select=id,emp_id,starts,ends,system,grade&order=starts.asc&limit=20000'),
      rest('app_state?select=value&key=eq.grade_hist'),
      cs4Read('career_settings_migrated?emp_id=' + encodeURIComponent(IN(emps)) + '&select=emp_id')]);
    if (S === null) throw err('not_installed', 503);
    const map = obj(kbPlain(Array.isArray(cr) && cr[0] ? cr[0].value : null)) || {};
    const after = careerApplyItems(S, items), mig = new Set((Array.isArray(M) ? M : []).map(x => String(x.emp_id)));
    const P = await csPeople(), byId = new Map(P.map(p => [p.id, p]));
    const people = [];
    for (const e of emps) {
      const cur = obj(map[e]) ? map[e] : null;
      const plan = careerGhPlan(cur, after.filter(r => String(r.emp_id) === e), a.name || '', cs4Iso());
      if (!plan.gone.length) continue;
      people.push({ emp: e, name: (byId.get(e) || {}).name || (cur && cur.name) || '', migrated: mig.has(e), rows: S.filter(r => String(r.emp_id) === e).length,
        gone: plan.gone.map(careerRecOut), made: plan.made.map(careerRecOut) });
    }
    return { ok: true, people };
  }
  // 今の記録（グレード履歴・2026 Q4 の評価表）から写す。人ごとに 1 回だけ（何度押しても同じ）。
  // v1247：emp を付けるとその 1 人だけ（保存の前の確かめの箱の「この人の記録を先に写す」）
  async function csSetMigrate(a, b = {}) {
    await pvMgr(a);
    const one = b.emp === undefined || b.emp === null ? null : (typeof b.emp === 'string' && b.emp.length >= 1 && b.emp.length <= 64 ? b.emp : false);
    if (one === false) throw bad();
    const [P, emps, ghRows, asg] = await Promise.all([csPeople(),
      rest('employees?select=id,data&limit=5000'),
      rest('app_state?select=value&key=eq.grade_hist'),
      cs4Read('csq4_assign?period=eq.' + encodeURIComponent(CS4_PERIOD) + '&select=emp_id,system,grade,type&limit=20000')]);
    const ghv = obj(kbPlain(Array.isArray(ghRows) && ghRows[0] ? ghRows[0].value : null)) || {};
    const dmap = new Map((Array.isArray(emps) ? emps : []).map(e => [String(e.id), obj(e.data) || {}]));
    const A = new Map((Array.isArray(asg) ? asg : []).map(x => [String(x.emp_id), x]));
    const rows = [];
    if (one && !P.some(p => p.id === one && !p.out)) throw err('not_found', 404);
    for (const p of P) {
      if (p.out || !p.name || !dmap.has(p.id) || (one && p.id !== one)) continue;
      const d = dmap.get(p.id);
      const g = obj(ghv[p.id]);
      rows.push(...careerMigrateRows({ id: p.id, name: p.name, gS: p.gS, hire: d.hireDate, resign: d.resignDate }, g && Array.isArray(g.recs) ? g.recs : [], A.get(p.id) || null));
    }
    const r = await cs4Rpc(a, 'career_settings_import', { p_rows: rows, ...cs4By(a) });
    if (r.ok !== true) throw cs4Fail(r);
    return { ok: true, added: r.added, emps: r.emps || [], skipped: r.skipped || [], sync: r.sync || {}, checks: rows.filter(x => x.needs_check).length };
  }
  // 今までの記録を写す（GM・CEO。元は変えない・何度でも同じ）
  async function cs4Copy(a) {
    await pvMgr(a);
    const r = await cs4Rpc(a, 'csq4_hist_copy', { p_via: 'fn', p_by_emp: a.emp || null, p_by_name: a.name || null });
    if (!Number.isSafeInteger(r.run)) throw err('db', 500);
    return { ok: true, report: r };
  }


  // ---- キャリア・育成 A-2（育成計画・OJT・旧の記録の写し）：表と関数は SQL 20261219090000（gp_*）。docs/GRADE_UNIFY_A_JA.md の 7。
  //   SQL がまだ（404）なら読むものは nosql、書くものは not_installed。権限の表は新しく作らない＝Career Score Q4 の採点の範囲（cs4Ctx）を使う。
  //   だれができるか（Claude が決めた・Moto さんに確かめる）：
  //   ・計画を作る・直す・閉じる・OJT を作る・直す・取りやめ・確認済みを戻す・上司の記録：その人を Career Score Q4 で採点・確定できる人
  //     （CEO・GM・担当の AM・自分の店の上の G4・Head Chef・G3→G2（G の評価表）・経理→事務Crew）。自分の計画は直さない（本人の希望だけ）
  //   ・指導者（課題に名前のある人）：その課題を「実施中」「確認待ち」「再練習」にする・指導者の記録。その人の計画を読む
  //   ・習得確認（習得確認済み）：その人を採点・確定できる人で、課題の確認者（確認者が決まっていなければ採点できる人・GM・CEO はいつも）。根拠が要る
  //   ・本人：自分の計画を読む・希望を書く・実施メモ・「実施中」「確認待ち」にする（習得確認はできない・自己採点ではない）
  //   ・旧の記録の写し：本人は自分の分・採点できる人はその人の分・GM・CEO は全部（人の決まらない行も）。写すのは GM・CEO
  //   計画・OJT は点数・Grade・時給・Tip Rate を変えない（gp_* のほかには書かない）。
  const GP_GUIDE_VER = 'ROLE_GUIDE_2026_Q4_V1';
  const GP_REASON = '11/24 Moto さんの決定（答え 5 B）：旧の OJT・成長管理は全部「旧として保存」し、新しい計画は一から作る';
  const GP_PLAN_COLS = 'id,emp_id,emp_name,status,system,grade,type,target_grade,target,strengths,issues,wish,support,next_check,csq4_ver,guide_ver,ver,'
    + 'created_at,created_by_name,updated_at,updated_by_name,closed_at,closed_by_name,close_reason';
  const GP_TASK_COLS = 'id,plan_id,emp_id,title,items,standard,method,opportunity,trainer_emp,trainer_name,checker_emp,checker_name,due,state,'
    + 'mastered_at,mastered_by_name,mastered_basis,ver,created_at,created_by_name,updated_at,updated_by_name';
  const GP_NOTE_COLS = 'id,plan_id,task_id,kind,step,body,at,by_name,by_role';
  const GP_STEPS = ['share', 'demo', 'do', 'check', 'redo'];
  const gpTxt = (v, max, min = 0) => typeof v === 'string' && v.length >= min && v.length <= max;
  const gpDay = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
  async function gpRpc(a, fn, args) {
    const r = await cs4Rpc(a, fn, args);
    if (r.ok !== true) throw cs4Fail(r);
    return r;
  }
  async function gpCtx(a) {
    const C = await cs4Ctx(a);
    C.manage = (p, sys) => !!p && (C.canConfirm(p) || C.canScore(p, sys));
    C.top = a.role === 'ceo' || a.role === 'gm';
    return C;
  }
  async function gpPlans(q) { return cs4Read('gp_plans?' + q + '&select=' + GP_PLAN_COLS + '&order=id.desc&limit=50'); }
  async function gpPlanById(id) {
    if (!cs4Int(id, 1)) throw bad();
    const rows = await cs4Read('gp_plans?id=eq.' + id + '&select=' + GP_PLAN_COLS);
    if (rows === null) throw err('not_installed', 503);
    const r = Array.isArray(rows) ? rows[0] : null;
    if (!r) throw err('not_found', 404);
    return r;
  }
  async function gpTaskById(id) {
    if (!cs4Int(id, 1)) throw bad();
    const rows = await cs4Read('gp_tasks?id=eq.' + id + '&select=' + GP_TASK_COLS);
    if (rows === null) throw err('not_installed', 503);
    const r = Array.isArray(rows) ? rows[0] : null;
    if (!r) throw err('not_found', 404);
    return r;
  }
  async function gpTasksOf(planId) { return (await cs4Read('gp_tasks?plan_id=eq.' + planId + '&select=' + GP_TASK_COLS + '&order=id.asc&limit=100')) || []; }
  // 読める人か：本人・採点できる人・計画の課題の指導者／確認者・退職の人は GM・CEO（読むだけ）
  async function gpRole(C, p, plan) {
    if (p.id === C.me.id) return 'self';
    if (C.manage(p, plan ? plan.system : undefined)) return 'manager';
    if (p.out && C.top) return 'viewer';
    if (plan) {
      const ts = await gpTasksOf(plan.id);
      if (ts.some(t => t.trainer_emp === C.me.id || t.checker_emp === C.me.id)) return 'helper';
    }
    return '';
  }
  function gpPerson(C, id) {
    if (!cs4Id(id)) throw bad();
    const p = C.byId.get(id) || C.all.get(id);
    if (!p) throw err('forbidden', 403);
    return p;
  }
  // 確認者になれる人か（#220 のレビューの P2）：その人が対象の人を採点・確定できる見込み（Career Score Q4 の範囲 cs4Ctx の canScore と同じ決まりを、
  // 社員の表と GM・CEO が確かめた写しで近く決める）。本当の権限はその人のログインで決まるので、ここは「決めても確かめられない人を選ばない」ための守り。
  // 決めた人自身・GM・CEO はいつもよい。Head Chef と経理の範囲は近く決められないので選べない（GM・CEO か自分を選ぶ）。
  function gpCanCheck(C, h, p, sys) {
    if (!h || !p || h.out || p.out || h.id === p.id) return false;
    if (h.id === C.me.id) return C.manage(p, sys);
    if (h.boss) return true;
    if (p.top) return false;
    const hs = [h.store, ...h.support].filter(Boolean), ps = [p.store, ...p.support].filter(Boolean);
    const near = hs.some(x => ps.includes(x));
    if (h.confAm) return near;
    const g = h.confG > 0 ? Math.min(h.gL, h.confG) : 0;   // 確かめた写しの無い人は採点しない（protStores と同じ）
    if (g >= 4) return near && p.known && p.gS < g;
    if (g === 3) {
      const f = (C.A.get(p.id) || {}).system;
      if ((sys !== undefined && sys !== 'G') || (f !== undefined && f !== 'G')) return false;
      return near && !OFFICE_ROLES.includes(p.role) && p.known && p.gS === 2;
    }
    return false;
  }
  // 習得を確かめられるか：採点できる人で、確認者が決まっていればその人か GM・CEO。決めた確認者がもう確かめられない人なら（前の版で選んだ・異動・退職）、ほかの採点できる人も
  function gpCanMaster(C, p, pl, t) {
    if (p.id === C.me.id || !C.manage(p, pl.system)) return false;
    if (C.top || !t.checker_emp || t.checker_emp === C.me.id) return true;
    return !gpCanCheck(C, C.byId.get(String(t.checker_emp)), p, pl.system);
  }
  function gpPlanOut(pl) { return pl ? { ...pl, support: Array.isArray(pl.support) ? pl.support : [] } : null; }
  async function gpBundle(pl) {
    if (!pl) return { plan: null, tasks: [], notes: [] };
    const [ts, ns] = await Promise.all([gpTasksOf(pl.id), cs4Read('gp_notes?plan_id=eq.' + pl.id + '&select=' + GP_NOTE_COLS + '&order=id.desc&limit=300')]);
    return { plan: gpPlanOut(pl), tasks: ts, notes: ns || [] };
  }
  async function gpMe(a) {
    const C = await gpCtx(a);
    const pls = await gpPlans('emp_id=eq.' + encodeURIComponent(C.me.id));
    if (pls === null) return { ok: true, nosql: true };
    const act = pls.find(x => x.status === 'active') || null;
    return { ok: true, me: { emp: C.me.id, name: C.me.name }, ...(await gpBundle(act)),
      closed: pls.filter(x => x.status === 'closed').map(x => ({ id: x.id, closed_at: x.closed_at, close_reason: x.close_reason, system: x.system, grade: x.grade })) };
  }
  async function gpRoster(a) {
    const C = await gpCtx(a);
    const act = await cs4Read('gp_plans?status=eq.active&select=id,emp_id,system,grade,type,target_grade,ver,updated_at&limit=5000');
    if (act === null) return { ok: true, nosql: true, rows: [], helping: [] };
    const byEmp = new Map(act.map(x => [String(x.emp_id), x]));
    const ids = act.map(x => x.id);
    const ts = ids.length ? (await cs4Read('gp_tasks?plan_id=in.(' + ids.join(',') + ')&select=id,plan_id,emp_id,state,due,trainer_emp,checker_emp&limit=10000')) || [] : [];
    const count = pid => { const o = { not_started: 0, in_progress: 0, waiting: 0, retry: 0, mastered: 0, dropped: 0 }; for (const t of ts) if (t.plan_id === pid && o[t.state] !== undefined) o[t.state]++; return o; };
    const rows = [];
    for (const p of C.P) {
      if (p.out || p.id === C.me.id) continue;
      const pl = byEmp.get(p.id);
      if (!C.manage(p, pl ? pl.system : undefined)) continue;
      rows.push({ emp: p.id, name: p.name, store: p.store, title: p.title || '', plan: pl ? { id: pl.id, system: pl.system, grade: pl.grade, type: pl.type, target_grade: pl.target_grade, ver: pl.ver, updated_at: pl.updated_at, counts: count(pl.id) } : null });
    }
    const helping = [];
    for (const t of ts) {
      if (t.trainer_emp !== C.me.id && t.checker_emp !== C.me.id) continue;
      const p = C.byId.get(String(t.emp_id)); if (!p) continue;
      helping.push({ task: t.id, plan: t.plan_id, emp: p.id, name: p.name, state: t.state, due: t.due, as: t.checker_emp === C.me.id ? 'checker' : 'trainer' });
    }
    return { ok: true, rows, helping };
  }
  async function gpGet(a, b) {
    const C = await gpCtx(a);
    const p = gpPerson(C, b.emp);
    const pls = await gpPlans('emp_id=eq.' + encodeURIComponent(p.id));
    if (pls === null) throw err('not_installed', 503);
    let pl = pls.find(x => x.status === 'active') || null;
    if (b.plan !== undefined) { pl = pls.find(x => x.id === b.plan) || null; if (!pl) throw err('not_found', 404); }
    const role = await gpRole(C, p, pl);
    if (!role) throw err('forbidden', 403);
    const bd = await gpBundle(pl);
    if (pl && role === 'manager') bd.tasks = bd.tasks.map(t => ({ ...t, can_master: t.state === 'waiting' && gpCanMaster(C, p, pl, t) }));   // 画面のボタンはサーバーと同じ決まりで出す
    return { ok: true, role, person: { emp: p.id, name: p.name, store: p.store, title: p.title || '', out: !!p.out }, ...bd,
      closed: pls.filter(x => x.status === 'closed').map(x => ({ id: x.id, closed_at: x.closed_at, close_reason: x.close_reason, system: x.system, grade: x.grade })),
      can: { manage: role === 'manager', self: role === 'self' } };
  }
  function gpFields(f, self, sys0) {
    if (!obj(f)) throw bad();
    const out = {};
    const keys = Object.keys(f);
    if (self) { if (keys.length !== 1 || keys[0] !== 'wish' || !gpTxt(f.wish, 2000)) throw bad(); return { wish: f.wish }; }
    for (const k of keys) {
      const v = f[k];
      if (k === 'system') { if (!CS4_SYSTEMS.includes(v)) throw bad(); out.system = v; }
      else if (k === 'grade' || k === 'target_grade') { if (!(v === null || (typeof v === 'string' && /^(G[1-6]|S[1-6]|P[1-6])$/.test(v)))) throw bad(); out[k] = v; }
      else if (k === 'type') { if (!(v === null || gpTxt(v, 40, 1))) throw bad(); out.type = v; }
      else if (k === 'target') { if (!gpTxt(v, 200)) throw bad(); out.target = v; }
      else if (k === 'strengths' || k === 'issues') { if (!gpTxt(v, 2000)) throw bad(); out[k] = v; }
      else if (k === 'next_check') { if (!gpTxt(v, 1000)) throw bad(); out.next_check = v; }
      else if (k === 'support') {
        if (!Array.isArray(v) || v.length > 20) throw bad();
        out.support = v.map(x => {
          if (!obj(x) || Object.keys(x).some(q => !['who', 'when', 'what', 'how'].includes(q))) throw bad();
          const y = {}; for (const q of ['who', 'when', 'what', 'how']) { const s = x[q] === undefined ? '' : x[q]; if (!gpTxt(s, 200)) throw bad(); y[q] = s; }
          return y;
        });
      } else throw bad();
    }
    return out;
  }
  // 系統・等級・型の組み合わせ（Q4 のマスターと同じ：G は G1〜G6 と、その等級の型・S は S1〜S6・Prep は P1〜P6 か空）
  function gpCheckForm(x) {
    const sys = x.system, g = x.grade == null ? null : x.grade;
    if (sys === 'G') { const ws = (CSQ4_MASTER.systems.G.weights || {})[g]; if (!ws || !(typeof x.type === 'string' && Object.prototype.hasOwnProperty.call(ws, x.type))) throw bad(); }
    else if (sys === 'S_CHEF' || sys === 'S_OFFICE') { if (!(typeof g === 'string' && /^S[1-6]$/.test(g)) || x.type != null) throw bad(); }
    else if (sys === 'PREP') { if (!(g === null || /^P[1-6]$/.test(g)) || x.type != null) throw bad(); }
    else throw bad();
  }
  async function gpPlanSave(a, b) {
    const C = await gpCtx(a);
    const p = gpPerson(C, b.emp);
    if (p.out) throw err('forbidden', 403);
    if (b.id === undefined || b.id === null) {
      const f = gpFields(b.f, false);
      if (!C.manage(p, f.system)) throw err('forbidden', 403);
      gpCheckForm({ system: f.system, grade: f.grade === undefined ? null : f.grade, type: f.type === undefined ? null : f.type });
      const r = await gpRpc(a, 'gp_plan_save', { p_id: null, p_expect: null, p_emp: p.id, p_name: p.name, p_f: { ...f, csq4_ver: CS4_VERSION, guide_ver: GP_GUIDE_VER }, ...cs4By(a) });
      return { ok: true, id: r.id, ver: r.ver };
    }
    const pl = await gpPlanById(b.id);
    if (pl.emp_id !== p.id || pl.status !== 'active') throw err('state', 409);
    if (!cs4Int(b.expect, 1)) throw bad();
    const self = p.id === C.me.id;
    if (!self && !C.manage(p, pl.system)) throw err('forbidden', 403);
    const f = gpFields(b.f, self);
    if (!self) {
      const m = { system: pl.system, grade: pl.grade, type: pl.type, ...f };
      if ('system' in f || 'grade' in f || 'type' in f) { gpCheckForm(m); if (!C.manage(p, m.system)) throw err('forbidden', 403); }
      if (Object.keys(f).length === 0) throw bad();
    }
    const r = await gpRpc(a, 'gp_plan_save', { p_id: pl.id, p_expect: b.expect, p_emp: null, p_name: null, p_f: f, ...cs4By(a) });
    return { ok: true, id: r.id, ver: r.ver };
  }
  async function gpClose(a, b) {
    const C = await gpCtx(a);
    const pl = await gpPlanById(b.id);
    const p = gpPerson(C, pl.emp_id);
    if (!(C.manage(p, pl.system) || (p.out && C.top))) throw err('forbidden', 403);
    if (!cs4Int(b.expect, 1)) throw bad();
    if (!gpTxt(b.reason, 1000, 1) || !b.reason.trim()) throw err('reason_required', 400);
    const r = await gpRpc(a, 'gp_plan_close', { p_id: pl.id, p_expect: b.expect, p_reason: b.reason, ...cs4By(a) });
    return { ok: true, id: r.id, ver: r.ver };
  }
  async function gpTaskSave(a, b) {
    const C = await gpCtx(a);
    const pl = await gpPlanById(b.plan);
    const p = gpPerson(C, pl.emp_id);
    if (p.out || !C.manage(p, pl.system)) throw err('forbidden', 403);
    const f = b.f;
    if (!obj(f)) throw bad();
    const out = {};
    const okIds = new Set([...(CS4_ITEMS[pl.system] || []), ...(pl.system === 'PREP' ? CS4_Q : [])]);
    for (const k of Object.keys(f)) {
      const v = f[k];
      if (k === 'title') { if (!gpTxt(v, 200, 1) || !v.trim()) throw bad(); out.title = v; }
      else if (k === 'items') { if (!Array.isArray(v) || v.length > 20 || v.some(x => !okIds.has(x)) || new Set(v).size !== v.length) throw bad(); out.items = v; }
      else if (k === 'standard') { if (!gpTxt(v, 2000)) throw bad(); out.standard = v; }
      else if (k === 'method' || k === 'opportunity') { if (!gpTxt(v, 1000)) throw bad(); out[k] = v; }
      else if (k === 'trainer' || k === 'checker') {
        if (v === null) { out[k + '_emp'] = null; out[k + '_name'] = null; continue; }
        if (!cs4Id(v)) throw bad();
        const h = C.byId.get(v);
        if (!h || h.out || h.id === p.id) throw bad();
        if (k === 'checker' && !gpCanCheck(C, h, p, pl.system)) throw err('checker_cannot_confirm', 400);
        out[k + '_emp'] = h.id; out[k + '_name'] = h.name;
      } else if (k === 'due') { if (!(v === null || gpDay(v))) throw bad(); out.due = v; }
      else throw bad();
    }
    if (b.id === undefined || b.id === null) {
      if (!out.title) throw bad();
      const r = await gpRpc(a, 'gp_task_save', { p_plan_id: pl.id, p_id: null, p_expect: null, p_f: out, ...cs4By(a) });
      return { ok: true, id: r.id, ver: r.ver };
    }
    if (!cs4Int(b.expect, 1) || Object.keys(out).length === 0) throw bad();
    const t0 = await gpTaskById(b.id);
    if (t0.plan_id !== pl.id) throw err('not_found', 404);
    const r = await gpRpc(a, 'gp_task_save', { p_plan_id: pl.id, p_id: t0.id, p_expect: b.expect, p_f: out, ...cs4By(a) });
    return { ok: true, id: r.id, ver: r.ver };
  }
  async function gpTaskAct(a, b) {
    const C = await gpCtx(a);
    const t0 = await gpTaskById(b.id);
    const pl = await gpPlanById(t0.plan_id);
    const p = gpPerson(C, pl.emp_id);
    if (!['start', 'ask', 'retry', 'master', 'reopen', 'drop'].includes(b.act) || !cs4Int(b.expect, 1)) throw bad();
    if (b.note !== undefined && b.note !== null && !gpTxt(b.note, 2000)) throw bad();
    if (p.out) throw err('forbidden', 403);
    const self = p.id === C.me.id, mgr = C.manage(p, pl.system);
    const trainer = t0.trainer_emp === C.me.id, checker = t0.checker_emp === C.me.id;
    let ok = false;
    if (b.act === 'start' || b.act === 'ask') ok = self || trainer || checker || mgr;
    else if (b.act === 'retry') ok = trainer || checker || mgr;
    else if (b.act === 'master') ok = gpCanMaster(C, p, pl, t0);   // 本人は確かめない。確認者が決まっていればその人か GM・CEO（その人がもう確かめられなければほかの採点できる人も）
    else ok = mgr;   // reopen・drop
    if (!ok) throw err('forbidden', 403);
    const note = typeof b.note === 'string' ? b.note : null;
    if (['retry', 'master', 'reopen', 'drop'].includes(b.act) && !(note && note.trim())) throw err('reason_required', 400);
    const r = await gpRpc(a, 'gp_task_act', { p_id: t0.id, p_expect: b.expect, p_act: b.act, p_note: note, ...cs4By(a) });
    return { ok: true, id: r.id, ver: r.ver, state: r.state };
  }
  async function gpNote(a, b) {
    const C = await gpCtx(a);
    const pl = await gpPlanById(b.plan);
    const p = gpPerson(C, pl.emp_id);
    if (p.out) throw err('forbidden', 403);
    if (!gpTxt(b.body, 2000, 1) || !b.body.trim()) throw bad();
    if (!(b.step === undefined || b.step === null || GP_STEPS.includes(b.step))) throw bad();
    let t0 = null;
    if (b.task !== undefined && b.task !== null) { t0 = await gpTaskById(b.task); if (t0.plan_id !== pl.id) throw err('not_found', 404); }
    let kind = '';
    if (p.id === C.me.id) kind = 'self';
    else if (C.manage(p, pl.system)) kind = 'manager';
    else if (t0 && t0.checker_emp === C.me.id) kind = 'checker';
    else if (t0 && t0.trainer_emp === C.me.id) kind = 'trainer';
    if (!kind) throw err('forbidden', 403);
    if (kind === 'manager' && t0 && (t0.checker_emp === C.me.id)) kind = 'checker';
    else if (kind === 'manager' && t0 && (t0.trainer_emp === C.me.id)) kind = 'trainer';
    const r = await gpRpc(a, 'gp_note_add', { p_plan_id: pl.id, p_task_id: t0 ? t0.id : null, p_kind: kind, p_step: b.step || null, p_body: b.body, ...cs4By(a) });
    return { ok: true, id: r.id, kind };
  }
  async function gpLegacy(a, b) {
    const C = await gpCtx(a);
    const cols = 'id,src_key,src_part,emp_id,emp_name,data,src_updated_at,decision,reason,copied_at';
    if (b.emp !== undefined) {
      const p = gpPerson(C, b.emp);
      if (!(p.id === C.me.id || C.manage(p) || (p.out && C.top))) throw err('forbidden', 403);
      const rows = await cs4Read('gp_legacy?emp_id=eq.' + encodeURIComponent(p.id) + '&select=' + cols + '&order=id.asc&limit=500');
      if (rows === null) return { ok: true, nosql: true, rows: [] };
      return { ok: true, rows };
    }
    if (!C.top) throw err('forbidden', 403);
    const rows = await cs4Read('gp_legacy?select=' + cols + '&order=id.asc&limit=5000');
    if (rows === null) return { ok: true, nosql: true, rows: [] };
    return { ok: true, rows };
  }
  async function gpCopy(a) {
    await pvMgr(a);
    const r = await cs4Rpc(a, 'gp_legacy_copy', { p_via: 'fn', p_reason: GP_REASON, p_by_emp: a.emp || null, p_by_name: a.name || null });
    if (!Number.isSafeInteger(r.run)) throw err('db', 500);
    return { ok: true, report: r };
  }

  // v1260（UI案113）：棚卸しの前倒し。GM だけ（CEO もできない）。前倒しできるのは今月（ハワイ時間）で 25 日より前のときだけ。元に戻すのはいつでも
  async function invUnlock(a, b) {
    if (!INV_UNLOCK_ROLES.includes(a.role)) throw err('forbidden', 403);
    const store = typeof b.store === 'string' ? b.store : '', ym = typeof b.ym === 'string' ? b.ym : '';
    if (!/^[A-Za-z0-9_-]{1,20}$/.test(store) || !/^20\d\d-(0[1-9]|1[0-2])$/.test(ym) || typeof b.on !== 'boolean') throw bad();
    const reason = b.reason === undefined || b.reason === null ? '' : (typeof b.reason === 'string' ? b.reason.trim() : null);
    if (reason === null || reason.length > 200) throw bad();
    const st = await rest('stores?select=id&id=eq.' + encodeURIComponent(store));
    if (!Array.isArray(st) || !st.some(r => r && r.id === store)) throw err('not_found', 404);
    const today = iuHstYmd(now());
    if (b.on && !(ym === today.slice(0, 7) && today < ym + '-' + INV_START_DAY)) throw err('state', 409);
    for (let i = 0; i < 4; i++) {
      const rows = await rest('app_state?select=value,updated_at&key=eq.' + IU_KEY);
      const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
      const t = now(), tag = Math.random().toString(36).slice(2, 8) || 'x';
      const v = iuNext(row && obj(row.value) ? row.value : {}, store, ym, b.on, a, t, reason, tag);
      if (!v) return { ok: true, same: true, value: row && obj(row.value) ? row.value : {}, updated_at: row ? row.updated_at : null };
      try {
        const w = await writeRow(IU_KEY, v, row ? { exists: true, updated_at: row.updated_at } : { exists: false }, a);
        return { ok: true, value: v, updated_at: w.updated_at };
      } catch (e) { if (e && e.code === 'conflict' && i < 3) continue; throw e; }
    }
    throw err('conflict', 409);
  }

  // ---- v1269（UI案117・Moto さん 12/16 の 7「はい 保存してください」）：利益の入った会計 PL・確定の印・取込の履歴・経営数値計画書（年間 KGI・目標率）。
  //   CEO・GM だけ（SS_FULL_ROLES）。だれ・いつは関数が付ける（アプリの送った名前・役割は使わない）。表と関数は SQL 20270103090000（pl_*）。
  //   SQL がまだ（404）なら not_installed。形の細かい確かめは SQL がする（1 つでも違えば何も書かない＝400 bad_value）。中身はログに出さない。
  const PL_KEY_RE = /^[A-Za-z0-9_-]{1,20}([+][A-Za-z0-9_-]{1,20}){0,3}$/, PL_YM_RE = /^20\d\d-(0[1-9]|1[0-2])$/, PL_SHA_RE = /^([0-9a-f]{64})?$/;
  const plTop = a => { if (!SS_FULL_ROLES.includes(a.role)) throw err('forbidden', 403); };
  const plYearOf = v => { if (!Number.isSafeInteger(v) || v < 2020 || v > 2100) throw bad(); return v; };
  const plFile = b => { const f = b.file === undefined || b.file === null ? '' : b.file, h = b.sha === undefined || b.sha === null ? '' : b.sha;
    if (typeof f !== 'string' || f.length > 200 || typeof h !== 'string' || !PL_SHA_RE.test(h)) throw bad(); return { p_file: f, p_sha: h }; };
  const plOk = r => { if (!(r && r.ok === true)) throw err('db', 500); return r; };
  async function plYear(a, b) {
    plTop(a);
    return plOk(await cs4Rpc(a, 'pl_year', { p_year: plYearOf(b.year) }));
  }
  async function plPut(a, b) {
    plTop(a);
    const rows = b.rows;
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > 400) throw bad();
    // base（v1269 の直し・Codex #287 の P1-3）：その店月の今の版（無ければ 0）。付けた行は版が違えば書かない（端末の PL をサーバーへ送るとき）
    const plBase = v => v === undefined || (Number.isSafeInteger(v) && v >= 0 && v <= 999999999);
    for (const x of rows) if (!obj(x) || typeof x.store !== 'string' || !PL_KEY_RE.test(x.store) || typeof x.ym !== 'string' || !PL_YM_RE.test(x.ym) || typeof x.prov !== 'boolean' || !obj(x.rec) || !plBase(x.base)) throw bad();
    return plOk(await cs4Rpc(a, 'pl_put2', { p_rows: rows.map(x => ({ store: x.store, ym: x.ym, prov: x.prov, rec: x.rec, ...(x.base !== undefined ? { base: x.base } : {}) })), ...plFile(b), ...cs4By(a) }));
  }
  async function plConfirm(a, b) {
    plTop(a);
    const items = b.items, reason = b.reason === undefined || b.reason === null ? '' : b.reason;
    if (!Array.isArray(items) || items.length < 1 || items.length > 200 || typeof reason !== 'string' || reason.length > 300) throw bad();
    // mver・cver（v1269 の直し・Codex #287 の P1-1）：画面が読んだその店月の PL の版と確定の印の版（無ければ 0）。今の版と違えば SQL は何も書かない → 409 conflict（ids に店|月）
    const ver = (v, min) => Number.isSafeInteger(v) && v >= min && v <= 999999999;
    for (const x of items) if (!obj(x) || typeof x.store !== 'string' || !PL_KEY_RE.test(x.store) || typeof x.ym !== 'string' || !PL_YM_RE.test(x.ym) || typeof x.final !== 'boolean'
      || !ver(x.mver, 1) || !ver(x.cver, 0)
      || (x.note !== undefined && x.note !== null && (typeof x.note !== 'string' || x.note.length > 300))) throw bad();
    const r = await cs4Rpc(a, 'pl_confirm2', { p_items: items.map(x => ({ store: x.store, ym: x.ym, final: x.final, mver: x.mver, cver: x.cver, ...(typeof x.note === 'string' ? { note: x.note } : {}) })), p_reason: reason, ...cs4By(a) });
    if (r.ok === false && r.error === 'stale') { const e = err('conflict', 409); e.ids = (Array.isArray(r.rows) ? r.rows : []).filter(obj).map(x => String(x.store) + '|' + String(x.ym)); throw e; }
    return plOk(r);
  }
  async function plPlanPut(a, b) {
    plTop(a);
    // base（Codex #287 2d5fec6 の P2）：画面が読んだその年の計画の版（無ければ 0）。違えば SQL は何も書かない → 409 conflict
    if (!obj(b.data) || !obj(b.data.stores) || !Number.isSafeInteger(b.base) || b.base < 0 || b.base > 999999999) throw bad();
    const r = await cs4Rpc(a, 'pl_plan_put2', { p_year: plYearOf(b.year), p_data: b.data, p_base: b.base, ...plFile(b), ...cs4By(a) });
    if (r && r.ok === false && r.error === 'stale') { const e = err('conflict', 409); e.ids = [String(b.year)]; throw e; }
    return plOk(r);
  }

  const ACTIONS = { pull, get, put, hist: csHist, pin_check: pinCheck, pin_set: pinSet, hr_get: hrGet, hr_op: hrOp, hr_match: hrMatch, pii_get: piiGet, pii_op: piiOp, card_match: cardMatch, tcf_status: tcfStatus, change_log: clGet, labor: ltGet, pv_get: pvGet, pv_full: pvFull, pv_save: pvSave, pv_log: pvLog, aff_get: affGet, aff_full: affFull, aff_save: affSave,
    cs4_me: cs4Me, cs4_roster: cs4Roster, cs4_get: cs4Get, cs4_assign: cs4Assign, cs4_start: cs4Start, cs4_reeval: cs4Reeval, cs4_save: cs4Save, cs4_act: cs4Act,
    cs4_req: cs4Req, cs4_answer: cs4Answer, cs4_hist: cs4Hist, cs4_copy: cs4Copy,
    cs4_self_start: cs4SelfStart, cs4_self_save: cs4SelfSave, cs4_self_submit: cs4SelfSubmit,   // v1246：本人評価（cs4self:1）
    cs_set_list: csSetList, cs_set_get: csSetGet, cs_set_save: csSetSave, cs_set_migrate: csSetMigrate,   // v1246：キャリア設定（csset:1・CEO・GM だけ）
    cs_set_preview: csSetPreview,   // v1247：保存の前の確かめ（csset2:1）
    gp_me: gpMe, gp_roster: gpRoster, gp_get: gpGet, gp_plan_save: gpPlanSave, gp_close: gpClose, gp_task_save: gpTaskSave, gp_task_act: gpTaskAct,
    gp_note: gpNote, gp_legacy: gpLegacy, gp_copy: gpCopy,   // キャリア・育成 A-2（gpfn:1）
    inv_unlock: invUnlock,   // v1260：棚卸しの前倒し（invul:1・GM だけ）
    pl_year: plYear, pl_put2: plPut, pl_confirm2: plConfirm, pl_plan_put2: plPlanPut };   // v1269：会計 PL の置き場所（plfn:1・CEO・GM だけ）。書くのは新しい名前だけ（plfn2:1・前の名前 pl_put などは unknown_action）
  const CODES = { forbidden: 403, bad_value: 400, conflict: 409, locked: 429, gone: 410, not_found: 404, not_installed: 503,
    no_emp: 403, state: 409, not_complete: 409, open_requests: 409, reason_required: 400, no_assign: 409, published: 409, open: 409, too_many: 409, checker_cannot_confirm: 400,
    self_missing: 409, self_done: 409, not_target: 409, overlap: 409 };   // v1246：本人評価・キャリア設定   // no_emp 以降は Career Score Q4（段階 3-1）

  return async function handle(req) {
    const origin = req.headers.get('origin');
    if (origin && !origins.includes(origin)) return new Response(JSON.stringify({ error: 'origin', fn: 1 }), { status: 403 });
    const cors = origin ? { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization, apikey, content-type, x-fp-actor', 'access-control-allow-methods': 'POST, OPTIONS', vary: 'origin' } : {};
    // 答えにはいつも fn:1（アプリは fn の無い答え（ゲートウェイの 401・関数が無い 404 など）を「関数が使えない」とみなす）
    // csfn:1＝Career Score も扱う関数（v1140）。アプリは csfn の無い答えを「前の版の関数」とみなし、Career Score を今までどおり REST で
    //（取り込みの答えの Career Score の部分は cs。名前を分けている）
    // swfn:1＝決めた人だけが書ける設定（v1141）も扱う関数。アプリは swfn の無い答えを前の版とみなし、その設定を今までどおり REST で書く
    // hrfn:1＝採用（応募者・不採用ログ）とお悩み相談室（v1142）も扱う関数。アプリは hrfn の無い答えを前の版とみなし、今までどおり REST で
    // sw2:1＝v1143 の設定（GM・CEO だけが変える賞与・Career Score の設定）も扱う。アプリは sw2 の無い答えを前の版とみなし、その設定を今までどおり REST で書く
    // piifn:1＝従業員の個人の欄（v1144）も扱う。アプリは piifn の無い答えを前の版とみなし、その欄を今までどおり従業員の表に書く
    // ghfn:1＝グレード履歴（v1145）も扱う。アプリは ghfn の無い答えを前の版とみなし、グレード履歴を今までどおり REST で書く
    // tpfn:1＝Tip Rate・プレップ（v1146）も扱う。アプリは tpfn の無い答えを前の版とみなし、その 2 つを今までどおり REST で書く
    // scfn:1＝Tip の期間の確定・注意ログ（v1147）も扱う。アプリは scfn の無い答えを前の版とみなし、その 2 つを今までどおり REST で読み書きする
    // gbfn:1＝グレード履歴・賞与の個人設定・G3 の職種を読む範囲（v1148）も扱う。アプリは gbfn の無い答えを前の版とみなし、その 3 つを今までどおり REST で読む
    // clfn:1＝変更の記録（v1151）を読める（change_log）・書き込みに確かめた人を付ける。アプリは clfn の無い答えを前の版とみなし、記録のタブで「関数を v1151 に」と出す
    // ntfn:1＝通知（v1152）を読み書きする（nt）。アプリは ntfn の無い答えを前の版とみなし、通知を今までどおり REST で読み書きする
    // ltfn:1＝人件費の合計（v1192・labor）を出す。アプリは ltfn の無い答え（unknown_action）を前の版とみなし、10 分は端末で数える
    // affn:1＝所属の確認（v1195・aff_get・aff_full・aff_save）を扱う。アプリは affn の無い答えを前の版とみなし、「所属の確認」で「関数を v1195 に」と出す
    // pvfn:1＝画面の表示の設定（v1193・pv_get など）を扱う。アプリは pvfn の無い答え（unknown_action）を前の版とみなし、画面を今までの決まりで出す
    // gpfn:1＝キャリア・育成 A-2（育成計画・OJT・旧の記録の写し・gp_*）を扱う。アプリは gpfn の無い答え（unknown_action）を前の版とみなし、育成計画のタブで「関数がまだ」と出す
    // cs4fn:1＝Career Score 2026 Q4（新制度・cs4_*）を扱う（段階 3-1）。アプリは cs4fn の無い答え（unknown_action）を前の版とみなし、新しい評価の画面を出さない
    // cs4self:1＝本人評価（v1246・cs4_self_*）・csset:1＝キャリア設定（v1246・cs_set_*）を扱う。アプリはそれの無い答えを前の版とみなし、本人評価・キャリア設定の画面で「関数がまだ」と出す
    // cstab:1＝v1248（Career Score のタブの対象区分 cs_tab_cfg を GM・CEO だけが書ける）。アプリはこれの無い答えのあいだは保存しない
    // invul:1＝v1260（棚卸しの前倒し inv_unlock を GM だけが書く）。アプリはこれの無い答えを前の版とみなし、前倒しを送らない
    // plfn:1＝v1269（会計 PL の置き場所・pl_year・pl_put・pl_confirm・pl_plan_put を CEO・GM だけが使う）。アプリはこれの無い答えを前の版とみなし、PL をこの端末だけに持つ（今までどおり）
    // plfn2:1＝v1269 の直し（Codex #287）：書く操作は pl_put2・pl_confirm2・pl_plan_put2（SQL も同じ名前）。確定・暫定は画面が読んだ版（mver・cver）、計画は版（base）と照らす・取り込みの行に base。
    //   前の関数（v22）はこの名前を知らない（unknown_action・何も書かない）。前の SQL には新しい名前が無い（not_installed・何も書かない）
    // csset2:1＝v1247（保存の前の確かめ cs_set_preview・外れるグレード履歴の記録を replaced に残す・1 人だけ写す）。アプリはそれの無い答えを前の版とみなし、確かめずに保存する（v1246 と同じ）
    const json = (v, s = 200) => new Response(JSON.stringify({ ...v, fn: 1, csfn: 1, swfn: 1, hrfn: 1, sw2: 1, piifn: 1, ghfn: 1, tpfn: 1, scfn: 1, gbfn: 1, clfn: 1, ntfn: 1, ltfn: 1, pvfn: 1, affn: 1, cs4fn: 1, gpfn: 1, cs4self: 1, csset: 1, csset2: 1, cstab: 1, invul: 1, plfn: 1, plfn2: 1 }), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST') return json({ error: 'method' }, 405);
    let body;
    try { const t = await req.text(); if (t.length > 8000000) return json({ error: 'too_large' }, 413); body = JSON.parse(t || '{}'); } catch { return json({ error: 'bad_json' }, 400); }
    if (!obj(body)) return json({ error: 'bad_json' }, 400);
    // v1144：店ごとの保険料の合計は、ログインを確かめずに返す（店舗の PIN のタブレットでも人件費が今と同じに。人ごとの額は返さない）
    if (body.action === 'ins_totals') {
      try { return json(await insTotals()); } catch (e) { console.error('secure-state', 'ins_totals', safeErr(e)); return json({ error: 'error' }, 500); }
    }
    // v1197（UI案96 の 6B）：店のタブレットの列（画面の表示）は、ログインを確かめずに返す（店舗の PIN のタブレットのため・列だけ）
    if (body.action === 'pv_tab') {
      try { return json(await pvTab()); } catch (e) { console.error('secure-state', 'pv_tab', safeErr(e)); return json({ error: 'error' }, 500); }
    }
    // v1152：通知。ログインを確かめられない端末（店舗の PIN のタブレット・PIN が初期の人）は足すだけ（読めない・印を付けられない）
    if (body.action === 'nt') {
      try {
        const a0 = await actorOf(req, body);
        if (a0.err) return json({ error: a0.err }, 503);
        if (a0.deny) {
          const marks = (Array.isArray(body.read) && body.read.length) || (Array.isArray(body.ack) && body.ack.length);
          if (marks || !Array.isArray(body.add) || !body.add.length) { console.warn('secure-state unauthorized', 'nt', a0.deny); return json({ error: 'unauthorized' }, 401); }
          return json(await ntOp(null, body));
        }
        return json(await ntOp({ ...a0, ...fpDevice(req) }, body));
      } catch (e) {
        const code = e && e.code && CODES[e.code] ? e.code : '';
        if (code) return json({ error: code }, CODES[code]);
        console.error('secure-state', 'nt', safeErr(e));
        return json({ error: 'error' }, 500);
      }
    }
    const fn = Object.prototype.hasOwnProperty.call(ACTIONS, body.action) ? ACTIONS[body.action] : null;
    if (!fn) return json({ error: 'unknown_action' }, 400);
    try {
      const a0 = await actorOf(req, body);
      if (a0.err) return json({ error: a0.err }, 503);
      if (a0.deny) { console.warn('secure-state unauthorized', body.action, a0.deny); return json({ error: 'unauthorized' }, 401); }
      const a = { ...a0, ...fpDevice(req) };   // v1151：端末の印・種類（変更の記録だけに使う。権限には使わない）
      return json(await fn(a, body));
    } catch (e) {
      const code = e && e.code && CODES[e.code] ? e.code : '';
      if (code) return json({ error: code, ...(Array.isArray(e.ids) ? { ids: e.ids } : {}), ...(Array.isArray(e.overlap) ? { overlap: e.overlap } : {}) }, CODES[code]);   // v1246：キャリア設定の重なり   // v1195：aff_save の conflict は違った人を返す
      console.error('secure-state', body.action, safeErr(e));
      return json({ error: 'error' }, 500);
    }
  };
}
