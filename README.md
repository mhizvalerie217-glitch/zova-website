# ZOVA booking platform

> **Staging only:** This branch contains the creative onboarding, completion,
> private evidence, receipt confirmation, dispute/refund and payout-ledger flows.
> Apply every migration to a staging project and finish end-to-end testing before
> production deployment. Out-of-area approvals and a creative service-area
> directory are not implemented yet.

New bookings require full payment before confirmation. Creatives upload
delivery evidence to private Supabase Storage; the customer can confirm receipt
or open a complaint. Admin decisions are audited. A 15% commission applies to
the full booking amount. For refunds, the more responsible party bears 60% and
the other party bears 40%; amounts round to the nearest kobo. If either share
exceeds that party's earnings, settlement is held for manual review. A booking
supports one refund; an additional refund requires manual reconciliation.
Paystack is not escrow: customer payments settle to ZOVA, and creative payouts
are separate Paystack transfers from ZOVA's Paystack balance.

Automatic transfers are disabled by default with `PAYOUTS_ENABLED=false`.
The daily payout job only considers payouts eligible after customer receipt
confirmation or a no-refund admin decision, and verifies the signed Paystack
transfer webhook against the Transfer Verify API before recording release.
Enable transfers only after testing with Paystack test credentials and a funded
test balance. Network-uncertain transfers and OTP challenges require admin
reconciliation. The current transport fee is the existing fixed ₦15,000 event
allowance; remote editing has no transport allowance. No Maps API is used.

The existing ZOVA website is retained as a static page. Vercel serves it and the
dependency-free Node.js serverless functions under `api/`. Supabase is the
database and admin identity provider; Paystack is used for payment initiation,
server verification, signed webhooks and eligible cancellation refunds.
Administrative API routes share one Vercel function via rewrites in
`vercel.json`; their individual handlers are in `handlers/`.

## Homepage content

The ZOVA logo is stored at `assets/zova-logo.jpg`. The welcome image at
`assets/welcome-editorial.jpg` is an AI-generated illustration, not ZOVA
portfolio photography. Add approved Lagos photography, actual social accounts, published
terms and a privacy policy when supplied; the homepage currently links to email
requests rather than invented policies.

The shared brand tokens and styles for the homepage, creative account, tracker
and admin dashboard live in `assets/brand.css`. Space Grotesk and DM Sans load
from Google Fonts with system fallbacks. The editorial hero uses graphic frames
until approved portfolio photography is supplied. Founder and testimonial
content should only be added when verified material is available.
The creative and admin dashboard themes are scoped in `assets/dashboard.css`.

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
- Content creation: provisional platform rates of ₦40,000 for two short videos
  or ₦100,000 for two long videos, each with up to two hours of coverage. The
  ₦15,000 event transport allowance is added. An owner can change these rates
  in the pricing dashboard; selected creatives use these platform rates.
- Photography bookings, including full-event packages, may include zero or more
  edited pictures. Each picture is charged in addition to the coverage price:
  the selected creative's per-picture rate applies, or ₦6,800 per picture by
  default when ZOVA assigns a creative. Admins can update the platform rate.
  Photographers must save their per-picture rate before clients can request
  edited pictures from them; existing bookings keep their original price.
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
2. Apply the remaining migrations in order:
   `202612280001_creative_profiles.sql`,
   `202612280002_full_payment.sql`, and
   `202612280003_delivery_disputes_payouts.sql`,
   `202612290001_optional_creative.sql`, and
   `202612290002_creative_profile_photos.sql`, and
   `202701010001_creative_marketplace.sql`.
   The delivery migration creates the private evidence bucket and restricted
   workflow/payout tables. The profile photo migration creates a public photo
   bucket: approved creatives can upload a photo, and its URL is public even
   if the profile is subsequently suspended. APIs use the service-role key
   server-side only.

The directory shows a "Verified · ZOVA approved" badge for approved creatives; it
indicates ZOVA approval, not independent identity verification. Creatives can
add a profile picture after approval. Images are resized in the browser and
uploaded as JPEGs.
3. Create the main admin Auth account for `thezovaedits@gmail.com`. Admin sign
   in uses that Supabase account's email and password. The dashboard can invite
   and deactivate additional administrators.
4. Add `https://thezovaedits.vercel.app/admin.html` to the Supabase Auth redirect
   URL allowlist. Configure Auth password rules and Supabase Auth email delivery.
   Do not expose the service-role key in the browser or commit it to the repository.
   Password recovery links landing on the homepage are forwarded to the admin
   password setup page. After setting a password, administrators sign in normally.

For staging, apply all migrations in order, enable Supabase email signup
and confirmation, and
allow the deployed `/creative.html` URL in the Auth redirect allowlist.
Creatives register and confirm their email, sign in, and submit a profile for
admin review. Only approved profiles appear in the booking form. The selected
creative is checked and assigned atomically when the booking is created.
Existing bookings remain unassigned. After approval, creatives must save rates
before customers can select them for a booking. The account form requests rates
only for the services they offer; combined packages apply when both photography
and videography are offered. Their rates determine the quote
for their selected services; event bookings also include the platform transport
allowance, and packages cover four hours before extra-hour rates apply. When
ZOVA assigns a creative later, platform rates remain in effect. Quotes are
recalculated at submission, and existing booking rate snapshots are preserved.
Creatives can add up to ten public HTTPS image links as their portfolio; applicants
can include links for admin vetting. Clients can publish one review per completed
booking through their private tracking link, and a five-star review earns a badge.
Review text and the customer name are public. Creatives submit a Nigerian bank code and account number; Paystack
resolves the account and registers a transfer recipient. ZOVA must approve the
recipient before it can receive payouts.

Choosing a creative is optional. A chosen creative must be approved and offer
the selected services; otherwise the booking is saved unassigned and an admin
assigns a creative from the dashboard. Apply
`202612290001_optional_creative.sql` before (or with) deploying this behaviour.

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
- `PAYOUTS_ENABLED=false` (leave disabled until Paystack transfers are tested)
- `CRON_SECRET` (a long random value used to authorize the scheduled reminder
  function)

  Reminders run at 08:00 UTC and the payout worker at 08:15 UTC. Leave payouts
  disabled until transfer verification and OTP/manual recovery have been tested.
  Notification retries and deadlines may take up to a day to process.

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