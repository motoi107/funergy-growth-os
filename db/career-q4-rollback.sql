-- v1246 を戻す（困ったときだけ）。先に関数 secure-state を前の 1 ファイル（deploy/s-grade-perm-v1243/3_関数_secure-state_index.ts）に戻してから流す。
-- 本人評価の段と、キャリア設定の関数だけ外す。表・列・記録（本人の回答・キャリア設定・変更の記録）は消さない（もう一度入れると、そのまま使える）。
-- csq4_eval_act と csq4_eval_reeval は 20261214090000 の形に戻す（本人評価の確かめを外す）：20261214090000_csq4.sql のその 2 つの関数をもう一度流す。
do $$
declare f text;
begin
  foreach f in array array['csq4_self_start(text,text,text,integer,jsonb,text,text)', 'csq4_self_save(bigint,integer,jsonb,jsonb,jsonb,text,text)',
    'csq4_self_submit(bigint,integer,boolean,text,text)', 'career_settings_save(jsonb,text,text,text,text)', 'career_settings_import(jsonb,text,text,text)',
    'career_settings_sync_q4(text[],text,text,text,text)'] loop
    execute format('drop function if exists public.%s', f);
  end loop;
end $$;
