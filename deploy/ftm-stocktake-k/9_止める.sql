-- FTM の棚卸しを止める（いつでも・何も消さない）。FTM からの送信はすべて 503 off になる。下書きに書いた数・確定・記録はそのまま。
update ftm_stocktake.settings set enabled = false, finalize_on = false, updated_at = now(), updated_by = '9_止める' where id = 1;
select enabled, finalize_on from ftm_stocktake.settings where id = 1;
