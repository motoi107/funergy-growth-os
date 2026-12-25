// The words of a notice to Moto about the QuickBooks forwarding (UI案56): the same for the mail and LINE (the app words its own
// copy from the same data). Names, counts and times only: never a key, a token, a mail body or an original's content.

const KIND_TITLE = {
  first_sent: 'QuickBooks：このシステムから初めて送れました',
  unknown: 'QuickBooks：送ったか分からない原本があります',
  error_final: 'QuickBooks：送れない原本があります',
  content_changed: 'QuickBooks：原本が差し替わっていました（送っていません）',
  backlog: 'QuickBooks：処理が残っています',
  auth: 'Gmail の許可が切れました（QuickBooks への送信を止めています）',
  intake_error: 'Invoice取込：読み取れない原本があります',
  rename_error: 'Invoice取込：ファイル名を変えられません（QuickBooks へ送れません）',
  app_receipt_correction: 'QuickBooks：アプリのレシートの訂正を送りました',
  app_receipt_not_sent: 'QuickBooks：アプリのレシートを送れていません',
};
// Why an app receipt does not go (アプリのレシート → QuickBooks, 20261231110000).
const APP_WHY = {
  no_upload_record: '写真のアップロードの記録がありません', other_store_upload: '写真の置き場所がこの店の名前と違います',
  upload_before_window: '写真のアップロードが送り始める前のものです', shared_original: '同じ写真をほかの記録も使っています',
  original_mismatch: 'Drive の写真とアップロードの中身が違います', upload_missing: 'アップロードの写真が読めません（消えています）',
  drive_missing: 'Drive に写真がありません', drive_trashed: 'Drive の写真がゴミ箱にあります', unsupported_type: '写真・PDF 以外の形式です',
  too_large: '20 MB を超えています', size_unknown: '写真の大きさが分かりません', duplicate_entry: '同じ番号のレシートが一覧に 2 つあります',
  drive_unavailable: 'Drive が答えません（あとでもう一度読みます）', drive_no_access: 'Drive の写真が読めません（接続を確かめてください・あとでもう一度読みます）',
  upload_unavailable: 'Storage が答えません（あとでもう一度読みます）', error: '途中でエラーになりました（あとでもう一度読みます）',
};
// The store as kept on the row: a receipt saved without a store is told with every store it is shared between, up to the last one and
// （店舗の指定なし） (Codex 2026-12-19 #292 P2: 30 characters cut them off).
const receiptOf = d => clip(d.store_label || d.store, 300) + '・' + clip(d.vendor || '—', 40) + (d.total ? ' $' + clip(d.total, 12) : '') + (d.emp ? '・' + clip(d.emp, 30) : '')
  + '・登録 ' + hst(d.registered_at) + '（番号 ' + clip(d.entry, 20) + '）';

// HH:MM (or MM/DD HH:MM) in Hawaii time; Hawaii has no daylight saving time.
export function hst(iso, withDate = true) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '—';
  const d = new Date(t - 10 * 3600000), p = n => String(n).padStart(2, '0');
  const hm = p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
  return withDate ? p(d.getUTCMonth() + 1) + '/' + p(d.getUTCDate()) + ' ' + hm : hm;
}
const clip = (s, n) => String(s == null ? '' : s).replace(/[\r\n]+/g, ' ').slice(0, n);
const where = d => clip(d.name, 120) + (d.store || d.store_label ? '（' + clip(d.store_label || d.store, 300) + '）' : '');
const NEXT = '次にすること：Funergy+ → Invoice取込 → 取込状況';

