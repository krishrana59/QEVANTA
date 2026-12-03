# Qevanta customer notifications

For the commercial pilot, follow the [Supabase Edge, Cron and Cloudflare Pages sandbox deployment guide](free-pilot.md). The pilot processes five jobs per minute. The Vercel webhook and standalone Node worker instructions below document the previous deployment and local tooling.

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

## Boutique orders for walk-in customers

Enable WhatsApp in the boutique’s notification settings. On **New service order**, the owner enters the customer’s WhatsApp number and selects a consent source only after the customer explicitly agrees to receive updates for this order. Enter the time the customer agreed, or leave it blank for the current time. The database records the business, order, owner, source, consent time and recording time in the same transaction as order creation.

Customers can receive confirmation, stitching, ready, collected and revised-date updates without opening Qevanta. The existing worker records these in sandbox. An owner-recorded permission applies only to this order, including when a verified contact has never enabled WhatsApp. It leaves the customer’s business-wide preference unchanged. Saving WhatsApp unchecked records a business-specific opt-out even on the first save. Earlier versions only audited preference changes, so a historical unchecked save with no recorded change cannot be distinguished from an untouched preference. Business channel settings, customer opt-outs, duplicate protection and current order state are checked during delivery. Customers can reply **STOP** without a website account. A verified customer can also save WhatsApp unchecked for that business. Access to the private tracking and payment pages still requires customer verification.

Apply `202612020001_owner_order_whatsapp_consent.sql` before deploying the updated frontend. Review `npx supabase db push --dry-run` before running `npx supabase db push` against the linked project. Keep the existing sandbox worker settings and template mappings. Old orders receive no backfill. From this migration onward a signed STOP is remembered even before the first order; historical opt-outs are respected wherever the previous database retained the phone fingerprint.

### Owner-confirmed delays

Open an active boutique order and choose **Mark as delayed**. Enter a revised date in the business timezone, optionally add a time and private reason. The new deadline must be later than the current one, including for same-day changes. Then choose **Confirm delay**. Qevanta records the revised estimate and routes one eligible WhatsApp update through the existing consent and delivery checks. The template uses the previous and revised dates. The reason stays in the internal order notes. Passing a deadline shows **Overdue** while work is pending and does not enqueue a boutique delay message.

Apply `202612020002_mark_boutique_order_delayed.sql` before releasing the frontend. Keep the outbound worker in sandbox for acceptance testing.

## Customer order access and WhatsApp consent

1. On the existing linked Supabase project run `npx supabase db push --dry-run`, review every pending migration, then `npx supabase db push`. The customer change is `202612010004_customer_whatsapp_verification.sql`. Keep the private schema outside the Data API. Confirm Email, the Email provider, the existing SMTP delivery configuration and the six-digit email template (`{{ .Token }}`) must be enabled. Allow customer signups.
2. Set the public build variable `NEXT_PUBLIC_WHATSAPP_VERIFICATION_NUMBER` to the international **digits of the receiving WhatsApp number**. Match it to the webhook's server-side `WA_PHONE_NUMBER_ID`. Use the same sender as the existing signed Meta webhook. Keep `WA_APP_SECRET` and the Supabase service role server-side. Deploy the updated webhook and rebuild the frontend on the active host. Verify the intended WABA is subscribed to `messages`. A test sender must be able to receive the customer's inbound message. The outbound scheduler is unnecessary for identity verification.
3. At `/orders/`, verify your email code, enter the phone recorded on the order, and send the prepared message from that WhatsApp account. Check the email printed in the message. Return and select **Check verification**. Challenges are one-use, expire in ten minutes, and can be replaced after one minute. The original verified email restores access on another device. Existing verified phone OTP sessions retain access. A number already bound to another email cannot be rebound through the form.
4. To opt in, open **Notifications & reminders**, select the intended business, check **WhatsApp**, and save. Verification alone leaves consent off. Customers can track their orders with notifications disabled. Opt-out and signed STOP handling remain available. Never ask a customer to forward a verification message, grant access based on a supplied phone number, or manually edit Auth confirmation timestamps.
5. Keep the outbound worker in sandbox with `NOTIFICATION_MODE=sandbox`, `NOTIFICATION_LIVE_APPROVED=false` and empty live channels. The browser E2E fixture uses a local email-code fixture, a signed inbound Meta fixture and real local PostgreSQL. Set `NEXT_PUBLIC_WHATSAPP_VERIFICATION_NUMBER=14155550123` for its loopback build only. For hosted acceptance, check an opted-in order reaches **Sandbox · recorded only**. No outbound WhatsApp code or verification template is needed.

