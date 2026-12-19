-- FTM の棚卸しの窓口を開く（数を受け取って下書きに書く。確定はまだ受け付けない）。<あなたの名前> を置き換えてから流す。
select ftm_stocktake.set_enabled(true, '<あなたの名前>');
