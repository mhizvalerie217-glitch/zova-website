create table public.creative_profiles (
  user_id uuid primary key references auth.users(id) on delete restrict,
  display_name text not null check (length(trim(display_name)) between 2 and 100),
  services text[] not null check (
    cardinality(services) > 0
    and services <@ array['photography','videography','editing','content_creation']::text[]
  ),
  status text not null default 'pending' check (status in ('pending','approved','suspended','rejected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.creative_profiles enable row level security;
revoke all on table public.creative_profiles from public, anon, authenticated;
grant all on table public.creative_profiles to service_role;

alter table public.bookings add column creative_id uuid references public.creative_profiles(user_id);

create function public.review_creative_profile(p_user_id uuid, p_status text, p_actor_id uuid, p_actor_email text)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare previous_status text;
begin
  if p_status not in ('approved','suspended','rejected') then
    raise exception 'Invalid profile decision';
  end if;
  select status into previous_status from public.creative_profiles where user_id = p_user_id for update;
  if not found then raise exception 'Creative profile not found'; end if;
  update public.creative_profiles set status = p_status, updated_at = now() where user_id = p_user_id;
  insert into public.audit_log(action, entity_type, entity_id, actor_user_id, actor_email, details)
    values ('creative_profile_reviewed', 'creative_profile', p_user_id::text, p_actor_id, p_actor_email,
      jsonb_build_object('previous_status', previous_status, 'status', p_status));
end;
$$;
revoke all on function public.review_creative_profile(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.review_creative_profile(uuid, text, uuid, text) to service_role;

-- Keep the existing atomic booking creation and extend it within the same transaction.
alter function public.create_booking_request(jsonb, text, timestamptz) rename to create_booking_request_v1;
revoke all on function public.create_booking_request_v1(jsonb, text, timestamptz) from public, anon, authenticated, service_role;

create function public.create_booking_request(p_booking jsonb, p_token_hash text, p_expires_at timestamptz)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  profile public.creative_profiles%rowtype;
  created jsonb;
  required_services text[];
begin
  select * into profile from public.creative_profiles
    where user_id = (p_booking->>'creative_id')::uuid for share;
  if not found or profile.status <> 'approved' then raise exception 'Creative is not available'; end if;
  select array_agg(value) into required_services from jsonb_array_elements_text(p_booking->'services');
  if required_services is null or not required_services <@ profile.services then
    raise exception 'Creative does not offer the selected services';
  end if;
  created := public.create_booking_request_v1(p_booking, p_token_hash, p_expires_at);
  update public.bookings set creative_id = profile.user_id where id = (created->>'id')::uuid;
  return created;
end;
$$;
revoke all on function public.create_booking_request(jsonb, text, timestamptz) from public, anon, authenticated;
grant execute on function public.create_booking_request(jsonb, text, timestamptz) to service_role;
