-- FTM の 1 回の反映（eventId）で書いたセルを前の値に戻す。今も FTM の書いたままのセルだけ（人が直したセルは戻さない・確定済みの月は触らない）。
-- 先に 9_止める.sql で窓口を止めてから。<eventId> と <あなたの名前> を置き換えてから流す。答えの undone が戻した数、kept が戻さなかったセル。
select ftm_stocktake.undo_event('<eventId>', '<あなたの名前>');