## Upgrade and test in sandbox

1. Apply migrations in filename order. On a Phase 3 database the additions are `202611230001_notification_routing.sql` (consent, shop settings, order and queue triggers, per-channel deliveries), `202611230002_notification_worker.sql` (estimates, claims, retries, receipts and STOP handling), and `202611230003_notification_availability.sql` (worker heartbeat and dashboard reads). Keep `queue_private` outside the Data API's exposed schemas.
2. Configure customer email OTP and inbound WhatsApp contact verification as described below. An order phone number entered by the business does not grant messaging consent.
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

### Boutique & Tailoring templates

Each row starts with three positional body parameters in this order — the recorded customer name, business name, and public order reference (`SO-<order number>`). Dates use the business-local calendar date in YYYY-MM-DD format.

| Recorded event | Meta Utility template | Remaining body parameters |
| --- | --- | --- |
| Order created | `order_confirmed` | 4. Expected delivery date at creation |
| Entered a working stage named Stitching or Stitching Started | `boutique_stitching_started` | 4. Expected delivery date at that transition |
| Entered the ready stage | `boutique_order_ready` | None |
| Entered the completion stage named Collected | `boutique_order_collected` | None |
| Owner confirmed a later deadline or saved a later calendar date | `boutique_order_delayed` | 4. Previous delivery date, 5. Revised delivery date |

The worker uses the order's event snapshot and consecutive promise revisions. Cutting, jumping past stitching, and overdue scans do not trigger stitching or delay messages. An ordinary estimate change uses the delay template when the owner moves the calendar date later. Missing required values block submission. Business opt-in, verified customer consent, duplicate protection and delivery tracking still apply.

Merge the following entries into the worker's `WA_TEMPLATES_JSON`, preserving mappings for other businesses and template profiles.

```json
{"boutique.order_created":"order_confirmed","boutique.stitching_started":"boutique_stitching_started","boutique.order_ready":"boutique_order_ready","boutique.order_collected":"boutique_order_collected","boutique.order_delayed":"boutique_order_delayed"}
```

Queue and other order workflows retain their existing `<profile>.<event>` mappings. Queue templates receive the business and token reference. Other order templates receive the business, order reference and stage label or local completion detail.

