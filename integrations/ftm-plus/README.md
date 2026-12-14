# Funergy Support Bot

`support.sql` installs the case transport in standby in the Funergy+ operations database. It requires pg_cron, pg_net, pgcrypto and Vault. Installation does not install a cron job. Calling `ftm_support_int.tick()` in standby does not collect cases, look up a secret or make an HTTP request. FTM's independent scheduled reminders continue to use Honolulu time.

The case transport uses a dedicated 32-byte random secret stored hex-encoded in Vault as `ftm_support_transport_v1`. Configure `FTM_BOT_BRIDGE_HASH` with its SHA-256 hex digest in FTM. The Worker holds no Supabase database or service-role credentials.

## Starting case delivery

1. Configure the destination rules and room membership in FTM. Labor findings, Unpaid checks and payment-scope voids carry their source store, category and canonical case ID. The integration exports a case summary and does not export raw Toast records, payroll rows, payment amounts or LINE identities.
2. Enable case synchronization in the FTM Worker and in FTM headquarters → Integrations. After the intended rules and destinations are ready, call `ftm_support_int.set_enabled(true)` in Funergy+. The first activation sets the collection cutoff. Older cases are excluded.
3. To run the transport, schedule `select ftm_support_int.tick()` once per minute through pg_cron. Use one named job. A non-null `ftm_support_int.settings.verified_at` records an authenticated round trip. A delivered outbox event records an acknowledgement for that event. LINE delivery operates independently.

`ftm_support_int.set_enabled(false)` pauses collection and transport. Disable the job to stop polling. Re-enabling an already activated bridge preserves outstanding acknowledgements and the original cursor, allowing the bridge to catch up. Completion receipts carry the case ID, canonical category, actual FTM chat and authenticated reporter and are idempotent.

FTM recurring reminders are separate. A monthly reminder anchored on the 31st runs on the last day of shorter months. After downtime the latest due reminder fires once, then the schedule resumes.
