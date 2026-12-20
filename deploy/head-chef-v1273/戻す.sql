-- v1273 Head Chef Dashboard と Head Chef レビュー：取り消し（20270108090000_mr_head_chef.sql で足した表と関数だけを消します）。
-- 中間レビュー（mr_reviews など）・前の月間行動計画（app_state の cc_plans など）・ほかの表には触れません。
-- 巡回の記録・Head Chef レビュー（下書き）・提出版・返信・設定（配点・内訳・期限）・操作の記録が 1 件でもあるときは、
-- 何も消さずに止まります（消す前に Moto さんに確認する）。
-- アプリを v1272 に戻すだけなら、この SQL は要りません（v1272 のアプリはこの表と関数を使いません）。
-- 確かめと削除を 1 つのブロックにしているので、どの実行方法でも「止まったのに消えた」にはなりません。2 回流しても同じ。
do $$ begin
 if to_regclass('public.mr_hc_patrols') is not null then   -- 表があるときだけ中を読む（無い表を同じ式で読むと止まる）
  if exists (select 1 from public.mr_hc_patrols) then raise exception '巡回の記録があるので止めました（mr_hc_patrols）。消す前に Moto さんに確認してください。'; end if;
 end if;
 if to_regclass('public.mr_hc_reviews') is not null then   -- 表があるときだけ中を読む（無い表を同じ式で読むと止まる）
  if exists (select 1 from public.mr_hc_reviews) then raise exception 'Head Chef レビューがあるので止めました（mr_hc_reviews）。消す前に Moto さんに確認してください。'; end if;
 end if;
 if to_regclass('public.mr_hc_submissions') is not null then   -- 表があるときだけ中を読む（無い表を同じ式で読むと止まる）
  if exists (select 1 from public.mr_hc_submissions) then raise exception '提出版があるので止めました（mr_hc_submissions）。消す前に Moto さんに確認してください。'; end if;
 end if;
 if to_regclass('public.mr_hc_replies') is not null then   -- 表があるときだけ中を読む（無い表を同じ式で読むと止まる）
  if exists (select 1 from public.mr_hc_replies) then raise exception '返信があるので止めました（mr_hc_replies）。消す前に Moto さんに確認してください。'; end if;
 end if;
 if to_regclass('public.mr_hc_settings') is not null then   -- 表があるときだけ中を読む（無い表を同じ式で読むと止まる）
  if exists (select 1 from public.mr_hc_settings) then raise exception '設定（配点・内訳・期限）があるので止めました（mr_hc_settings）。消す前に Moto さんに確認してください。'; end if;
 end if;
 if to_regclass('public.mr_hc_events') is not null then   -- 表があるときだけ中を読む（無い表を同じ式で読むと止まる）
  if exists (select 1 from public.mr_hc_events) then raise exception '操作の記録があるので止めました（mr_hc_events）。消す前に Moto さんに確認してください。'; end if;
 end if;
 -- 関数（表の型を引数に持つものは、表があるときだけ）
 drop function if exists public.mr_hc_deadline_save(jsonb), public.mr_hc_unconfirm(jsonb), public.mr_hc_confirm(jsonb), public.mr_hc_post(jsonb),
  public.mr_hc_review_submit(jsonb), public.mr_hc_review_save(jsonb), public.mr_hc_review_get(jsonb), public.mr_hc_review_list(jsonb),
  public.mr_hc_deadlines(text), public.mr_hc_snap_ok(jsonb,text), public.mr_hc_missing(jsonb), public.mr_hc_body_ok(jsonb), public.mr_hc_data(jsonb),
  public.mr_hc_settings_save(jsonb), public.mr_hc_stamp(), public.mr_hc_setting_json(text), public.mr_hc_split_ok(jsonb), public.mr_hc_score_ok(jsonb),
  public.mr_hc_patrol_delete(jsonb), public.mr_hc_patrol_save(jsonb), public.mr_hc_closed(uuid,uuid), public.mr_hc_extra_ok(jsonb),
  public.mr_hc_event(text,text,jsonb), public.mr_hc_ver(jsonb), public.mr_hc_store_ok(text), public.mr_hc_num(jsonb,numeric,numeric),
  public.mr_hc_str(jsonb,integer,boolean), public.mr_hc_ym_ok(text);
 if to_regclass('public.mr_hc_patrols') is not null then drop function if exists public.mr_hc_patrol_json(public.mr_hc_patrols); end if;
 if to_regclass('public.mr_hc_reviews') is not null then
  drop function if exists public.mr_hc_review_info(public.mr_hc_reviews);
  if to_regclass('public.mr_members') is not null then drop function if exists public.mr_hc_review_row(text,public.mr_members); end if;
 end if;
 -- 表（ここまで来たときは全部空。mr_hc_events の番号の列は表といっしょに消える）
 drop table if exists public.mr_hc_replies, public.mr_hc_submissions, public.mr_hc_reviews, public.mr_hc_patrols, public.mr_hc_settings, public.mr_hc_events;
end $$;