For the Supabase Edge worker, follow the [restricted pilot configuration](free-pilot.md#production-whatsapp-pilot-separate-approval-required). The Node worker instructions below apply to a separate standalone installation.

### Sandbox rollout after review

1. Pause the scheduler and stop old worker instances. Against the existing linked Supabase project, inspect `npx supabase db push --dry-run`. Check that the pending migration list is the one you reviewed, then run `npx supabase db push`. The new migration is `202612010002_boutique_whatsapp_templates.sql`. It updates routing and job preparation without replaying historical events.
2. Install and run the matching worker using the Node commands above. Set `NOTIFICATION_MODE=sandbox`, `NOTIFICATION_LIVE_APPROVED=false`, and leave `NOTIFICATION_LIVE_CHANNELS` empty. The worker requires its own Supabase and scheduler secrets. The existing Vercel access token does not propagate to a separate host.
3. Configure the one-minute scheduler above. Verify two successive successful scheduled runs and a fresh HTTP 200 from `GET <worker-origin>/readyz`. Then exercise a consenting sandbox order and check its delivery history for **Sandbox · recorded only**. The verified Vercel callback handles incoming events independently of these checks.
4. In WhatsApp Manager, verify approval, Utility category, positional parameters and the exact language code for all five templates. Set `WA_LANGUAGE` to the approved shared locale (for example `en` for English or `en_US` for English (US)). Confirm compatibility with existing active templates before changing this global setting. Set `WA_GRAPH_VERSION=v25.0` or another supported version validated for the app. [Meta Graph API versions](https://developers.facebook.com/docs/graph-api/changelog/versions)
5. Before a later live pilot, register the dedicated production number, assign the WABA asset to QevantaAPI, confirm its token grants `whatsapp_business_messaging`, and set the correct `WA_PHONE_NUMBER_ID` on both worker and webhook. Supply `WA_ACCESS_TOKEN` to the worker through its private secret store. Confirm the app's `messages` subscription on the intended WABA. Keep sandbox active while the sender is a test number and approvals are pending.

## Go live and operate

1. Confirm sandbox jobs finish and the dashboard reports a recent worker check. Old Phase 3 events are retained as source history. The upgrade does not retroactively send them.
2. Follow the [pilot activation and rollback runbook](free-pilot.md#production-whatsapp-pilot-separate-approval-required) for every sender. All live paths require the approved business UUID, recipient, activation cutoff, credentials and template mappings. Historical events are ineligible even if scheduled for retry after activation.
3. With a consenting test recipient, perform a fresh action. Confirm the transition from pending to provider acceptance and then the authenticated receipt. Verify opt-out before enabling a business broadly.
4. Use the business delivery history's **Show problems only** filter. HTTP 429 rejections back off exponentially and respect Retry-After. Permanent errors stop immediately. Six rate-limit rejections exhaust retries. HTTP 5xx goes directly to dead letter for reconciliation. If a submission times out or the process stops with a sending lease, the job goes to the dead letter state for operator reconciliation. Compare the notification reference and time with provider records before considering manual intervention. A later authenticated delivery callback can resolve an ambiguous submission.
5. Monitor scheduler HTTP failures, heartbeat age, backlog and dead letters. Dashboard history shows the most recent 100 rows per scope. The private `notify_deliveries` table is the source of per-channel delivery status. Phase 3's `order_notification_outbox` keeps the business event and links to those delivery rows. Set a retention period for phone references, consent evidence and delivery history suited to your deployment.

## One authorized WhatsApp test

Stop old workers before applying migration 202611230007_whatsapp_only.sql. It retires pending SMS and push deliveries and preserves historical outcomes. Review any in-flight submissions with the previous provider. Restart only the updated worker.

In staging, pause the scheduler, enable WhatsApp for the boutique, and opt in as the OTP-verified customer using your authorized WhatsApp number. For a Meta test sender, verify this recipient in the Meta dashboard too. Configure the restricted pilot as above first. After the new cutoff, create one consented boutique order for the allowlisted business and recipient. Copy its UUID from the owner order detail or the database. Set WA_TEST_PHONE to the exact WA_PILOT_RECIPIENT E.164 number in your private worker environment. Configure approved order templates, Meta webhooks at /hooks/whatsapp and the existing worker secrets. Set NOTIFICATION_MODE=live, NOTIFICATION_LIVE_APPROVED=true and NOTIFICATION_LIVE_CHANNELS=whatsapp only when ready to send.

Run `node --env-file=.env.worker --import tsx worker/test-whatsapp.ts <order-uuid>`. This claims just that pending order confirmation, rechecks consent, and records the provider outcome. A second invocation cannot claim the same submission. Verify the delivered receipt in the dashboard and on your handset. Restore sandbox mode after testing. For normal automatic sends run the scheduler described above.
