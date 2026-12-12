-- Delivers only due notifications configured by Moto inside FTM. No operational tables are read.
select cron.schedule('ftm-notification-clock','* * * * *',$clock$
select net.http_post(
 url:='https://ftm-crew.m-kubota1984.chatgpt.site/api/support/tick',
 headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||(select decrypted_secret from vault.decrypted_secrets where name='ftm_support_transport_v1')),
 body:='{}'::jsonb,timeout_milliseconds:=20000);
$clock$);
