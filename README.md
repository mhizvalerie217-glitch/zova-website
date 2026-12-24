# ZOVA website

The site is static HTML and JavaScript. Guest bookings and the passwordless
admin sign-in use Supabase. The client and Turnstile site keys are public.

## Setup before publishing

1. In the intended Supabase project, review and run `supabase-setup.sql` in the
   SQL Editor. It creates ZOVA-specific booking storage, row-level access rules
   and functions. Do not run it in an unrelated project.
2. Run `enable-secure-bookings.sql` after the setup. It removes direct public
   access to the booking function and allows only the service role to call it.
3. Configure the `TURNSTILE_SECRET_KEY` secret in Supabase Edge Functions; never
   put it in source code or share it. Deploy
   `supabase/functions/zova-booking/index.ts` as `zova-booking` with JWT
   verification **disabled** (guest visitors have no session). The function
   checks Turnstile server-side before using the service role. The production
   hostname is restricted in both the widget and function. Set up a separate
   staging widget and function with its own hostname and secrets for end-to-end
   pre-production tests; never weaken production validation for testing.
4. In Authentication, enable email sign-in. Set the site URL to
   `https://thezovaedits.vercel.app` and add that URL (and any preview URLs you
   intend to use) to the allowed redirect URLs. Supabase's default email sender
   only sends to project team addresses and is not suitable for customers.
5. Sign in with `thezovaedits@gmail.com` and open its confirmation link. That
   confirmed email has admin access. Protect the email account. It must be an
   authorized recipient under the configured email service.
6. Deploy only after testing guest booking, rejection of missing/invalid/reused
   Turnstile tokens and direct anonymous RPC calls, admin access and status
   updates, magic links and pricing end-to-end.

Never put a Supabase secret/service-role key in the website or share it with
customers. The database recalculates the total, and the confirmed admin can
read all bookings and update statuses. This version only supports guest
bookings; customers cannot create an account or track updates. Updates do not
automatically send email or WhatsApp messages; ZOVA should contact guests
directly. Customer accounts require additional work before being enabled.
If verification is unavailable, the form can prepare an email instead.
Customers must send it from their own email app; these enquiries are not
stored in the dashboard or included in client counts.

Client counts are estimates based on matching accounts, emails and phone
numbers. Different contact details for the same person can be counted twice.
The dashboard loads booking records in pages, but has not been load tested.
Turnstile is an anti-bot measure, not a complete rate limit. Add rate limiting,
monitoring, data retention rules, a privacy notice and backups before
production. Review Supabase and hosting quotas as traffic grows.

Pricing is implemented in both `app.js` (preview) and `supabase-setup.sql`
(authoritative total); change and test both when rates change. Coverage is
limited to 1–24 hours in 15-minute increments and 1–100 people; editing
quantities are limited to 100 of each type. Customers with other requirements
should contact ZOVA. The in-person fee is charged once per booking; editing-only
requests do not incur it. Content creation is an add-on to in-person coverage.