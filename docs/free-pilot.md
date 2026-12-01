# Qevanta sandbox pilot on Supabase and Cloudflare Pages

Use the existing hosted Supabase project and Cloudflare Pages Free. One scheduled call per minute is 43,200 calls in 30 days, before other functions. Check account-wide quotas and free-project pause status. No paid add-ons are required. [Supabase pricing](https://supabase.com/pricing) · [Cloudflare Pages Functions pricing](https://developers.cloudflare.com/pages/functions/pricing/)

## 1. Review and migrate Supabase

Use the repo root and the existing linked project `xwaomlggrhfsvqjfldlt`. Confirm the project ref in the CLI output. Pause any previous notification scheduler and let active claims drain. The following commands are for the operator when ready.

```sh
npx supabase db push --dry-run
npx supabase db push
```

Expected new migrations are `202612010002_boutique_whatsapp_templates.sql` (five order events) and `202612010003_notification_minute.sql` (private admission row and service-role-only RPC). Dates already applied should be absent in the dry-run. Review any other pending migrations first. Also review `202612010004_customer_whatsapp_verification.sql` for the [customer verification flow](notifications.md#customer-order-access-and-whatsapp-consent). No migration enables a scheduler or replays historical notifications.

## 2. Deploy the sandbox outbound function

1. Generate a random secret of at least 32 characters in a password manager. Save the same value in **Supabase → Vault** as `notification_cron_secret` and **Edge Functions → Secrets** as `NOTIFICATION_CRON_SECRET`. Keep it out of Git, terminal history and cron SQL. Use the project's platform-provided `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.
2. Set Edge secrets `NOTIFICATION_MODE=sandbox` and `NOTIFICATION_LIVE_APPROVED=false`. Leave `NOTIFICATION_LIVE_CHANNELS` unset or empty. All five template names and parameter orders are in [notification setup](notifications.md#boutique--tailoring-templates). No Meta access token is needed on this function for sandbox.
3. From the repo root run `npx supabase functions deploy notification-tick --use-api` on the linked project. The function config uses application-level timestamped HMAC authentication; it validates every request before any privileged RPC. A POST without a signature should return 403. Production sandbox dispatch refuses live configuration.
4. Enable `pg_cron` and `pg_net` in Supabase Database → Extensions. The existing project already has Vault and pgcrypto. In SQL Editor as project administrator, run [schedule_notification_tick.sql](../supabase/operations/schedule_notification_tick.sql) once. Use a single schedule. It invokes the exact project function over HTTPS with a short-lived signature. The Vault secret itself never enters the network queue. Keep Vault and pg_net tables inaccessible to application roles. [Supabase scheduling](https://supabase.com/docs/guides/functions/schedule-functions)
5. Check **Cron → History** and **Edge Functions → notification-tick → Invocations**. Verify two consecutive completed HTTP 200 calls. A cron success alone only confirms queuing the HTTP call. A tick reserves the database minute and claims at most five deliveries. A repeated invocation in that minute returns `{"skipped":true}`. An interrupted run leaves durable leases for the existing recovery path.
6. Enable WhatsApp for one test business, opt in with its verified test customer, and create a sandbox order. Check its owner delivery history for **Sandbox · recorded only**. Exercise stitching, ready, collection and a later delivery-date revision before collection. Verify opt-out suppresses subsequent jobs. Monitor due jobs and dead letters. To pause, disable `qevanta-notification-tick` in Supabase Cron. Keep old schedulers stopped.

## 3. Stage Cloudflare Pages Free

1. Choose **Workers & Pages → Create → Pages**, select the free plan and connect the reviewed Git revision, or build locally and upload using Wrangler Pages Direct Upload. The checked-in Pages project name is `qevanta`; use a unique Pages name if needed. Leave both custom domains on Vercel during staging.
2. Use the repo root, Node 22+, `npm run build`, and output directory `out`. Set the existing build-time `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `NEXT_PUBLIC_WHATSAPP_VERIFICATION_NUMBER` (receiving WhatsApp number, international digits). Set the existing `NEXT_PUBLIC_TURNSTILE_SITE_KEY` where CAPTCHA is enabled. The Wrangler config enables Node compatibility for webhook cryptography. Pages bundles the root `functions/` directory separately from static assets. For Direct Upload use `npm ci`, `npm run build`, then `npx wrangler@4 pages deploy out --project-name qevanta` from the repo root; dashboard drag-and-drop omits Pages Functions. [Pages static exports](https://developers.cloudflare.com/pages/framework-guides/nextjs/deploy-a-static-nextjs-site/)
3. Under **Pages → Settings → Variables and Secrets**, configure the target environment's server bindings: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `WA_VERIFY_TOKEN`, `WA_APP_SECRET` and `WA_PHONE_NUMBER_ID`. Use encrypted secrets for private values. Reuse the existing webhook verification token and sender ID. The outbound access token and scheduler secret are unnecessary on Pages. Give untrusted branch previews only disposable fixture credentials; production secrets belong solely in the trusted production environment. Redeploy the Pages revision after setting bindings.
4. Test the generated Pages hostname with staging credentials where available. Check owner login, boutique orders, customer tracking, payments, mobile QR links, PWA refresh and webhook verification. For a trusted pilot test hostname add only that precise origin to Auth redirect and Turnstile hostname allowlists if needed. A separate origin has separate browser storage. Preserve the existing production host and Supabase project so returning owners can retain their browser sessions at cutover.
5. The path `/hooks/whatsapp` accepts signed Meta POSTs and GET verification. Test a fixture signature, tampered body and unauthorized challenge before cutover. Do not point Meta at an untrusted preview. Keep both the Vercel deployment and its bindings intact.

## 4. Cut over only with separate DNS approval

Record current DNS targets and TTLs. With approval, associate `www.qevanta.in` and `qevanta.in` with the Pages project and follow Cloudflare's custom-domain instructions. An apex Pages domain requires the zone on Cloudflare; a nameserver transfer is a separate DNS change requiring review of all existing records, including email authentication records. Preserve the existing canonical www host, URL paths, query strings and HTTPS. Verify TLS, existing printed QR codes and `https://www.qevanta.in/hooks/whatsapp` on the production hostname. The Meta callback URL stays identical. Keep Vercel available for DNS rollback. A live-messaging release requires independent approval, approved templates and a production sender. [Pages custom domains](https://developers.cloudflare.com/pages/configuration/custom-domains/)

## Local sandbox checks

Run `npm test`, `npm run lint`, `npm run type-check` and the documented loopback production build and browser E2E fixture. Run the Deno test with `deno test --config supabase/functions/notification-tick/deno.json supabase/functions/notification-tick/tick_test.ts`. It needs no network permission at runtime.

For a Cloudflare runtime smoke test, build the loopback fixture, set `CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false` in your shell, then run:

```sh
npx wrangler@4 pages dev out --local --ip 127.0.0.1 --port 48945 --binding WA_VERIFY_TOKEN=fixture-verify --binding WA_APP_SECRET=fixture-sign --binding WA_PHONE_NUMBER_ID=12345 --binding SUPABASE_URL=http://127.0.0.1:48946 --binding SUPABASE_SERVICE_ROLE_KEY=fixture
```

In another terminal run `node tests/pages-smoke.mjs`. Its local RPC stub checks signed STOP requests. Stop Wrangler after the test.
