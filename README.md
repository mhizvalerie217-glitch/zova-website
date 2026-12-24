# ZOVA website

The site is static HTML and JavaScript. Bookings and passwordless email accounts
use Supabase; the client key in `app.js` is a publishable key, not a secret.

## Setup before publishing

1. In the intended Supabase project, review and run `supabase-setup.sql` in the
   SQL Editor. It creates ZOVA-specific booking storage, row-level access rules
   and functions. Do not run it in an unrelated project.
2. In Authentication, enable email sign-in. Set the site URL to
   `https://thezovaedits.vercel.app` and add that URL (and any preview URLs you
   intend to use) to the allowed redirect URLs. Configure an email sender and
   verify that signup and magic links work for real customers; Supabase's
   default email service is restricted and not intended for production volume.
3. Create an account with `thezovaedits@gmail.com` and open its confirmation
   link. That confirmed email has admin access. Protect the email account.
4. Deploy the site only after setup. Test guest and signed-in bookings, the
   admin dashboard, status updates, magic links and pricing end-to-end.

Never put a Supabase secret/service-role key in the website or share it with
customers. The database recalculates the total and restricts access: signed-in
customers can read their own bookings, and the confirmed admin can read all
bookings and update statuses. Guest bookings are visible to the admin but
cannot be claimed or tracked through an account. Customers must sign in before
booking if they want online status updates. Updates do not automatically send
email or WhatsApp messages; ZOVA should contact guests directly.

Client counts are estimates based on matching accounts, emails and phone
numbers. Different contact details for the same person can be counted twice.
The dashboard loads booking records in pages, but has not been load tested.
Before production, add server-enforced anti-spam/rate limiting or CAPTCHA for
public guest submissions and consider data retention, privacy notices and
backups. Review Supabase and hosting quotas as traffic grows.

Pricing is implemented in both `app.js` (preview) and `supabase-setup.sql`
(authoritative total); change and test both when rates change. Coverage is
limited to 1–24 hours in 15-minute increments and 1–100 people; editing
quantities are limited to 100 of each type. Customers with other requirements
should contact ZOVA. The in-person fee is charged once per booking; editing-only
requests do not incur it. Content creation is an add-on to in-person coverage.