# Super Admin

Qevanta's `/admin/` uses the existing Supabase email OTP flow for existing accounts. The admin RPCs require an authenticated, confirmed email account on the private platform administrator allowlist. Business ownership alone grants no access. The management views show only the registered owner and business contact details needed for administration.

## Phase 2 controls

- Business suspension closes its queue and pauses any provisioned WhatsApp pilot. Reactivation restores access. Reopening the queue and resuming the pilot are separate actions.
- WhatsApp controls are available for provisioned pilots. Disabling pauses delivery and turns off automatic enrollment. Enabling leaves delivery paused. Resume requires an active business, owner WhatsApp preference enabled and configured limits. Console approval, sender authorizations, consent, opt-outs and existing deployment scope still apply. The database advances the event cutoff when enabling or resuming. Requests already prepared or submitted can still arrive after a pause.
- Limits are updated against the policy the administrator reviewed. If a concurrent change wins, refresh and confirm with the new values. Existing reservations and notification records remain intact.
- Every successful change writes an immutable application audit entry in the same transaction. Audit logs support search, action filtering and pagination. The database stores timestamps with time zones and the dashboard displays them in IST. Legacy logs remain in the existing audit table. The existing suspension RPC uses the same confirmed-email authorization and new audit path.

## Authorize the existing account after approval

In Supabase **Authentication → Users**, verify the existing account's confirmed email and copy its user UUID. Review that UUID with the account owner. In the hosted project's SQL Editor, using a database administrator account, run:

```sql
insert into queue_private.platform_admins (user_id)
select id from auth.users
where id = '<reviewed-existing-user-uuid>'::uuid
  and email is not null
  and email_confirmed_at is not null
  and not is_anonymous
on conflict (user_id) do nothing
returning user_id;
```

An empty result means the account was already allowlisted or failed the eligibility check. Verify membership using that UUID. Grant access directly only to approved individual accounts. Use the matching email and one-time code at `/admin/`. To revoke it, delete only that UUID from `queue_private.platform_admins`. Subsequent dashboard reads and writes then fail immediately.

## Release after approval

1. Review the dry-run against the linked project. Apply `202612050004_super_admin_read_model.sql` if pending, followed by `202612050005_super_admin_management.sql`. Applying them introduces the schema and RPCs. Existing pilot limits, consent, worker scheduling and notification jobs only change when an authorized action explicitly requires it.
2. Build the production static export with the existing public Supabase and Turnstile settings. The admin page uses the same Cloudflare Pages deployment as the rest of the frontend. A Pages deployment includes the existing webhook bundle, so verify its artifact is unchanged before approving a site release. The Supabase Edge Function and cron need no redeployment.
3. Verify an allowlisted account and an ordinary owner, then confirm the worker heartbeat and scheduled invocation history.

## Metric definitions

Registration trends use retained onboarding and queue registration events. Legacy records with no registration event show an unavailable date. Business status reflects suspension, and active order and token counts come from tenant usage.

Daily and monthly WhatsApp windows use Asia/Kolkata. Sent and delivered counts use receipt timestamps. Pending and suppressed jobs are grouped by creation date. Delivery success divides delivered messages by delivered plus failed messages for each period. Pending and blocked jobs are outside that denominator. Daily and monthly expense estimates use the October 2026 India list rate for delivered Indian messages matching the five Utility template routes. Estimates exclude tax, discounts, and Meta billing reconciliation. Internal reservations are shown independently. [Meta INR rate card](https://www.gupshup.ai/resources/wp-content/uploads/2026/11/INR_Oct2026.pdf#page=1)

Cron dispatch and successful pilot worker heartbeats are separate signals. The dashboard reports database reads and their timestamps. Public uptime, Supabase and Cloudflare quota usage, and actual Meta balance or charges require independent authorized sources. Reload a section or use Refresh data for a new snapshot.

## Isolated local preview

Use the existing browser-test prerequisites, including a local PostgREST binary (`POSTGREST_BIN` or on PATH). Build and start the preview from PowerShell:

```powershell
$env:NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:45822'
$env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'local-fixture'
$env:NEXT_PUBLIC_WHATSAPP_VERIFICATION_NUMBER = '14155550123'
npm run build
npm run test:e2e -- --admin-preview
```

The preview starts disposable local Postgres and PostgREST, a mock OTP provider, and static hosting bound to loopback only. Open `http://127.0.0.1:45821/admin/` and use the fixture email and code printed by the command. Stop it with Ctrl+C. The display uses reads from the local fixture database and the preview rejects a production build.
