-- Customers may book without choosing a creative; ZOVA assigns one later.
create or replace function public.create_booking_request(p_booking jsonb, p_token_hash text, p_expires_at timestamptz)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp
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
  created := public.create_booking_request_v1(p_booking, p_token_hash, p_expires_at);
  update public.bookings set creative_id = profile.user_id where id = (created->>'id')::uuid;
  return created;
end;
$$;
revoke all on function public.create_booking_request(jsonb, text, timestamptz) from public, anon, authenticated;
grant execute on function public.create_booking_request(jsonb, text, timestamptz) to service_role;
