# Qevanta customer notifications

The static frontend and incoming Meta webhook share the Qevanta Vercel project. Supabase stores consent, events and delivery attempts. A separate scheduled worker processes outbound jobs.

## Production webhook

1. In the existing QEVANTA Vercel project, open **Settings → Environment Variables**, select **Production**, and set these server-side values.

   | Variable | Source |
   | --- | --- |
   | `WA_VERIFY_TOKEN` | A random secret you generate and also enter in Meta's Verify token field |
   | `WA_APP_SECRET` | Meta App Dashboard → App settings → Basic → App secret |
   | `WA_PHONE_NUMBER_ID` | WhatsApp → API Setup → Phone number ID |
   | `SUPABASE_URL` | Existing Qevanta Supabase project URL |
   | `SUPABASE_SERVICE_ROLE_KEY` | Existing project's server-only service_role JWT |

2. Deploy the commit on `main` to the existing Vercel project. Redeploy after changing environment variables. Use the repository root as the project root. The frontend build outputs to `out/`, and Vercel builds `api/whatsapp.mjs` as an on-demand Node function.
3. Run `curl -i https://www.qevanta.in/hooks/whatsapp` without credentials. Expect **403** from the deployed callback. In Meta → WhatsApp → Configuration → Webhook, enter `https://www.qevanta.in/hooks/whatsapp`, supply the matching verify token, select **Verify and save**, and subscribe to **messages** for the intended WhatsApp Business Account.
4. Send a signed test event from Meta. A valid event returns **204**. Check receipt or STOP processing with a matching sender and applicable delivery or consent record. Outbound sends continue to use the scheduled worker below. The webhook requires no database migration.

## Upgrade and test in sandbox

