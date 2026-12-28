-- Preserve any existing payment attempt, including links that may still be payable.
alter table public.bookings add column payment_model text not null default 'legacy_split'
  check (payment_model in ('legacy_split', 'full'));
update public.bookings b set payment_model = 'full'
  where b.status in ('requested', 'approved')
    and not exists (select 1 from public.payments p where p.booking_id = b.id);
alter table public.bookings alter column payment_model set default 'full';

alter table public.bookings drop constraint bookings_status_check;
alter table public.bookings add constraint bookings_status_check
  check (status in ('requested','approved','awaiting_deposit','awaiting_payment','confirmed','completed','declined','cancelled'));
alter table public.bookings drop constraint bookings_payment_status_check;
alter table public.bookings add constraint bookings_payment_status_check
  check (payment_status in ('unpaid','deposit_due','payment_due','deposit_paid','balance_due','paid','refund_pending','refunded'));
alter table public.payments drop constraint payments_purpose_check;
alter table public.payments add constraint payments_purpose_check check (purpose in ('deposit','balance','full'));

update public.bookings set payment_status = 'payment_due'
  where payment_model = 'full' and status = 'approved' and payment_status = 'deposit_due';

create function public.prepare_full_payment(p_booking_id uuid, p_reference text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  b public.bookings%rowtype;
  p public.payments%rowtype;
begin
  select * into b from public.bookings where id = p_booking_id for update;
  if not found or b.payment_model <> 'full' or b.status not in ('approved','awaiting_payment')
    or b.payment_status <> 'payment_due' then
    raise exception 'Booking is not available for full payment';
  end if;
  select * into p from public.payments where booking_id = b.id and status = 'pending' for update;
  if found then
    if p.purpose <> 'full' then raise exception 'Another payment attempt is pending'; end if;
    return jsonb_build_object('payment', to_jsonb(p), 'created', false);
  end if;
  if exists (select 1 from public.payments where booking_id = b.id and status <> 'failed') then
    raise exception 'A payment already exists for this booking';
  end if;
  if b.price_total_naira <= 0 or b.price_total_naira > 1000000000 then
    raise exception 'Invalid booking amount';
  end if;
  insert into public.payments (booking_id, reference, purpose, amount_kobo)
    values (b.id, p_reference, 'full', b.price_total_naira * 100) returning * into p;
  if b.status = 'approved' then
    update public.bookings set status = 'awaiting_payment', updated_at = now() where id = b.id;
    insert into public.booking_status_history (booking_id, old_status, new_status, note)
      values (b.id, b.status, 'awaiting_payment', 'Full payment link requested.');
  end if;
  return jsonb_build_object('payment', to_jsonb(p), 'created', true);
end;
$$;
revoke all on function public.prepare_full_payment(uuid, text) from public, anon, authenticated;
grant execute on function public.prepare_full_payment(uuid, text) to service_role;

create function public.protect_booking_price()
returns trigger language plpgsql set search_path = public, pg_temp
as $$
begin
  if (new.price_total_naira, new.price_service_naira, new.price_transport_naira, new.price_snapshot, new.pricing_version)
    is distinct from
    (old.price_total_naira, old.price_service_naira, old.price_transport_naira, old.price_snapshot, old.pricing_version)
    and exists (select 1 from public.payments where booking_id = old.id and status <> 'failed') then
    raise exception 'Booking price cannot change while a payment exists';
  end if;
  return new;
end;
$$;
create trigger protect_booking_price before update on public.bookings
  for each row execute function public.protect_booking_price();

alter function public.record_verified_payment(text, text) rename to record_verified_payment_v1;
revoke all on function public.record_verified_payment_v1(text, text) from public, anon, authenticated, service_role;

create function public.record_verified_payment(p_reference text, p_transaction_id text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  p public.payments%rowtype;
  b public.bookings%rowtype;
begin
  select * into p from public.payments where reference = p_reference;
  if not found then raise exception 'Payment reference not found'; end if;
  if p.purpose <> 'full' then
    return public.record_verified_payment_v1(p_reference, p_transaction_id);
  end if;
  select * into b from public.bookings where id = p.booking_id for update;
  select * into p from public.payments where reference = p_reference for update;
  if p.status in ('verified','refund_pending','refund_failed','refunded') then
    return jsonb_build_object('already_processed', true, 'booking_id', b.id,
      'purpose', p.purpose, 'cancelled_booking', b.status = 'cancelled');
  end if;
  if p.status <> 'pending' or b.payment_model <> 'full'
    or p.amount_kobo <> b.price_total_naira * 100 then
    raise exception 'Payment does not match the booking';
  end if;
  if b.status not in ('approved','awaiting_payment','cancelled') then
    raise exception 'Booking is not available for payment';
  end if;
  update public.payments set status = 'verified', provider_transaction_id = p_transaction_id,
    verified_at = now() where id = p.id;
  if b.status = 'cancelled' then
    update public.bookings set payment_status = 'refund_pending', updated_at = now() where id = b.id;
  else
    update public.bookings set status = 'confirmed', payment_status = 'paid', updated_at = now() where id = b.id;
    insert into public.booking_status_history (booking_id, old_status, new_status, note)
      values (b.id, b.status, 'confirmed', 'Full payment verified by Paystack.');
  end if;
  return jsonb_build_object('already_processed', false, 'booking_id', b.id,
    'purpose', p.purpose, 'cancelled_booking', b.status = 'cancelled');
end;
$$;
revoke all on function public.record_verified_payment(text, text) from public, anon, authenticated;
grant execute on function public.record_verified_payment(text, text) to service_role;
