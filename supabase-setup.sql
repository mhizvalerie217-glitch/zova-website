-- Run once in the Supabase SQL editor for the ZOVA project.
create extension if not exists pgcrypto;

create table if not exists public.zova_bookings (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  user_id uuid references auth.users(id) on delete set null,
  name text not null,
  phone text,
  email text,
  event_date date,
  location text,
  occasion text,
  details text,
  photography boolean not null,
  videography boolean not null,
  people integer,
  duration_minutes integer,
  content_creation boolean not null,
  vlog_count integer not null,
  youtube_count integer not null,
  event_video_count integer not null,
  total_naira numeric(12,2) not null,
  status text not null default 'Pending'
    check (status in ('Pending', 'Confirmed', 'In progress', 'Delivered', 'Cancelled'))
);

alter table public.zova_bookings enable row level security;
revoke all on public.zova_bookings from anon, authenticated;
grant select on public.zova_bookings to authenticated;

create or replace function public.is_zova_admin()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from auth.users
    where id = auth.uid()
      and lower(email) = 'thezovaedits@gmail.com'
      and email_confirmed_at is not null
  );
$$;
revoke all on function public.is_zova_admin() from public;
grant execute on function public.is_zova_admin() to authenticated;

drop policy if exists "Customers and admin can read bookings" on public.zova_bookings;
create policy "Customers and admin can read bookings" on public.zova_bookings
  for select to authenticated
  using (user_id = auth.uid() or public.is_zova_admin());

create or replace function public.create_zova_booking(p_booking jsonb)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_name text := trim(coalesce(p_booking->>'name', ''));
  v_phone text := trim(coalesce(p_booking->>'phone', ''));
  v_email text := lower(trim(coalesce(p_booking->>'email', '')));
  v_photo boolean := coalesce((p_booking->>'photography')::boolean, false);
  v_video boolean := coalesce((p_booking->>'videography')::boolean, false);
  v_content boolean := coalesce((p_booking->>'content_creation')::boolean, false);
  v_people integer := coalesce((p_booking->>'people')::integer, 0);
  v_minutes integer := coalesce((p_booking->>'duration_minutes')::integer, 0);
  v_vlogs integer := coalesce((p_booking->>'vlog_count')::integer, 0);
  v_youtube integer := coalesce((p_booking->>'youtube_count')::integer, 0);
  v_events integer := coalesce((p_booking->>'event_video_count')::integer, 0);
  v_date date;
  v_total numeric(12,2) := 0;
  v_id uuid;
begin
  if length(v_name) not between 1 and 120 or (v_phone = '' and v_email = '')
     or length(v_phone) > 40 or (v_phone <> '' and length(regexp_replace(v_phone, '[^0-9]', '', 'g')) not between 7 and 15)
     or length(v_email) > 254
     or (v_email <> '' and v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')
     or length(coalesce(p_booking->>'location', '')) > 300
     or length(coalesce(p_booking->>'occasion', '')) > 120
     or length(coalesce(p_booking->>'details', '')) > 3000 then
    raise exception 'Please check your name, contact details and booking information.';
  end if;
  if v_vlogs not between 0 and 100 or v_youtube not between 0 and 100
     or v_events not between 0 and 100 then
    raise exception 'Invalid editing quantities.';
  end if;
  if not (v_photo or v_video or v_vlogs > 0 or v_youtube > 0 or v_events > 0) then
    raise exception 'Choose at least one service.';
  end if;
  if v_content and not (v_photo or v_video) then
    raise exception 'Content creation is an add-on to photography or videography.';
  end if;
  if v_photo or v_video then
    if v_people not between 1 and 100 or v_minutes not between 60 and 1440
       or v_minutes % 15 <> 0 or trim(coalesce(p_booking->>'location', '')) = ''
       or coalesce(p_booking->>'event_date', '') = '' then
      raise exception 'Enter the date, location, number of people and duration for coverage.';
    end if;
    v_date := (p_booking->>'event_date')::date;
    v_total := 15000;
    if v_photo then
      v_total := v_total + (10000 + (v_people - 1) * 6000) * v_minutes / 60.0;
    end if;
    if v_video then
      v_total := v_total + (15000 + (v_people - 1) * 9000) * v_minutes / 60.0;
    end if;
    if v_content then v_total := v_total + 15000; end if;
  end if;
  v_total := v_total + v_vlogs * 10000 + v_youtube * 15000 + v_events * 25000;
  insert into public.zova_bookings (
    user_id, name, phone, email, event_date, location, occasion, details,
    photography, videography, people, duration_minutes, content_creation,
    vlog_count, youtube_count, event_video_count, total_naira
  ) values (
    auth.uid(), v_name, nullif(v_phone, ''), nullif(v_email, ''), v_date,
    nullif(trim(coalesce(p_booking->>'location', '')), ''),
    nullif(trim(coalesce(p_booking->>'occasion', '')), ''),
    nullif(trim(coalesce(p_booking->>'details', '')), ''),
    v_photo, v_video, nullif(v_people, 0), nullif(v_minutes, 0), v_content,
    v_vlogs, v_youtube, v_events, v_total
  ) returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.create_zova_booking(jsonb) from public;
grant execute on function public.create_zova_booking(jsonb) to anon, authenticated;

create or replace function public.set_zova_booking_status(p_id uuid, p_status text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_zova_admin() then raise exception 'Not authorized.'; end if;
  if p_status not in ('Pending', 'Confirmed', 'In progress', 'Delivered', 'Cancelled') then
    raise exception 'Invalid booking status.';
  end if;
  update public.zova_bookings set status = p_status where id = p_id;
  if not found then raise exception 'Booking not found.'; end if;
end;
$$;
revoke all on function public.set_zova_booking_status(uuid, text) from public;
grant execute on function public.set_zova_booking_status(uuid, text) to authenticated;