1. Apply migrations in filename order. On a Phase 3 database the additions are `202611230001_notification_routing.sql` (consent, shop settings, order and queue triggers, per-channel deliveries), `202611230002_notification_worker.sql` (estimates, claims, retries, receipts and STOP handling), and `202611230003_notification_availability.sql` (worker heartbeat and dashboard reads). Keep `queue_private` outside the Data API's exposed schemas.
2. Keep phone OTP enabled in Supabase Auth. The server matches the confirmed phone to an OTP session. The existing sign-in flow handles its own SMS and rate limits. A business entering a phone on an order does not grant messaging consent. [Supabase phone authentication](https://supabase.com/docs/guides/auth/phone-login)
3. Deploy the web build with the existing public Supabase variables. Install the worker on a Node 22+ host with `npm ci --omit=dev` and start it with `npm run notifications:worker`. Include the repository's `worker/`, package files and dependencies. Terminate HTTPS at the host ingress and expose the configured `PORT` (default 8787). Keep tokens, callback headers, and request bodies out of proxy and hosting logs.
4. Inject `SUPABASE_URL`, the server-only Supabase `service_role` JWT in `SUPABASE_SERVICE_ROLE_KEY`, a random `NOTIFICATION_CRON_SECRET` of at least 32 characters, and `NOTIFICATION_PUBLIC_URL` (the external HTTPS worker origin). Use `NOTIFICATION_MODE=sandbox` and an empty `NOTIFICATION_LIVE_CHANNELS`. For local use with an ignored worker environment file and Node 22, run `node --env-file=.env.worker --import tsx worker/server.ts`. See [.env.example](../.env.example).
5. Schedule an HTTPS **POST** to `/run` every minute with `Authorization: Bearer <scheduler secret>`. Allow up to two minutes for the response. A successful response contains the number of jobs claimed. A 429 means another invocation is running or the endpoint is rate-limited. Retry on the next tick. For a Unix cron host, supply both variables in the scheduler's secret environment and use the following entry.

```cron
* * * * * curl --fail --silent --show-error --max-time 120 --request POST --header "Authorization: Bearer $NOTIFICATION_CRON_SECRET" "$NOTIFICATION_PUBLIC_URL/run"
```

6. In a shop's owner dashboard, enable a channel and save. As a separate OTP-verified customer, open **Notifications & reminders**, choose that business, check the channel and save. Join a queue or create a service order for this verified number. After a scheduler tick, look for **Sandbox · recorded only** in both histories. Clear the checkbox to opt out. New business settings start with every channel off.
7. A run scans up to 200 open shops, sweeps overdue orders and claims up to 40 deliveries. The estimator accounts for provider slots, elapsed service and remaining call grace. The default arrival threshold is ten minutes plus the customer's optional travel time. Approaching and delay alerts have separate thresholds. The worker checks current eligibility again just before submission. Jobs have a unique event/channel key and queued reminders can be deferred. Monitor the age of the oldest pending job and scale the invocation frequency or worker replicas with traffic.

## Provider setup

The deployment uses a shared service sender. Set up the provider account for the businesses it represents. WhatsApp STOP received on that sender disables the channel across the customer's existing businesses. In-app opt-out is per business. Customers can opt in before the first transaction using the business picker in My activity or My service orders.

| Channel | Worker configuration | Provisioning |
| --- | --- | --- |
| WhatsApp | `WA_PHONE_NUMBER_ID`, `WA_GRAPH_VERSION`, `WA_LANGUAGE`, `WA_ACCESS_TOKEN`, `WA_APP_SECRET`, `WA_VERIFY_TOKEN`, `WA_TEMPLATES_JSON` | Register a business phone, authorize the token for messaging, select an active Graph API version and obtain approval for utility templates in the configured language. Set the webhook URL to `/hooks/whatsapp`, use the same verify token, subscribe to the WABA's messages field, and allow GET and POST. The worker validates the raw-body signature and configured phone number ID. [Meta Cloud API](https://www.postman.com/meta/whatsapp-business-platform/collection/wlk6lh4/whatsapp-cloud-api) · [Meta webhooks](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/) |

Map the approved Meta template name for each profile and event in WA_TEMPLATES_JSON. For example, {"standard.order_created":"boutique_order_confirmation","standard.order_ready":"boutique_pickup","standard.expected_completion_changed":"boutique_date_changed"}. Configure compact equivalents if selected.

| Event keys | Positional body variables |
| --- | --- |
| `token_created`, `queue_approaching`, `arrival_reminder`, `token_called`, `queue_paused`, `queue_delayed`, `token_cancelled`, `token_skipped` | 1 business name, 2 token reference |
| `order_created`, `service_progress`, `repair_started`, `repair_completed`, `order_ready`, `order_completed` | 1 business name, 2 order reference, 3 recorded stage label |
| `expected_completion_changed`, `order_delayed` | 1 business name, 2 order reference, 3 expected local date, optional time and timezone combined as one value |

For example, a token-called utility template could read “{{1}} has called your token {{2}}. Please check in at the counter. Sent via Qevanta.” Use approximate language in reminder templates. Pickup readiness originates from a recorded business transition. Existing orders retain their workflow versions, and new default repair workflows offer a separate **Repair Completed** step before pickup.

Qevanta template body examples for Meta approval (use the existing positional variables):

- Order confirmation: "{{1}} received your order {{2}}. Current stage: {{3}}. Sent via Qevanta."
- Ready for pickup: "{{1}} has your order {{2}} ready for pickup. Status: {{3}}. Sent via Qevanta."
- Date change: "{{1}} updated order {{2}}. New expected completion: {{3}}. Sent via Qevanta."

Keep current provider mappings until the branded template bodies have been approved in WhatsApp Manager.

## Go live and operate

1. Confirm sandbox jobs finish and the dashboard reports a recent worker check. Old Phase 3 events are retained as source history. The upgrade does not retroactively send them.
2. Configure and verify the sender, templates, and webhook for one channel. After explicit approval set `NOTIFICATION_LIVE_APPROVED=true` and `NOTIFICATION_MODE=live` and list the channel in `NOTIFICATION_LIVE_CHANNELS` (comma-separated values from `whatsapp`). Restart the worker. Missing channel credentials keep that channel in sandbox. An invalid credential or missing required approved template records an error.
3. With a consenting test recipient, perform a fresh action. Confirm the transition from pending to provider acceptance and then the authenticated receipt. Verify opt-out before enabling a business broadly.
4. Use the business delivery history's **Show problems only** filter. Retryable rejections back off exponentially and respect Retry-After. Permanent errors stop immediately. Six transient failures exhaust retries. If a submission times out or the process stops with a sending lease, the job goes to the dead letter state for operator reconciliation. Compare the notification reference and time with provider records before considering manual intervention. A later authenticated delivery callback can resolve an ambiguous submission.
5. Monitor scheduler HTTP failures, heartbeat age, backlog and dead letters. Dashboard history shows the most recent 100 rows per scope. The private `notify_deliveries` table is the source of per-channel delivery status. Phase 3's `order_notification_outbox` keeps the business event and links to those delivery rows. Set a retention period for phone references, consent evidence and delivery history suited to your deployment.

## One authorized WhatsApp test

Stop old workers before applying migration 202611230007_whatsapp_only.sql. It retires pending SMS and push deliveries and preserves historical outcomes. Review any in-flight submissions with the previous provider. Restart only the updated worker.

In staging, pause the scheduler, enable WhatsApp for the boutique, and opt in as the OTP-verified customer using your authorized WhatsApp number. For a Meta test sender, verify this recipient in the Meta dashboard too. Create one boutique order for this number. Copy its UUID from the owner order detail or the database. Set WA_TEST_PHONE to the same E.164 number in your private worker environment. Configure approved order templates, Meta webhooks at /hooks/whatsapp and the existing worker secrets. Set NOTIFICATION_MODE=live, NOTIFICATION_LIVE_APPROVED=true and NOTIFICATION_LIVE_CHANNELS=whatsapp only when ready to send.

Run `node --env-file=.env.worker --import tsx worker/test-whatsapp.ts <order-uuid>`. This claims just that pending order confirmation, rechecks consent, and records the provider outcome. A second invocation cannot claim the same submission. Verify the delivered receipt in the dashboard and on your handset. Restore sandbox mode after testing. For normal automatic sends run the scheduler described above.
