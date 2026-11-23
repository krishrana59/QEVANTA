# QueueLess Phase 5 operations

## Release boundaries

The web app is a static Next.js export. Supabase Auth, PostgreSQL and Realtime handle identity, tenant-scoped commands and queue updates. A separate Node worker handles notification submissions and signed receipts. Pricing and plan changes use a test billing adapter. There is no payment processor, checkout, recurring charge or automatic production deployment in this release.

| Capability | Classification | Evidence or remaining dependency |
| --- | --- | --- |
| Business onboarding, public profile, directory links, printable/downloadable QR, service catalog and hours | Implemented and tested | Atomic registration, retry recovery, page preview, existing queue and order management routes |
| Basic queues and universal service orders | Implemented and tested | Database scenarios for barber, boutique/tailoring and repair workflows. Browser scenarios for remote queue and tailoring including sandbox notifications |
| Staff roles, usage limits, analytics and private administration | Implemented and tested | Concurrent writes, scoped membership, restricted staff mutations, tenant isolation, admin allowlist and suspension tests |
| Plan management and pricing | Sandbox only | Three configurable plan rows, a test provider and active-use counters. Prices come from the database and start unset |
| Worker readiness, migration verification, local mobile and offline flows | Implemented and tested | Disposable PostgreSQL, role-scoped PostgREST, actual worker, Chromium and automated accessibility checks |
| Hosted OTP, CAPTCHA, HTTPS, webhook delivery, alert routing, backups and restore objectives | Implemented but awaiting configuration | Verify with the selected Supabase project, host and providers in staging |
| WhatsApp, transactional SMS and push delivery | Sandbox only in this verification | Provider requests and signatures use fixtures. Carrier, Meta and physical-device acceptance require authorized external tests |
| Live payments, clinical records, medical scheduling, restaurant tables, food ordering | Not implemented | Clinic and Restaurant onboarding supplies a basic queue |

## Database and access

Apply all migrations in filename order to a staging copy. For a Phase 4 installation apply the following incremental files.

| Migration | Responsibility |
| --- | --- |
| `202611230004_tenants.sql` | Private plan entitlements, subscriptions, atomic usage counters, staff invitations, admin allowlist, RLS, audit history and scoped plan changes |
| `202611230005_workspaces.sql` | Atomic registration, supported category mapping, public profiles, order-only catalogs, reporting, platform health and administrative controls |
| `202611230006_staff_operations.sql` | Reuses queue and order RPCs for authorized operators, protects dispatch during suspension, restricts unpublished services |

New workspaces start on Free. Existing businesses are backfilled onto the Business **test** plan to preserve features already in use. Plan limits are deployment defaults in `queue_private.plans`. Operators can configure them and optional price labels with privileged SQL. Test plan changes are immediate. Downgrades require active tokens, open orders and staff to fit the new allowance. A downgrade resets unsupported reminder customization. Operators should review legacy usage before assigning commercial entitlements.

Owners can manage their business, subscription and staff. Operators can serve queues and manage customer orders, including the private contact data needed for that work. Analysts can read aggregate reports. An invitation is bound to the verified phone fingerprint, expires after 48 hours and is consumed once. The owner shares the private link directly. To change an existing member's role, invite their verified phone for the new role. Removing a member also invalidates pending invitations for that phone.

Provision platform administrators from a privileged SQL session using a verified Auth user ID. Revoke access by deleting that row. The admin route checks the private allowlist and an OTP session in PostgreSQL on every request.

```sql
insert into queue_private.platform_admins(user_id) values ('<verified-auth-user-uuid>');
```

Admin suspension closes queue admissions, blocks business operations and suppresses pending notifications. Existing customers retain access to their records and cancellation. Reactivation leaves the queue closed until an operator opens it. Submissions already handed to a provider may still deliver. Administrative changes record the actor, time and reason. Keep operational reasons free of customer information.

## Security and metrics audit

- Only expose the intended public Data API schema. Keep `auth` and `queue_private` private. Public business profiles use an explicit field list. Customer matching uses confirmed Auth phones. Worker RPCs require the server role. Browser builds reject partial Supabase settings, secret keys and JWTs with privileged roles.
- The audit found that direct service-table reads included unpublished services. Phase 5 restricts those rows to the owner. It also adds a separate live-send approval switch and stops new notification submissions for suspended tenants.
- An earlier order-only service registration path assumed a queue event could be recorded for every service. The catalog now updates order-only shops without requiring a queue.
- Active token and order counters change in the same transaction as the underlying records. Time windows for analytics use the business timezone and group by creation date. Wait runs from token creation to call, service from start to completion, and order completion from creation to close. Abandonment and no-show rates use cancelled and skipped tokens divided by visits. Confirmed delivery and failure rates use known terminal outcomes. Sandbox, unresolved acceptance and ambiguous submissions do not count as a confirmed delivery.
- Admin monitoring includes denied staff invitation attempts, a recent audit log, backlog, scheduler heartbeat and failed jobs. This is a limited set of operational signals. Review Auth rate-limit events and provider abuse reports in their respective consoles.

## Configuration and deployment checklist

