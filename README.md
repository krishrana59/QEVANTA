# QueueLess

QueueLess is a mobile-first Next.js PWA for neighborhood businesses. Phase 2 adds persistent, phone-verified queues on Supabase. The Phase 1 example catalog, saved listings, simulated service orders, local workspaces, and offline fallback are still available.

## Run locally

Use Node.js 22 or newer and npm. Install dependencies with `npm ci`, start `npm run dev`, and open [localhost:3000](http://localhost:3000). Without a Supabase configuration the app opens the labeled demo. Real token issuance requires the setup below.

## Enable live queues

1. Create a Supabase project. Enable Phone Auth, allow phone sign-ups, require phone confirmation, and configure an SMS provider. Use phone OTP as the authentication method for this app. Keep SMS provider credentials in Supabase. Set appropriate OTP rate limits for your deployment. [Supabase phone sign-in](https://supabase.com/docs/guides/auth/phone-login)
2. Apply the SQL files in `supabase/migrations/` to the project in filename order. Each file runs in a transaction. They assume a standard Supabase project with Auth, the Data API, the `anon` and `authenticated` roles, and the default `supabase_realtime` publication. You can use the Supabase SQL editor or the CLI commands below. If your project already has tables with these names, review and reconcile the schema before applying the migrations.
3. Enable the project's Realtime service. The migration adds `public.queues` to its publication. Limit exposed Data API schemas to the intended public API. Keep `queue_private` and `auth` private.
4. Copy `.env.example` to `.env.local`. Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` from the same project. The browser only needs the publishable key. Restart the dev server or rebuild the static export after setting these values.
5. Open **For business → Register a business**. Verify the owner's phone, enter shop details, and create the first service. In the owner dashboard, set hours, timezone, provider count, capacity, and grace period. Open the queue when ready.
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
| `/queue/?shop=<business-uuid>` | Shared QR and remote entry point, service selection, SMS verification, token, arrival, cancellation, and live status |
| `/activity/` | Recover active tokens and earlier visits after signing in |
| `/owner/` | Owner-only business switcher, current service, waiting list, controls, history, configuration, and QR |
| `/owner/register/` | Phone-verified registration with a closed queue by default |
| `/businesses/[slug]/` and `/businesses/local/` | Preserved Phase 1 examples and device-local profiles |

Use separate browser profiles or devices for an owner and a customer. Test the public link, join as a verified customer, mark your arrival, then use **Call next** and **Complete & next** as the owner. Refresh or reconnect to recover the same token. Real tokens and business profiles are stored in PostgreSQL. SMS for sign-in is the only messaging integration in this phase.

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

Clients perform mutations through scoped PostgreSQL functions. Each function uses a fixed search path and checks the authenticated customer's identity or the shop's owner membership. Phone verification checks the confirmed Auth phone and the OTP session claim. Auth stores the phone number, and a private salted fingerprint enforces duplicate prevention. Public queue workloads contain timing and ordinal data. Customer IDs, phone numbers, and private token IDs are excluded from the public snapshot.

Queue events provide persistent inputs for Phase 4. Notification preferences default to disabled. This version has no queue notification sender or delivery claims.

## Checks and production build

```sh
npm run lint
npm run type-check
npm test
npm run build
```

The tests start a disposable PostgreSQL cluster on loopback, install an Auth role/claims fixture, and apply the actual migrations. Independent connections exercise concurrent admissions, duplicate phones, retries, capacity, transitions, grace periods, tenant isolation, and access control. Deterministic estimate tests cover parallel providers, elapsed service, paused queues, and removal of skipped work. Run the test suite as a regular OS user. The embedded database binaries are development dependencies. The suite does not send SMS or require a production database.

For the live deployment acceptance check, verify a real SMS code and keep the same queue open on two independent devices. Confirm that owner actions update the customer page and that refresh restores the active token. Production builds export `out/` for static hosting with directory indexes. The service worker supplies an offline fallback. Queue mutations require connectivity.

## Phase 1 demo

The example businesses use Bengaluru and INR pricing. Saved listings, simulated queues and service orders, and demo business registrations stay in the current browser. Choose **Phase 1 demo** in the dashboard or **Sample listings** in discovery when live queues are configured. Existing device-local records use the original `queueless.demo.v1` storage key.

## Photography

Illustrative photography from Unsplash and Pexels. Pexels photographers include Anna Shvets (tailoring), Andrea Piacquadio (motorcycle service), Cedric Fauntleroy (clinic), and Bulat843 (appliance repair).
