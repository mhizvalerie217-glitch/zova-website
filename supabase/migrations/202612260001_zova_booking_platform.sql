create extension if not exists pgcrypto;

create table if not exists public.pricing_config (
  id integer primary key default 1 check (id = 1),
  rates jsonb not null,
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id)
);

insert into public.pricing_config (id, rates)
values (1, '{
  "photographyFirstPersonPerHour":8000,
  "photographyAdditionalPersonPerHour":6000,
  "videographyFirstPersonPerHour":10000,
  "videographyAdditionalPersonPerHour":8000,
  "transportationAllowance":15000,
  "eventPackageBase":80000,
  "eventPackageIncludedHours":4,
  "eventPackageAdditionalHour":15000,
  "romanticPackageBase":40000,
  "romanticPackageIncludedHours":4,
  "romanticPackageAdditionalHour":12000,
  "shortEdit":8000,
  "longEdit":15000
}'::jsonb)
on conflict (id) do nothing;

create table if not exists public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  role text not null default 'admin' check (role in ('admin')),
  active boolean not null default true,
  invited_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  customer_name text not null,
  customer_email text not null,
  customer_phone text not null,
  whatsapp_opt_in boolean not null default false,
  event_type text not null,
  event_start timestamptz,
  location text not null,
  duration_hours numeric(6,2) not null default 0 check (duration_hours >= 0),
  attendees_count integer not null check (attendees_count > 0),
  coverage_preference text not null check (coverage_preference in ('selected_people','everyone','package')),
  coverage_count integer not null check (coverage_count >= 0),
  coverage_category text not null,
  booking_mode text not null check (booking_mode in ('standard','package','editing')),
  package_type text,
  services text[] not null,
  edit_type text,
  details text,
  price_total_naira bigint not null check (price_total_naira >= 0),
  price_service_naira bigint not null check (price_service_naira >= 0),
  price_transport_naira bigint not null check (price_transport_naira >= 0),
  price_snapshot jsonb not null,
  pricing_version integer not null,
  status text not null default 'requested'
    check (status in ('requested','approved','awaiting_deposit','confirmed','completed','declined','cancelled')),
  payment_status text not null default 'unpaid'
    check (payment_status in ('unpaid','deposit_due','deposit_paid','balance_due','paid','refund_pending','refunded')),
  deposit_deadline timestamptz,
  balance_deadline timestamptz,
  approved_at timestamptz,
  approved_by uuid references auth.users(id),
  cancellation_requested_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
  ,check (
    (booking_mode = 'editing' and duration_hours = 0)
    or (booking_mode <> 'editing' and event_start is not null and duration_hours > 0)
  )
);