1. **Establish a staging environment.** Use separate origins, Supabase project, scheduler secret and sender configuration. Obtain a recoverable backup before migrations. Verify both the migration history and the assertions in `supabase/checks/phase5.sql` using a privileged read-only verification session. Keep Realtime enabled for the existing queue publication.
2. **Configure identity.** Enable phone confirmation and SMS OTP. Register and verify the OTP sender, allowed regions and SMS budget. Configure limits on both OTP issuance and verification in Supabase Auth. For CAPTCHA, configure a Cloudflare Turnstile site for the application domain, store its secret in Auth, set `NEXT_PUBLIC_TURNSTILE_SITE_KEY` before building, and confirm enforcement from the hosted Auth service. [Supabase CAPTCHA](https://supabase.com/docs/guides/auth/auth-captcha) · [Auth rate limits](https://supabase.com/docs/guides/auth/rate-limits)
3. **Build the site.** Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, plus the optional Turnstile site key and `NEXT_PUBLIC_VAPID_PUBLIC_KEY`. Run `npm ci`, `npm run lint`, `npm run type-check`, `npm test` and `npm run build`. Host `out/` with directory indexes and HTTPS at the final origin before printing QR codes. Apply `public/_headers` on hosts that support it, or translate its rules to the reverse proxy. Add a custom Supabase origin and its WebSocket origin to CSP when applicable. The static framework export requires inline hydration scripts. Cache hashed assets long-term and revalidate the service worker. The offline fallback does not queue mutations.
4. **Deploy the worker to staging.** Supply `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `NOTIFICATION_CRON_SECRET` (at least 32 characters), `NOTIFICATION_PUBLIC_URL` and optional `PORT`. Set `NOTIFICATION_MODE=sandbox`, leave `NOTIFICATION_LIVE_CHANNELS` empty and keep `NOTIFICATION_LIVE_APPROVED=false`. Start `npm run notifications:worker` behind HTTPS. Never inject worker secrets into a web build. [Environment example](../.env.example)
5. **Connect background processing.** Schedule authenticated `POST /run` every minute. Check `GET /healthz` for process liveness and `GET /readyz` for the expected schema and a heartbeat within five minutes. Its initial 503 is expected until the first successful scheduler heartbeat. Monitor HTTP errors and age of due jobs in addition to these probes. The worker emits structured JSON events without request bodies or phone numbers. Connect stdout to your monitoring service. Optional `OPS_ALERT_URL` receives a minimal HTTPS JSON alert for worker or notification failures, throttled per process and event type. Verify alert reception; an unavailable receiver is logged.
6. **Configure notifications.** Register the Meta business sender and approved utility templates, or the Twilio Messaging Service, sender and registered DLT templates where applicable. Set webhook verification secrets and the external worker URL. Generate VAPID keys for optional push. All per-provider environment variables and variable positions are listed in the notification guide. Inspect sandbox history first. Only after explicit approval set `NOTIFICATION_LIVE_APPROVED=true`, select `NOTIFICATION_MODE=live`, and list the approved channels. Test with a consenting recipient. Business opt-in and customer consent are independently required. [Notification provisioning and scheduler guide](notifications.md)
7. **Verify staging.** Complete a remote barber visit, a tailoring pickup and a repair completion. Check real Auth OTP rate limits, CAPTCHA, signed callbacks, opt-out, mobile PWA installation, restore/reconnect and denied cross-tenant access. Create a test invitation and a test plan downgrade. Confirm reports against the underlying records and validate edge headers over HTTPS.
8. **Approve launch separately.** Record the responsible operator, target domain, recovery objectives, alert recipient, approval for external sends and staging results. Keep billing in test mode. The local test run does not establish production throughput or availability.

## Backups, restore and rollback

Select a Supabase backup/PITR tier and document the project's required recovery point and time. Include PostgreSQL Auth data, private schemas, functions, grants, publications, and any separately hosted assets. Back up secrets using the deployment secret manager. Verify restore access before enabling customer traffic. [Supabase database backups](https://supabase.com/docs/guides/platform/backups)

Restore to a new isolated project for rehearsal. Disable restored cron jobs and keep provider egress disabled before starting a worker. Apply any missing migrations, run the verification SQL, check verified identity matching, compare usage counters and representative order histories, and record elapsed recovery time. Reconcile provider message IDs before resuming dispatch. Restoring an old snapshot can otherwise replay messages already submitted externally.

For an application rollback, pause scheduled sends, retain the upgraded database and restore the previous immutable web and worker artifacts. Keep sends disabled on older workers that predate the explicit approval switch. Fix forward when possible. Reverting the database requires a reviewed restore plan: capture new writes, rehearse reconciliation, verify RLS and only then redirect traffic with operator approval.

## Repeatable browser acceptance test

Use Node 22+, Python with `http.server`, PostgREST and Chromium. Set `POSTGREST_BIN` and `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to their executable paths. On Windows, include the Postgres DLL directory on PATH if needed. Reserve loopback ports 45821–45825. Build the test export with `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:45822` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=local-fixture` and leave Turnstile unset for this fixture. Run `npm run test:e2e`. Rebuild with the intended public configuration before distributing an artifact.

The browser suite starts a disposable database, PostgREST, an isolated OTP fixture and the sandbox worker. It exercises real RPCs, opt-out, offline failure, QR/public entry, service completion and mobile layouts. It runs axe WCAG A/AA checks on the owner workspace. The database suite exercises actual SQL roles, 48 concurrent admissions, 12 competing owner actions, repair details, notifications and analytics. There is no performance SLA implied by these local checks.
