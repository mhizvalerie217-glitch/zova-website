alter table public.creative_profiles
  add column rates jsonb,
  add column portfolio jsonb not null default '[]'::jsonb;

create table public.creative_reviews (
  booking_id uuid primary key references public.bookings(id),
  creative_id uuid not null references public.creative_profiles(user_id),
  reviewer_name text not null,
  rating integer not null check (rating between 1 and 5),
  body text not null check (length(trim(body)) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index creative_reviews_creative_idx on public.creative_reviews(creative_id, created_at desc);
alter table public.creative_reviews enable row level security;
revoke all on public.creative_reviews from public, anon, authenticated;
grant all on public.creative_reviews to service_role;

create function public.submit_creative_review(p_token_hash text, p_rating integer, p_body text)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare b public.bookings%rowtype;
begin
  select bookings.* into b from public.bookings
    join public.booking_access_tokens t on t.booking_id = bookings.id
    where t.token_hash = p_token_hash and t.revoked_at is null and t.expires_at > now()
    for update of bookings;
  if not found then raise exception 'Tracking link is invalid or expired'; end if;
  if b.creative_id is null or b.status not in ('completed', 'payout_eligible', 'payout_released') then
    raise exception 'Only completed bookings with an assigned creative can be reviewed';
  end if;
  if p_rating not between 1 and 5 or length(trim(p_body)) not between 1 and 2000 then
    raise exception 'Enter a rating and review';
  end if;
  if exists (select 1 from public.creative_reviews where booking_id = b.id) then
    raise exception 'This booking has already been reviewed';
  end if;
  insert into public.creative_reviews(booking_id, creative_id, reviewer_name, rating, body)
    values (b.id, b.creative_id, b.customer_name, p_rating, trim(p_body));
end;
$$;
revoke all on function public.submit_creative_review(text, integer, text) from public, anon, authenticated;
grant execute on function public.submit_creative_review(text, integer, text) to service_role;

create or replace function public.create_booking_request(p_booking jsonb, p_token_hash text, p_expires_at timestamptz)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  profile public.creative_profiles%rowtype;
  created jsonb;
  required_services text[];
begin
  if p_booking->>'creative_id' is null then
    return public.create_booking_request_v1(p_booking, p_token_hash, p_expires_at);
  end if;
  select * into profile from public.creative_profiles
    where user_id = (p_booking->>'creative_id')::uuid for share;
  if not found or profile.status <> 'approved' then raise exception 'Creative is not available'; end if;
  select array_agg(value) into required_services from jsonb_array_elements_text(p_booking->'services');
  if required_services is null or not required_services <@ profile.services then
    raise exception 'Creative does not offer the selected services';
  end if;
  if profile.rates is null or profile.rates is distinct from p_booking->'price_snapshot'->'creativeRates' then
    raise exception 'Creative rates have changed';
  end if;
  created := public.create_booking_request_v1(p_booking, p_token_hash, p_expires_at);
  update public.bookings set creative_id = profile.user_id where id = (created->>'id')::uuid;
  return created;
end;
$$;
