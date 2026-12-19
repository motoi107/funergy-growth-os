-- 段階 3（v1264・FTM の立替・ガソリン代）の SQL（supabase/migrations/20261230090000_ftm_reimburse.sql）を戻す。
-- 先に関数 ftm-expense を段階 2 の版（deploy/invoice-ftm-receipts-v1262/4_関数_ftm-expense_index.ts）に戻してから流します。
-- FTM の立替・ガソリン代が 1 件でも届いていれば止まります（何も変えません）。そのときは受付を止める（invoice_settings の ftm_reimburse を
-- enabled: false）だけにしてください。届いた申請は今までの申請と同じに経理が確かめ、払えます。
-- 戻すもの：Funergy＋ の中の FTM の印（ボタンの決まり・表の守り）・食材の立替の買い出し（wr_food_purchase）・関数・表・設定。
-- ss_guard_key は v1260（20261227090000）の中身に戻ります（wr_food_purchase の行も消すので、公開の鍵で書ける行は残りません）。
do $$ begin
 if to_regclass('public.wr_ftm') is not null and exists (select 1 from public.wr_ftm) then
  raise exception 'STOP: FTM の立替・ガソリン代が届いています（何も変えていません）。受付を止めるだけにしてください';
 end if;
 if exists (select 1 from public.wr_requests where payload->>'src' = 'ftm') then
  raise exception 'STOP: FTM の申請があります（何も変えていません）。受付を止めるだけにしてください';
 end if;
end $$;

drop trigger if exists wr_ftm_guard_trg on public.wr_requests;
drop trigger if exists wr_ftm_food on public.wr_requests;

-- 20261213090000 の中身
create or replace function public.wr_actions(a jsonb, r public.wr_requests) returns text[]
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare o text[] := public.wr_actions_v0(a, r); c boolean; v_gm boolean := (a->>'role') in ('ceo','gm'); v_mine boolean;
begin
 if not public.ar_on(r) or r.status <> 'pending' then return o; end if;
 -- 承認待ちの承認・差し戻し・却下・重複の確認は、ルートで決める（今までの「GM が残りの段を代わりに」はしない）
 o := array(select x from unnest(o) x where x not in ('approve','return','reject','dup_ok'));
 v_mine := public.wr_is_mine(a, r);
 c := public.ar_can_approve(a, r) is not null;
 if c then o := o || 'approve'::text; end if;
 if (c or v_gm) and not v_mine then
  if public.ar_can_return(r) then o := o || 'return'::text; end if;
  o := o || 'reject'::text;
 end if;
 if cardinality(r.dup_codes) > 0 and r.dup_ok_at is null and not v_mine and r.kind in ('mileage','reimburse','expense_pre','lost')
    and (c or v_gm or public.wr_is_acct(a)) then o := o || 'dup_ok'::text; end if;
 return o;
end $$;


create or replace function public.ss_guard_key(k text) returns boolean
language sql immutable parallel safe set search_path = public, pg_temp as $$
  select coalesce(k in ('mileage_config', 'career_cfg',
                        'cs_criteria', 'bonus_coef', 'bonus_coef_rng', 'bonus_track', 'bonus_eval_rule', 'bonus_eval_ovr', 'cs_strength_rule', 'cs_guide',
                        'grade_hist',
                        'tip_requests', 'prep_tables', 'prep_certs',
                        'md_all_viewers_gm',
                        'cs_tab_cfg',
                        'inv_unlock')
                  or (char_length(k) > 17 and left(k, 17) = 'spl_tip_requests_'), false)
$$;
comment on function public.ss_guard_key(text) is
  'v1260: app_state の、公開の鍵で書けないキー（読むのは今までどおり）。関数 secure-state の swIsKey・tpIsKey と同じ決まり（v1141 の 2 つ＋v1143 の 8 つ＋v1145 のグレード履歴＋v1146 の Tip Rate・プレップ＋v1192 の md_all_viewers_gm＋v1248 の cs_tab_cfg＋v1260 の inv_unlock）。';
revoke all on function public.ss_guard_key(text) from public;
grant execute on function public.ss_guard_key(text) to anon, authenticated, service_role;

delete from public.app_state where key = 'wr_food_purchase';
delete from public.invoice_settings where key = 'ftm_reimburse';

drop function if exists public.wr_ftm_guard();
drop function if exists public.wr_ftm_food_trg();
drop function if exists public.wr_ftm_food_publish(text[]);
drop function if exists public.wr_ftm_food_month(text);
drop function if exists public.wr_ftm_withdraw(jsonb);
drop function if exists public.wr_ftm_pin(jsonb);
drop function if exists public.wr_ftm_fail(jsonb);
drop function if exists public.wr_ftm_done(jsonb);
drop function if exists public.wr_ftm_begin(jsonb);
drop function if exists public.wr_ftm_config(jsonb);
drop function if exists public.wr_ftm_status(jsonb);
drop function if exists public.wr_ftm_state(public.wr_ftm);
drop function if exists public.wr_ftm_refused(public.wr_ftm);
drop function if exists public.wr_ftm_try(jsonb);
drop function if exists public.wr_ftm_apply(jsonb, jsonb);
drop function if exists public.wr_ftm_input(jsonb);
drop function if exists public.wr_ftm_setting();
drop function if exists public.wr_ftm_purpose(public.invoice_expense_categories);
drop function if exists public.wr_ftm_mileage_purposes();
drop table if exists public.wr_ftm;
