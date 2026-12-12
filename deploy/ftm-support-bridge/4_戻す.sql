-- FTM 案件連携（Funergy＋ 側）を戻す。
-- (1) 止めるだけ（記録は残す・あとで再開できる）
select ftm_support_int.set_enabled(false);
select cron.unschedule(jobid) from cron.job where jobname='ftm-support-bridge';

-- (2) 取り除く（入れる前に戻す）。必要なときだけ、(1) のあとに流す。
-- bot_events の試しの知らせを止める仕掛け（ftm_trial_notice_hold）も一緒に消える。
-- 案件（bot_cases）と履歴（bot_events の ftm_completion_received・case_fixed・止めた知らせ）は残る。
-- FTM の完了報告で「確認待ち」「本部確認待ち」に進んだ案件は、そのまま今の LINE の流れで閉じる。
-- drop schema ftm_support_int cascade;
