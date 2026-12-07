// A short-lived private event ticket fixes both the recipient and content.
// Never accept a phone number, LINE group, arbitrary message or caller-supplied name.
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const done = () => new Response(null, { status: 204 });
export function createDeliveryHandler({ rpc, push, stop }) {
  return async function deliver(request) {
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    const ticket = request.headers.get('X-FTM-Delivery') || '';
    if (!/^[a-f\d]{64}$/.test(ticket)) return new Response(null, { status: 403 });
    let eventId, action;
    try { ({ eventId, action } = await request.json()); } catch { return new Response(null, { status: 400 }); }
    if (!uuid.test(eventId || '') || !['stop','line'].includes(action)) return new Response(null, { status: 400 });
    const args = { p_id: eventId, p_ticket: ticket };
    try {
      if (action==='stop') {
        const intent = await rpc('ftm_departure_stop_claim',args);
        if (!intent) return done();
        const {masterKey,stopKey,...event} = intent;
        if (event.eventId!==eventId || typeof event.employeeId!=='string') return new Response(null,{status:503});
        const reply = await stop(masterKey,stopKey,event);
        const receipt = reply?.offboardings?.[0];
        if (reply?.ok!==true || reply.offboardings.length!==1 || receipt?.eventId!==eventId ||
            receipt.employeeId!==event.employeeId || !['stopped','already_stopped','review'].includes(receipt.status)) {
          return new Response(null,{status:503});
        }
        await rpc('ftm_departure_stop_finish',{...args,p_employee:event.employeeId,p_result:receipt.status});
        return done();
      }
      const item = await rpc('ftm_departure_line_claim',args);
      if (!item) return done();
      if (!/^C[a-f\d]{32}$/i.test(item.groupId) || !['stopped','already_stopped','review'].includes(item.outcome)) {
        return new Response(null, { status: 503 });
      }
      const name = String(item.employeeLabel).replace(/[\u0000-\u001f\u007f]/gu,' ').trim().slice(0,120);
      const notices = {
        stopped:'FTMアカウントを自動停止しました。',
        already_stopped:'FTMアカウントがすでに停止済みであることを確認しました。',
        review:'FTMアカウントの停止を確認できませんでした。本部設定で対象と状態を確認してください。'
      };
      const note=notices[item.outcome];
      const cancelled = item.cancelledInFlight ? '\n処理中に退職手続の取消または復職が記録されています。本部設定で現在の状態を確認してください。' : '';
      const message = name + 'さんの' + note + '\n最終出勤日（ハワイ時間） ' + item.lastWorkDate + cancelled;
      const response = await push(eventId,item.groupId,message);
      const accepted = response.ok || (response.status===409 && !!response.headers.get('x-line-accepted-request-id'));
      if (accepted) await rpc('ftm_departure_line_finish',{...args,p_result:'sent'});
      else if ([400,401,403,404].includes(response.status)) await rpc('ftm_departure_line_finish',{...args,p_result:'review'});
      return accepted ? done() : new Response(null,{status:503});
    } catch { return new Response(null,{status:503}); }
  };
}
