# ZOVA booking platform

> **Work in progress:** Creative registration, profile review and selection are
> a first stage only. The completion, receipt, evidence, complaint, commission,
> payout and dispute-refund workflows are not implemented. Do not deploy this
> branch as the requested payout system or make payouts based on these changes.

The admin booking view provides a **preview only** for a single partial refund
on a fully paid booking with no existing refund. It allocates a 15% commission
on the full price and divides the refund 60/40, with the more responsible party
paying 60%. Shares round to the nearest kobo, with the creative receiving the
remainder. If either party's share exceeds their earnings, the preview requires
manual settlement. It does not record a decision, hold a payout, or initiate a
refund. Multiple refunds and full refunds require a separate workflow.

The existing ZOVA website is retained as a static page. Vercel serves it and the
dependency-free Node.js serverless functions under `api/`. Supabase is the
database and admin identity provider; Paystack is used for payment initiation,
server verification, signed webhooks and eligible cancellation refunds.

## Booking and price rules

- Standard photography: ₦8,000 per hour for the first person and ₦6,000 per
  hour for each additional person.
- Standard videography: ₦10,000 per hour for the first person and ₦8,000 per
  hour for each additional person. Selecting both services adds both prices.
- Standard event transport allowance: ₦15,000 is added by the server to the
  final total. The public pricing and estimate endpoints never return this
  internal allowance as a separate amount.
- Birthday/wedding full-event package: ₦80,000 for up to 4 hours, then ₦15,000
  per additional rounded-up hour.
- Proposal/romantic-date full-event package: ₦40,000 for up to 4 hours, then
  ₦12,000 per additional rounded-up hour.
- Both special packages include full-event photography and videography.
- Video editing: ₦8,000 for a 30-second-to-2-minute short edit; ₦15,000 for a
  long vlog or YouTube video over 2 minutes. Editing has no event transport fee.
- Partial event hours round up to the next whole hour. Event bookings support
  overnight start times and durations up to 48 hours.
- New approved bookings require full payment within 24 hours. Only a verified
  full payment confirms a booking. Existing bookings with a prior payment
  attempt retain their original deposit-and-balance flow so previously issued
  payment links cannot cause duplicate charges. Cancellation requests are
  handled by email; the existing 48-hour
  policy applies and eligible refunds are requested from Paystack to the
  original payment source.

The calculator estimate is obtained from the server. Booking submission
recalculates the price server-side and saves a pricing snapshot. The admin may
change the estimate before payment; pricing edits are blocked while a Paystack
payment attempt is pending and after a payment has been received.

## Supabase setup

1. Create a Supabase project and run
   `supabase/migrations/202612260001_zova_booking_platform.sql` in the SQL
   editor.
2. The migration creates the booking, token, pricing, payment, notification,
   admin, audit and status-history tables. It enables row-level security and
   revokes direct `anon` and `authenticated` table access. The server uses the
   service-role key only in Vercel functions.
3. Create the main admin Auth account for `thezovaedits@gmail.com`. Admin sign
   in uses that Supabase account's email and password. The dashboard can invite
   and deactivate additional administrators.
4. Add `https://thezovaedits.vercel.app/admin.html` to the Supabase Auth redirect
   URL allowlist. Configure Auth password rules and Supabase Auth email delivery.
   Do not expose the service-role key in the browser or commit it to the repository.
   Password recovery links landing on the homepage are forwarded to the admin
   password setup page. After setting a password, administrators sign in normally.

For testing this unfinished branch, apply
`supabase/migrations/202612280001_creative_profiles.sql` and then
`supabase/migrations/202612280002_full_payment.sql` after the original
migration on a test project, enable Supabase email signup and confirmation, and
allow the deployed `/creative.html` URL in the Auth redirect allowlist.
Creatives register and confirm their email, sign in, and submit a profile for
admin review. Only approved profiles appear in the booking form. The selected
creative is checked and assigned atomically when the booking is created.
Existing bookings remain unassigned. The existing price calculation is still
platform-wide; creative-specific pricing and content-creation bookings are not
implemented. No creative account can release a payout.

The migration changes booking creation to require a creative. Coordinate the
database and application rollout in a maintenance window, and ensure approved
creatives are available before accepting new requests. Do not apply it to
production until the remaining workflows and end-to-end testing are complete.

Customer tracking tokens are high-entropy, stored only as hashes, expire after
one year and travel in URL fragments rather than server-visible query strings.
Notification payloads, which can include a tracking link, are encrypted at rest
using a key derived from the server-only Supabase service-role key.

## Vercel setup

Set the variables in `.env.example` in Vercel Project Settings. Required for
booking and admin operation:

- `APP_URL=https://thezovaedits.vercel.app`
- `ADMIN_EMAIL=thezovaedits@gmail.com`
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
- `PAYSTACK_SECRET_KEY`
- `CRON_SECRET` (a long random value used to authorize the scheduled reminder
  function)

  The notification and deadline Cron runs once daily at 09:00 West Africa Time
  (08:00 UTC), which is supported on Vercel Hobby. Notification retries and
  payment-deadline updates may take up to a day to process.

The browser uses only same-origin API endpoints; secrets stay in server
environment variables. Deploying this repository to the confirmed Vercel
project is required before the live calculator and APIs work.

## Payment setup

In Paystack, configure the webhook URL:

`https://thezovaedits.vercel.app/api/paystack-webhook`

The webhook validates Paystack's SHA-512 signature and independently verifies
the transaction reference, amount and NGN currency with Paystack before an
atomic database function records payment and confirms a booking. Set Paystack
to test mode first and verify full payments, existing deposit and balance
links, duplicate webhooks and refund flows before switching to live mode.

## Email and WhatsApp notifications

Email delivery uses Resend's API. Configure a verified sender and set
`RESEND_API_KEY` and `ZOVA_FROM_EMAIL`; the recipient for admin notices is
`ADMIN_EMAIL`.

WhatsApp uses the Meta WhatsApp Business Cloud API. Configure the business
sender, access token, Graph API version, approved templates and template names
in the matching `WHATSAPP_*` variables. Customer WhatsApp notifications are
sent only when a customer opts in. Admin request alerts use
`ZOVA_WHATSAPP_NUMBER`, set to `+2348123555812` by default.
Full-payment approval, completion and payment-received messages use separate
`WHATSAPP_TEMPLATE_APPROVE_FULL_PAYMENT`, `WHATSAPP_TEMPLATE_COMPLETE_FULL_PAYMENT`
and `WHATSAPP_TEMPLATE_FULL_PAYMENT_RECEIVED` templates so older
deposit-specific templates are not reused.

Email/WhatsApp credentials and approved template names are not present in the
repository. Until configured, notification attempts are explicitly marked
`not_configured`; they are visible in the admin dashboard and retried by the
daily Vercel Cron. Failed sends are retried up to five times.

## Local checks

There are no npm dependencies. Run the focused price tests with:

```sh
node --test tests/*.test.js
```

The SQL migration and Vercel environment configuration must be applied in their
respective accounts before end-to-end testing or launch. No production
credentials belong in this repository.