-- FTM からの確定を受け付ける（4 の反映を本番の画面で確かめてから）。<あなたの名前> を置き換えてから流す。
select ftm_stocktake.set_finalize(true, '<あなたの名前>');