export function noticeText(a) {
  const d = a.data || {};
  let title = KIND_TITLE[a.kind] || 'QuickBooks の転送';
  let body;
  switch (a.kind) {
    case 'first_sent':
      body = [where(d) + ' を送りました。',
        '反映 ' + hst(d.posted_at) + ' → 名前 ' + hst(d.renamed_at, false) + ' → 台帳 ' + hst(d.queued_at, false) + ' → 送信開始 ' + hst(d.started_at, false) + ' → 送信済み ' + hst(d.sent_at, false),
        'Gmail の ID：' + clip(d.message_id, 60),
        'メール送信済みまでです。QuickBooks での取り込みは QuickBooks で確かめてください。この知らせは最初の 1 通だけです。'];
      break;
    case 'unknown':
      body = ['送ったかどうか分からない原本が 1 件あります。自動では送り直しません。', '・' + where(d) + (d.at ? '　' + hst(d.at) : ''),
        NEXT + 'で「Gmail の送信済みを調べる」を押してください。見つかれば送信済みにします。見つからなければ、確かめて「もう一度送る」。'];
      break;
    case 'error_final':
      body = d.goes_on
        ? [where(d) + '：' + (Number(d.attempts) || 5) + ' 回続けて送れていません（' + clip(d.error, 80) + '）。このあとも 6 時間ごとに自動でやり直します。', '続くときは、' + NEXT.replace('次にすること：', '') + 'で確かめてください。']
        : [where(d) + '：やり直し ' + (Number(d.attempts) || 5) + ' 回を使い切りました（' + clip(d.error, 80) + '）。自動ではもう送りません。', NEXT + 'で確かめてください。'];
      break;
    case 'content_changed':
      body = [where(d) + '：台帳に積んだときと Drive の原本の中身が違うので、送っていません。', 'Invoice取込で新しい中身を確かめてください（確かめて反映すると、改めて送ります）。'];
      break;
    case 'backlog':
      body = ['送れていない原本が残っています。',
        ...(Number(d.waiting) ? ['・30 分以上 送れていない：' + Number(d.waiting) + ' 件' + (d.oldest ? '（いちばん古いもの ' + hst(d.oldest) + ' に台帳へ）' : '')] : []),
        ...(Number(d.unknown) ? ['・結果不明のまま 12 時間以上：' + Number(d.unknown) + ' 件'] : []),
        ...(Number(d.stopped) ? ['・送れずに止まったまま 12 時間以上：' + Number(d.stopped) + ' 件'] : []),
        ...(Number(d.external) ? ['・前の転送（ChatGPT）の残り：' + Number(d.external) + ' 件（3 時間以上）'] : []),
        'Gmail の接続：' + ({ ok: 'つながっています', expired: '許可が切れています', denied: '許可が足りません', disconnected: '切ってあります' }[d.gmail] || 'まだ'),
        NEXT + 'を見てください。（この知らせは 1 日 1 回まで）'];
      break;
    case 'auth':
      body = ['QuickBooks への送信を止めています（待っている原本のやり直しの回数は使いません）。台帳に積むのは続けるので、直れば待っている分から送ります。',
        '次にすること：Funergy+ → Invoice取込 → 設定 → Gmail の接続で「確かめる」。直っていなければ「つなぎ直す」（送り元のアカウントでログインして許可）。'];
      break;
    case 'intake_error':
      body = [where(d) + '：' + (d.status === 'unsupported' ? '読めない形式です' : '読み取りに 3 回失敗しました') + (d.error ? '（' + clip(d.error, 80) + '）' : '') + '。',
        NEXT + 'の「エラー」で確かめてください。'];
      break;
    case 'rename_error':
      body = [where(d) + '：ファイル名を 3 回変えられませんでした（' + clip(d.error, 80) + '）。' + (d.holds === false ? 'QuickBooks への転送は名前を待たずに進みます。' : '名前を変えるまで QuickBooks へ送りません。'), NEXT + 'の「エラー」で確かめてください。'];
      break;
    case 'app_receipt_correction': {
      // Codex 2026-12-18 P1: which picture to keep is the newest one QuickBooks has (role keep); an older one found to have gone later is
      // history (role old) — never "cancel the newest". Each picture's amount is the one it was queued with.
      const prev = Array.isArray(d.previous) ? d.previous : [];
      const pic = x => clip(x && x.name, 120) + '（' + (x && x.gen ? '版 ' + clip(x.gen, 4) + '・' : '') + (x && x.total ? '$' + clip(x.total, 12) + '・' : '')
        + (x && x.state === 'sent' ? '送信済み ' + hst(x.sent_at) : x && x.state === 'unknown' ? '送ったか分からない（QuickBooks にあれば）' : '送信済み ' + hst(x && x.sent_at)) + '）';
      const list = (label, xs) => [...xs.slice(0, 10).map(x => label + pic(x)), ...(xs.length > 10 ? ['・ほか ' + (xs.length - 10) + ' 件（一覧の SQL で確かめてください）'] : [])];
      if (d.role === 'old') {
        title = 'QuickBooks：アプリのレシートの古い写真が届いていました';
        body = ['写真を差し替えたレシートの古い版の写真が、QuickBooks に届いていました（送ったか分からなかったものが、あとで送信済みと分かりました）。',
          '・レシート：' + receiptOf(d), '・届いていた古い写真（取り消す）：' + pic({ name: d.name, gen: d.gen, total: d.total, state: 'sent', sent_at: d.sent_at }),
          '・残す写真：' + pic(d.keep || {}),
          '次にすること：QuickBooks でこの古い写真を取り消し、「残す写真」を使ってください（残す写真は取り消さないでください）。'];
      } else {
        body = ['アプリで写真を差し替えたレシートを、訂正として QuickBooks に送りました（送ったあとの差し替えは自動で送り直す決まり）。',
          '・レシート：' + receiptOf(d), '・送った写真（残す）：' + pic({ name: d.name, gen: d.gen, total: d.total, state: 'sent', sent_at: d.sent_at }),
          ...list('・取り消す写真：', prev),
          ...(Number(d.newer) > 0 ? ['・このあと新しい版の写真も送ります（送ったら別に知らせます。そのときはその写真を残します）。'] : []),
          '次にすること：QuickBooks で「取り消す写真」を取り消し、「残す」写真（訂正_…）を使ってください。'];
      }
      break;
    }
    case 'app_receipt_not_sent':
      // held (20270106090000, Codex 2026-12-19 #292 P1): held until a person records whether accounting sent it by hand — it never goes by
      // itself (an older notice's data, without hold 'person', is held the same once 20270106090000 is in). late: it is still read again
      // and goes by itself once it can, so it is not to be sent by hand (it would go twice) unless it is stopped first.
      if (d.held) {
        body = ['アプリのレシートを QuickBooks へ送るのを止めています（このレシートは自動では送りません）。',
          '・レシート：' + receiptOf(d), '・理由：' + (APP_WHY[d.why] || clip(d.why, 40)),
          '次にすること：Funergy+ のレシート管理でこのレシートを確かめ、必要なら写真を QuickBooks に手で送ってください。手で送ったか（送っていないか）を Moto さんに伝えてください。送っていないと確かめたものだけ、照合のあとで自動で送ります。'];
        break;
      }
      if (d.late) {
        body = ['アプリのレシートが 2 時間以上 QuickBooks へ送れていません（読み直しは続けます。読めたら自動で送ります）。',
          '・レシート：' + receiptOf(d), '・理由：' + (APP_WHY[d.why] || clip(d.why, 40)),
          '次にすること：Drive の接続（Funergy+ → Invoice取込 → 設定）を確かめてください。読めたら自動で送るので、手では送らないでください（二重になります）。急いで手で送るときは、送る前に Moto さんに伝えてください（自動の送信を止めます）。'];
        break;
      }
      body = ['アプリのレシートを QuickBooks へ送りません（自動では送りません）。',
        '・レシート：' + receiptOf(d), '・理由：' + (APP_WHY[d.why] || clip(d.why, 40)),
        '次にすること：Funergy+ のレシート管理でこのレシートを確かめ、必要なら写真を QuickBooks に手で送ってください。'];
      break;
    default:
      body = [NEXT + 'を見てください。'];
  }
  const text = body.join('\n');
  return { title, text, line: '【' + title + '】\n' + text };
}
