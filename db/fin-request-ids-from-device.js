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
  const db = await new Promise(resolve => {
    let r;
    try { r = indexedDB.open('funergy_os_kv'); } catch (e) { resolve(null); return; }
    r.onupgradeneeded = () => { try { r.transaction.abort(); } catch (e) { /* stop: do not create a database */ } };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => resolve(null);
    r.onblocked = () => resolve(null);
  });
  if (db && db.objectStoreNames.contains('kv')) {
    await new Promise(resolve => {
      const tx = db.transaction('kv', 'readonly');
      const cur = tx.objectStore('kv').openCursor(IDBKeyRange.bound(PREFIX, PREFIX + '￿'));
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) { resolve(); return; }
        let x = null; try { x = JSON.parse(c.value); } catch (e) { x = null; }
        const id = x && (x.requestId || (x.request && x.request.requestId));
        if (id && UUID.test(String(id))) {
          const ms = Number(String(c.key).slice(PREFIX.length, PREFIX.length + 13));
          rows.push([ms > 0 ? new Date(ms).toISOString() : '(前の版の記録)', String(x.reason || '').replace(/[^a-z_]/gi, ''), String(id)]);
        }
        c.continue();
      };
      cur.onerror = () => resolve();
    });
  }
  if (db) db.close();
  const text = rows.length
    ? '記録した時刻(UTC)\t種類\t要求番号\n' + rows.map(r => r.join('\t')).join('\n')
    : 'この端末に財務の保存の要求番号の記録はありません（すでに片づいた・別の端末・別のブラウザの可能性）';
  console.log(text);
  return text;
})();