create table if not exists public.booking_access_tokens (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.booking_messages (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  body text not null,
  visibility text not null check (visibility in ('customer','internal')),
  author_user_id uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete restrict,
  provider text not null default 'paystack',
  reference text not null unique,
  purpose text not null check (purpose in ('deposit','balance')),
  amount_kobo bigint not null check (amount_kobo > 0),
  currency text not null default 'NGN' check (currency = 'NGN'),
  status text not null default 'pending' check (status in ('pending','verified','failed','refund_pending','refund_failed','refunded')),
  authorization_url text,
  provider_transaction_id text,
  refund_reference text,
  verified_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.booking_status_history (
  id bigserial primary key,
  booking_id uuid not null references public.bookings(id) on delete cascade,
  old_status text,
  new_status text not null,
  actor_user_id uuid references auth.users(id),
  note text,
  created_at timestamptz not null default now()
);

create table if not exists public.audit_log (
  id bigserial primary key,
  action text not null,
  entity_type text not null,
  entity_id text,
  actor_user_id uuid references auth.users(id),
  actor_email text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.notification_jobs (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  event text not null,
  channel text not null check (channel in ('email','whatsapp')),
  recipient text not null,
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending','sent','failed','not_configured','not_requested')),
  attempts integer not null default 0,
  last_error text,
  last_attempt_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.api_rate_limits (
  rate_key text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (rate_key, window_start)
);

create index if not exists bookings_created_at_idx on public.bookings (created_at desc);
create index if not exists bookings_status_start_idx on public.bookings (status, event_start);
create index if not exists bookings_email_idx on public.bookings (lower(customer_email));
create index if not exists payments_booking_created_idx on public.payments (booking_id, created_at desc);
create unique index if not exists payments_one_open_attempt_idx on public.payments (booking_id, purpose) where status = 'pending';
create index if not exists booking_messages_customer_idx on public.booking_messages (booking_id, visibility, created_at);

create or replace function public.create_booking_request(p_booking jsonb, p_token_hash text, p_expires_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  created_booking public.bookings%rowtype;
begin
  insert into public.bookings (
    reference, customer_name, customer_email, customer_phone, whatsapp_opt_in,
    event_type, event_start, location, duration_hours, attendees_count,
    coverage_preference, coverage_count, coverage_category, booking_mode,
    package_type, services, edit_type, details, price_total_naira,
    price_service_naira, price_transport_naira, price_snapshot, pricing_version
  ) values (
    p_booking->>'reference',
    p_booking->>'customer_name',
    lower(p_booking->>'customer_email'),
    p_booking->>'customer_phone',
    coalesce((p_booking->>'whatsapp_opt_in')::boolean, false),
    p_booking->>'event_type',
    nullif(p_booking->>'event_start', '')::timestamptz,
    p_booking->>'location',
    coalesce((p_booking->>'duration_hours')::numeric, 0),
    (p_booking->>'attendees_count')::integer,
    p_booking->>'coverage_preference',
    (p_booking->>'coverage_count')::integer,
    p_booking->>'coverage_category',
    p_booking->>'booking_mode',
    p_booking->>'package_type',
    array(select jsonb_array_elements_text(p_booking->'services')),
    p_booking->>'edit_type',
    p_booking->>'details',
    (p_booking->>'price_total_naira')::bigint,
    (p_booking->>'price_service_naira')::bigint,
    (p_booking->>'price_transport_naira')::bigint,
    p_booking->'price_snapshot',
    (p_booking->>'pricing_version')::integer
  ) returning * into created_booking;

  insert into public.booking_access_tokens (booking_id, token_hash, expires_at)
    values (created_booking.id, p_token_hash, p_expires_at);
  insert into public.booking_status_history (booking_id, new_status, note)
    values (created_booking.id, 'requested', 'Customer submitted a booking request.');
  return jsonb_build_object('id', created_booking.id, 'reference', created_booking.reference);
end;
$$;

revoke all on function public.create_booking_request(jsonb, text, timestamptz) from public, anon, authenticated;
grant execute on function public.create_booking_request(jsonb, text, timestamptz) to service_role;

alter table public.pricing_config enable row level security;
alter table public.admin_users enable row level security;
alter table public.bookings enable row level security;
alter table public.booking_access_tokens enable row level security;
alter table public.booking_messages enable row level security;
alter table public.payments enable row level security;
alter table public.booking_status_history enable row level security;
alter table public.audit_log enable row level security;
alter table public.notification_jobs enable row level security;
alter table public.api_rate_limits enable row level security;

revoke all on table public.pricing_config, public.admin_users, public.bookings,
  public.booking_access_tokens, public.booking_messages, public.payments,
  public.booking_status_history, public.audit_log, public.notification_jobs,
  public.api_rate_limits from anon, authenticated;
grant all on table public.pricing_config, public.admin_users, public.bookings,
  public.booking_access_tokens, public.booking_messages, public.payments,
  public.booking_status_history, public.audit_log, public.notification_jobs,
  public.api_rate_limits to service_role;
revoke all on sequence public.booking_status_history_id_seq, public.audit_log_id_seq
  from anon, authenticated;
grant all on sequence public.booking_status_history_id_seq, public.audit_log_id_seq
  to service_role;

create or replace function public.consume_rate_limit(p_key text, p_window_start timestamptz, p_limit integer)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  current_hits integer;
begin
  insert into public.api_rate_limits (rate_key, window_start, hits)
    values (p_key, p_window_start, 1)
  on conflict (rate_key, window_start)
    do update set hits = public.api_rate_limits.hits + 1
  returning hits into current_hits;
  return current_hits <= p_limit;
end;
$$;
revoke all on function public.consume_rate_limit(text, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, timestamptz, integer) to service_role;

create or replace function public.record_verified_payment(p_reference text, p_transaction_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  payment_row public.payments%rowtype;
  booking_row public.bookings%rowtype;
  expected_kobo bigint;
begin
  select * into payment_row from public.payments where reference = p_reference for update;
  if not found then raise exception 'Payment reference not found'; end if;
  select * into booking_row from public.bookings where id = payment_row.booking_id for update;
  if payment_row.status in ('verified','refund_pending','refund_failed','refunded') then
    return jsonb_build_object(
      'already_processed', true,
      'booking_id', payment_row.booking_id,
      'purpose', payment_row.purpose,
      'cancelled_booking', booking_row.status = 'cancelled'
    );
  end if;
  if payment_row.status <> 'pending' then raise exception 'Payment is not pending'; end if;

  if payment_row.purpose = 'deposit' then
    if booking_row.status = 'cancelled' then
      expected_kobo := round(booking_row.price_total_naira * 100 * 0.60);
      if payment_row.amount_kobo <> expected_kobo then raise exception 'Payment amount does not match the cancelled booking'; end if;
      update public.payments
        set status = 'verified', provider_transaction_id = p_transaction_id, verified_at = now()
        where id = payment_row.id;
      update public.bookings
        set payment_status = 'refund_pending', updated_at = now()
        where id = booking_row.id;
      return jsonb_build_object(
        'already_processed', false,
        'booking_id', payment_row.booking_id,
        'purpose', payment_row.purpose,
        'cancelled_booking', true
      );
    end if;
    if booking_row.status not in ('approved','awaiting_deposit') then
      raise exception 'Booking is not approved for a deposit';
    end if;
    expected_kobo := round(booking_row.price_total_naira * 100 * 0.60);
  else
    if booking_row.status not in ('confirmed','completed') then raise exception 'Booking is not confirmed'; end if;
    if now() < booking_row.event_start + make_interval(hours => booking_row.duration_hours::integer) then
      raise exception 'Balance cannot be paid before the event ends';
    end if;
    expected_kobo := booking_row.price_total_naira * 100
      - round(booking_row.price_total_naira * 100 * 0.60);
  end if;
  if payment_row.amount_kobo <> expected_kobo then raise exception 'Payment amount does not match the booking'; end if;

  update public.payments
    set status = 'verified', provider_transaction_id = p_transaction_id, verified_at = now()
    where id = payment_row.id;
  if payment_row.purpose = 'deposit' then
    update public.bookings
      set status = 'confirmed',
          payment_status = 'deposit_paid',
          balance_deadline = event_start + make_interval(hours => duration_hours::integer) + interval '24 hours',
          updated_at = now()
      where id = booking_row.id;
    insert into public.booking_status_history (booking_id, old_status, new_status, note)
      values (booking_row.id, booking_row.status, 'confirmed', 'Deposit verified by Paystack.');
  else
    update public.bookings set payment_status = 'paid', updated_at = now() where id = booking_row.id;
  end if;
  return jsonb_build_object('already_processed', false, 'booking_id', payment_row.booking_id, 'purpose', payment_row.purpose);
end;
$$;

revoke all on function public.record_verified_payment(text, text) from public, anon, authenticated;
grant execute on function public.record_verified_payment(text, text) to service_role;
