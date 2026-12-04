// 端末から財務の保存の要求番号（request ID）だけを取り出す（読むだけ・Codex の再レビュー 12/3 の中 3）。
// 使う所：保存がタイムアウトした端末の Funergy＋ のタブの開発者ツールの「コンソール」に、このファイルの中身を全部貼って Enter。
//   - PC の Chrome・Edge：F12 → Console。Mac の Safari：開発 → Web インスペクタを表示 → コンソール。
//   - iPhone の Safari：Mac の Safari の「開発」メニューから iPhone のそのタブにつなぐ（ケーブルか同じネットワーク）。
//   - インストール版（アプリ）では確かめていない。
// 出すのは「記録した時刻・記録の種類・要求番号」だけ。金額・入力の中身・店・名前は出さない（記録の中にはあるが読み出さない）。
// 番号の場所（index.html のコードで確かめた）：
//   - いま確かめ待ちの保存：FUNERGY_FINANCIAL_SAVE.getState().requestId
//   - 端末の記録：IndexedDB の funergy_os_kv の kv、名前が financial_save_recovery_v2/ で始まるもの
//     （pending_request・conflict・abandoned_unconfirmed・discarded_conflict は request.requestId、committed_receipt・auto_released は requestId）
// 何も書かない・消さない・送らない。データベースが無い端末では作らずに「記録なし」。
// 出てきた番号は db/fin-receipt-by-id.sql で照らす。番号が無い・記録が無いことを理由に再送しない。
(async () => {
  const PREFIX = 'financial_save_recovery_v2/', UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const rows = [];
  try {
    const s = FUNERGY_FINANCIAL_SAVE.getState();
    if (s && UUID.test(String(s.requestId || ''))) rows.push(['(今の画面)', 'now:' + String(s.status || ''), String(s.requestId)]);
  } catch (e) { /* not the Funergy+ tab, or an old version */ }
  let db, complete = false;
  try {
    const opened = await new Promise((resolve, reject) => {
      const r = indexedDB.open('funergy_os_kv');
      let missing = false, blocked = false;
      r.onupgradeneeded = e => { missing = e.oldVersion === 0; r.transaction.abort(); }; // never create a DB
      r.onsuccess = () => { if (blocked) r.result.close(); else resolve(r.result); };
      r.onerror = () => { if (missing && r.error?.name === 'AbortError') resolve(null); else reject(); };
      r.onblocked = () => { blocked = true; reject(); };
    });
    db = opened;
    if (!db) complete = true; // confirmed missing, not an access error
    else complete = await new Promise((resolve, reject) => {
      let reachedEnd = false, invalidRecord = false;
      const tx = db.transaction('kv', 'readonly');
      tx.onabort = tx.onerror = () => reject();
      tx.oncomplete = () => resolve(reachedEnd && !invalidRecord);
      const cur = tx.objectStore('kv').openCursor(IDBKeyRange.bound(PREFIX, PREFIX + '￿'));
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) { reachedEnd = true; return; }
        let x = null; try { x = JSON.parse(c.value); } catch (e) { invalidRecord = true; }
        const id = x && (x.requestId || (x.request && x.request.requestId));
        if (id && UUID.test(String(id))) {
          const ms = Number(String(c.key).slice(PREFIX.length, PREFIX.length + 13));
          rows.push([ms > 0 ? new Date(ms).toISOString() : '(前の版の記録)', String(x.reason || '').replace(/[^a-z_]/gi, ''), String(id)]);
        }
        c.continue();
      };
      cur.onerror = () => reject();
    });
  } catch (e) { /* unreadable; never infer that the device has no records */ }
  finally { if (db) db.close(); }
  const table = rows.length
    ? '記録した時刻(UTC)\t種類\t要求番号\n' + rows.map(r => r.join('\t')).join('\n')
    : '';
  const text = complete ? table || 'この端末に財務の保存の要求番号の記録はありません（すでに片づいた・別の端末・別のブラウザの可能性）'
    : (table ? '一部のみ取得：端末の保存記録をすべて読み取れませんでした。\n' + table
             : '確認不能：端末の保存記録を読み取れませんでした。') + '\nこの結果を理由に再送しないでください。';
  console.log(text);
  return text;
})();
