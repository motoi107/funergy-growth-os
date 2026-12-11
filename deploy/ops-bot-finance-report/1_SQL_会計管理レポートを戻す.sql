-- 会計管理レポート（決済取消・Unpaid）を毎朝 LINE の本部業務連絡GR へ戻す（FTM に切り替えるまでのつなぎ）
-- 本番に流すのは Moto さんの OK のあと。勤怠の予定（ops-bot-morning-summary）は変えない。
-- 08:02 HST（18:02 UTC）。08:07・08:12 は同じ日の予約（morning-report:finance:<日>）があれば送らないやり直し。
-- 当月 1 日〜昨日の取得（会計を含む）が全店そろい、失敗 0 の日だけ呼ぶ。
-- 鍵は呼ぶときに bot_settings から読む（この SQL に値は書かない）。
select cron.schedule('ops-bot-morning-finance','2,7,12 18 * * *',$cron$
with ready as materialized (select public.bot_morning_snapshot(now()) as v)
select net.http_post(
  url := 'https://tgbhgxzehzeouopklhje.supabase.co/functions/v1/ops-bot',
  headers := jsonb_build_object('Content-Type','application/json','x-bot-worker-key',(select value->>'key' from public.bot_settings where key='worker')),
  body := jsonb_build_object('action','worker','mode','morning_summary','category','finance'),
  timeout_milliseconds := 120000)
from ready
where (v->>'day')::date = (now() at time zone 'Pacific/Honolulu')::date
  and (v->>'active_stores')::int > 0
  and (v->>'expected')::int > 0
  and (v->>'ok')::int = (v->>'expected')::int
  and (v->>'failed')::int = 0
  and (v->>'finance_ok')::int = (v->>'expected')::int
  and (select coalesce((value->>'enabled')::boolean,false) from public.bot_settings where key='morning_summary')
  and (select coalesce((value->>'finance_enabled')::boolean,false) from public.bot_settings where key='worker');
$cron$);
