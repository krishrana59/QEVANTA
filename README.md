# QueueLess

QueueLess Phase 1 is a mobile-first Next.js application for exploring neighborhood businesses, previewing queues, and tracking service orders. The demo runs without an account or external services. The catalog uses fictional businesses in Bengaluru and INR pricing.

## Run locally

Use Node.js 22 LTS or newer and npm.

```sh
npm ci
npm run dev
```

Open [the development server](http://localhost:3000). No environment variables are required. To prepare a local configuration file, copy `.env.example` to `.env.local`. Its two placeholders are reserved for a future Supabase adapter.

```sh
npm run lint
npm run type-check
npm run build
```

The build creates `out/`, a static export. Serve the directory with an HTTPS static host that supports directory indexes and the exported 404 page. For local production verification, run `npx serve out` and open the localhost URL it prints.

## Routes

| Route                     | Experience                                                                  |
| ------------------------- | --------------------------------------------------------------------------- |
| `/`                       | Landing page, category shortcuts, featured businesses, platform walkthrough |
| `/discover/`              | Business and service search, category and module filters, saved listings    |
| `/businesses/[slug]/`     | Service prices, durations, sample waits, demo queue and order creation      |
| `/businesses/local/?id=…` | Device-local listing created in onboarding                                  |
| `/activity/`              | Customer's queue tickets, service orders, progress, and history             |
| `/owner/`                 | Business switcher, queue and order management, business QR codes            |
| `/owner/register/`        | Business details, service modules, first service, and review                |

## Try the demo

1. Open The Gentleman’s Cut in Discover, select a service, and join its demo queue.
2. Open My activity to see your ticket and the number of customers ahead.
3. Open For business, choose the same shop, and call or complete queued customers. My activity reflects changes in the same browser profile. Open another tab on the same origin to see a storage event update.
4. Open the Orders tab in My activity to inspect the seeded garment alteration. Select Thread & Form in the owner dashboard and mark the order ready or complete.
5. Register a sample business and select one or both service modules. The new profile appears in the owner switcher and in Discover on this device.

The owner dashboard is an openly accessible demo. QR codes encode a business detail URL and require a user action to create a demo ticket. Cross-device scans need a reachable host. A newly registered local listing exists only in its originating browser. Saving a listing, joining a queue, updating an order, and registration use browser storage. Clearing the `queueless.demo.v1` local storage item restores the sample state. Use sample information throughout.

## Architecture

- `src/app` contains the App Router pages, root shell, loading and error boundaries, 404 view, and PWA manifest. Customer activity and owner operations have separate routes and components.
- `src/components` contains reusable listing cards, category icons, notices, empty states, and feature screens.
- `src/lib/types.ts` defines business, service, module, and activity types and the catalog interface. Each activity carries a business ID and customer ID.
- `src/lib/catalog.ts` provides the catalog adapter, initial queue, sample order, and listing links. Existing profiles use statically generated detail routes.
- `src/lib/demo-store.ts` owns browser-local state, seeded records, customer commands, owner commands, and same-origin storage subscriptions. Storage is versioned. If browser storage writes fail, the session uses an in-memory fallback.
- `src/lib/supabase/config.ts` reads the optional public URL and publishable key. Both values can be public. Keep service-role keys and other secrets out of browser configuration.
- `public/sw.js` serves an offline fallback for failed navigation requests. The manifest and local icons support installation on compatible browsers. The worker registers on a production build served over HTTPS or localhost.

## Integration boundary

Phone OTP, multi-user authorization, PostgreSQL persistence, Realtime subscriptions, production ETA calculation, real reservations, payments, and outgoing notifications are deferred. Adding environment values alone does not enable them.

When connecting Supabase, replace the catalog adapter and browser commands with tenant-scoped queries and authenticated operations. Map customer identities to Supabase Auth IDs and owner memberships to business IDs. Enforce access with PostgreSQL row-level security, allocate queue numbers transactionally, and scope Realtime subscriptions by business and customer. Stock photos, sample ratings, and estimates illustrate the interface.

## Photography

Illustrative photography from Unsplash and Pexels. The hero and shop interiors are packaged locally for repeatable previews. Pexels photographers include Anna Shvets (tailoring), Andrea Piacquadio (motorcycle service), Cedric Fauntleroy (clinic), and Bulat843 (appliance repair).
