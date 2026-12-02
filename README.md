# [Qevanta](https://github.com/krishrana59/QEVANTA)

**Less Waiting. More Business.** [Official website](https://www.qevanta.in/)

Qevanta is a mobile-first Next.js PWA for neighborhood businesses. Phase 2 adds persistent, phone-verified queues on Supabase. The Phase 1 example catalog, saved listings, simulated service orders, local workspaces, and offline fallback are still available.

Phase 3 adds live service orders for tailoring, motorcycle repair, appliance repair (including gas stoves), and other service businesses. Owners manage them at `/owner/orders/`. Customers track orders across businesses at `/orders/` using their verified phone number.

For the free hosting pilot, follow the [Supabase Edge and Cloudflare Pages deployment guide](docs/free-pilot.md).

Phase 4 adds consent-based WhatsApp notifications. Run the separate notification worker in sandbox to exercise customer reminders, order updates, and delivery history. The deployment guide covers all three new migrations, environment settings, template variables, provider callbacks, and scheduler installation. [Notification setup and operations](docs/notifications.md)

Phase 5 adds business profiles and onboarding, phone-bound staff invitations, metered test subscriptions, database-backed analytics, and a restricted platform administration area. Owners manage their business at `/owner/workspace/`. [Production checklist, security findings, verification and restore guide](docs/production-readiness.md)

## Enable service orders

For current order verification, configure the existing Supabase project and follow the [SMS-free customer setup](docs/notifications.md#customer-order-access-and-whatsapp-consent). Keep `queue_private` outside the Data API’s exposed schemas.

| Migration | What it adds |
| --- | --- |
| `202611220001_service_orders.sql` | Private order storage, four order categories, immutable workflow versions and stages, item details, status and promise history, notes, retry receipts, and notification outbox |
| `202611220002_order_commands.sql` | Authorized registration, configuration, order mutations, atomic notification events, and overdue scanning |
| `202611220003_order_reads.sql` | Scoped workspace, search, analytics, and order detail RPCs |

The upgrade maps existing Boutique and Tailor businesses to one **Boutique & Tailoring** order category. It retains their existing business IDs, queue categories, tokens, services, and owner relationships. Service-only businesses can register from order management without opening a queue. Device-local Phase 1 demo records stay in demo storage.

**Overdue scheduling.** Enable Supabase Cron (`pg_cron`) before applying the command migration to install the minute-by-minute scan automatically. If enabling it later, run the following once as the database administrator. An external scheduler with private database access can instead invoke `select queue_private.enqueue_due_order_delays()` every minute. The scanner locks batches of up to 500 orders and deduplicates events per promised deadline. Overdue badges also calculate directly from database time on each read.

```sql
select cron.schedule('queueless-overdue-orders', '* * * * *',
  'select queue_private.enqueue_due_order_delays()');
```

Verify that this job appears in the project's Cron dashboard. [Supabase Cron setup](https://supabase.com/docs/guides/cron/quickstart)

**Order operations.** Use **Settings & workflow** to set the public contact, pickup instructions, operating timezone, and stages. The penultimate stage means ready for pickup and the final stage records actual completion. Each order keeps the workflow version it started with. Owners can advance one stage or move directly to ready. The timeline distinguishes bypassed stages from completed ones.

Prices and advances are recorded in integer paise. The database calculates the balance. Completion promises use the shop timezone captured on creation. A date without a time is due at the end of that local day. Original and revised promises remain visible. A working order past its deadline is overdue; ready orders await pickup and completed orders retain an actual completion timestamp. Order screens refresh after writes, on return to the tab, and every 30 seconds while visible.

**Privacy and notifications.** Owner searches run inside the selected business. Customer reads require an OTP session and a verified contact matching the order fingerprint. Private notes and contact phone fields are excluded from customer responses. Business contact and pickup instructions are customer-visible. Outbox entries for creation, promise changes, delays, pickup readiness, and completion are committed with their originating change. Phase 4 links these events to per-channel jobs for consenting customers and records provider callbacks in the notification history.

## Run locally

Use Node.js 22 or newer and npm. Install dependencies with `npm ci`, start `npm run dev`, and open [localhost:3000](http://localhost:3000). Without a Supabase configuration the app opens the labeled demo. Real token issuance requires the setup below.

## Enable live queues

1. Create a Supabase project. Enable the Email provider, allow new users, and keep Confirm email enabled for owner registration. In the Magic Link email template include the numeric code {{ .Token }}. Configure custom SMTP for pilot recipients outside your Supabase project team. Owner sign-in requires no SMS provider. Customer Orders uses email OTP and a one-time inbound WhatsApp message to prove phone ownership. Set `NEXT_PUBLIC_WHATSAPP_VERIFICATION_NUMBER` to the receiving number in international digits. Set appropriate OTP rate limits for your deployment.
2. Apply the SQL files in `supabase/migrations/` to the project in filename order. Each file runs in a transaction. They assume a standard Supabase project with Auth, the Data API, the `anon` and `authenticated` roles, and the default `supabase_realtime` publication. You can use the Supabase SQL editor or the CLI commands below. If your project already has tables with these names, review and reconcile the schema before applying the migrations.
3. Enable the project's Realtime service. The migration adds `public.queues` to its publication. Limit exposed Data API schemas to the intended public API. Keep `queue_private` and `auth` private.
4. Copy `.env.example` to `.env.local`. Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` from the same project. The browser only needs the publishable key. Restart the dev server or rebuild the static export after setting these values.
5. Open **For business → Register a business**. Verify the owner's email, enter shop details, and create the first service. In the owner dashboard, set hours, timezone, provider count, capacity, and grace period. Open the queue when ready.
6. Use **Show QR code** to download a PNG, print a counter sign, or open the public queue page. For customers on other devices, build and host `out/` at a customer-accessible HTTPS origin before printing codes. A localhost QR points back to the scanning device.

For CLI-based migrations, initialize CLI configuration once if needed, then run:

```sh
npx supabase login
npx supabase link --project-ref YOUR_PROJECT_REF
npx supabase db push --dry-run
npx supabase db push
```

## Customer and owner routes

| Route | Purpose |
| --- | --- |
| `/discover/` | Discover registered businesses or browse the example catalog |
| `/queue/?shop=<business-uuid>` | Shared QR and remote entry point, service selection, contact-based booking, token, arrival, cancellation, and live status |
| `/activity/` | Recover active tokens and earlier visits after signing in |
| `/owner/` | Owner-only business switcher, current service, waiting list, controls, history, configuration, and QR |
| `/owner/register/` | Phone-verified registration with a closed queue by default |
| `/businesses/[slug]/` and `/businesses/local/` | Preserved Phase 1 examples and device-local profiles |

Use separate browser profiles or devices for an owner and a customer. Test the public link, join as a verified customer, mark your arrival, then use **Call next** and **Complete & next** as the owner. Refresh or reconnect to recover the same token. Real tokens and business profiles are stored in PostgreSQL. The customer can separately enable transactional updates from the business.

## Queue rules

- A shop has one queue and one or more provider slots. Active tokens include waiting, called, and serving visits. Capacity and daily operating hours are checked at admission using the shop's timezone. Overnight hours are supported. Equal opening and closing times mean 24 hours.
- A unique token number increases throughout the life of a shop. PostgreSQL locks the queue row before allocating numbers, changing capacity, advancing the line, or changing arrival status. Retry keys protect token creation. Unique partial indexes enforce one active token per verified phone and shop, and one per customer and shop.
- Calling a customer reserves one provider slot. Previously arrived customers start service immediately. A called customer can confirm arrival, or the owner can start service when the customer is physically present. A waiting customer's arrival status never changes FIFO order.
- Completing service, skipping a no-show, or cancelling a called token advances the next waiting customer when the queue is open. Resume fills free slots in FIFO order. Pause and close stop admission and new calls. Existing visits remain recoverable and in-progress visits can finish.
- The grace period starts when the owner calls the token. The owner must explicitly skip an absent customer after that deadline. Passing an estimated arrival time never skips a customer. A skipped or cancelled customer can rejoin at the back with a new number.
- Wait estimates simulate provider availability, subtract elapsed service time, reserve called customers' remaining grace and service duration, and assign waiting customers in token order. Durations are snapshotted at join time. Pausing or closing suspends estimates for waiting customers. An overdue service retains an estimated minute until completion.
- Supabase Realtime publishes queue revisions. Clients refetch authorized snapshots on subscription, reconnect, visibility changes, and successful commands. A 30-second foreground refresh covers missed events. Estimates also update as service time elapses.

## Database and security

| Migration | Responsibility |
| --- | --- |
| `202611210001_queue_schema.sql` | Businesses, owners, services, queues, tokens, events, private verification identities, notification preferences, indexes, RLS, grants, and Realtime publication |
| `202611210002_queue_commands.sql` | Authorized, transactional registration, configuration, service editing, token creation, queue control, and customer actions |
| `202611210003_queue_views.sql` | Directory and queue snapshots with caller-scoped ticket details and paginated history |

Clients perform mutations through scoped PostgreSQL functions. Each function uses a fixed search path and checks the authenticated customer's identity or the shop's owner membership. QR bookings use a browser session for token access and a salted phone fingerprint for duplicate prevention. Existing phone-verified sessions can still receive consented reminders. Public queue workloads contain timing and ordinal data. Customer IDs, phone numbers, and private token IDs are excluded from the public snapshot.

Queue events provide persistent inputs for Phase 4. Notification preferences default to disabled. The notification worker checks current queue state, consent, and channel settings at dispatch.

## Checks and production build

```sh
npm run lint
npm run type-check
npm test
npm run build
```

The tests start a disposable PostgreSQL cluster on loopback, install an Auth role/claims fixture, and apply the actual migrations. Independent connections exercise concurrent admissions, duplicate phones, retries, capacity, transitions, grace periods, tenant isolation, and access control. Deterministic estimate tests cover parallel providers, elapsed service, paused queues, and removal of skipped work. Run the test suite as a regular OS user. The embedded database binaries are development dependencies. The suite does not send SMS or require a production database.

For the live deployment acceptance check, book with a name and Indian mobile number and keep the same queue open on two independent devices. Confirm that owner actions update the customer page and that refresh restores the active token. Production builds export `out/` for static hosting with directory indexes. The service worker supplies an offline fallback. Queue mutations require connectivity.

The PostgreSQL suite also tests the Phase 3 upgrade with preexisting queue businesses, versioned workflows, multiple orders per customer, concurrent owner changes, idempotent outbox events, local deadlines, and cross-business privacy. For a hosted order acceptance check, create an order using a consenting test customer's phone, sign in separately, and compare their timeline before and after a ready-for-pickup transition. With a channel enabled and consent recorded, the next worker run processes the corresponding delivery.

## Owner email sign-in

In Supabase Authentication, enable Email and Confirm email. Under Email provider settings set Email OTP Length to 6. Under Email Templates update **Magic Link**, **Confirm signup**, and **Change email address**. Set the subject to **Your Qevanta verification code** and replace the entire body with:

~~~html
<p>Your Qevanta verification code is <strong>{{ .Token }}</strong>.</p>
~~~

Save all three templates. Remove any confirmation link or token-hash URL. Keep your configured Resend custom SMTP sender. Enter the code in the same Qevanta form; resend becomes available after 60 seconds, subject to the provider quota.

## Phase 1 demo

The example businesses use Bengaluru and INR pricing. Saved listings, simulated queues and service orders, and demo business registrations stay in the current browser. Choose **Phase 1 demo** in the dashboard or **Sample listings** in discovery when live queues are configured. Existing device-local records use the original `queueless.demo.v1` storage key.

## Photography

Illustrative photography from Unsplash and Pexels. Pexels photographers include Anna Shvets (tailoring), Andrea Piacquadio (motorcycle service), Cedric Fauntleroy (clinic), and Bulat843 (appliance repair).


### Existing anonymous workspaces

Apply migration `202611300002_permanent_owner_email.sql` after the preceding migrations. Under Authentication > Sign In / Providers, enable Allow manual linking for recovery and enable Allow anonymous sign-ins for isolated customer QR sessions. An existing anonymous owner should open /owner/ in the original signed-in browser, link an unused email, and verify its code before signing out. Linking keeps the same Auth user ID and business memberships. Future logins use the same email on any device.

If the original session was lost or the email belongs to another account, contact the project administrator. Require independent, non-public evidence of ownership and a confirmed destination Auth user. Record the approval and both user IDs, then transfer only the verified business membership in a reviewed database transaction. A public business name or contact phone is insufficient for recovery.

Guest queue booking requires migration `202611300003_contact_queue_booking.sql` and **Authentication → Sign In / Providers → Allow anonymous sign-ins**. Configure Cloudflare Turnstile in Supabase Auth with `NEXT_PUBLIC_TURNSTILE_SITE_KEY` in Vercel for bot protection. Guests manage their token in the browser they booked from. The entered phone is stored as a salted fingerprint and does not prove phone ownership or authorize order tracking.

Apply `202612010001_category_registration.sql` to enable category-specific registration. It merges the former boutique and tailor labels in place, retains their existing queues and order histories, and reserves workspace creation for the email-verified onboarding RPC. Existing owner names remain unset until supplied; new registrations require one. Order businesses can set or clear paired opening and closing times in workspace settings.

## Phase 4 dashboard roadmap

- **4.1 Workspace and owner login.** Restore the email OTP session and open a category dashboard. Switch authorized businesses from the workspace selector. Use **Register another business** to add a second workspace.
- **4.2 Customer management.** Add a private customer directory with order and visit history.
- **4.3 Revenue, expenses and profit.** Separate order value, outstanding balances, confirmed collections and expenses.
- **4.4 Analytics and reporting.** Add business-specific reports with tenant-local reporting periods.

Staff management is deferred for the initial launch. Existing invitation links remain valid under the original policies. Existing owners can access the legacy controls directly at `/owner/workspace/?business=<business-id>&settings=staff`. Queue operations, service orders and WhatsApp updates remain part of the pilot.
