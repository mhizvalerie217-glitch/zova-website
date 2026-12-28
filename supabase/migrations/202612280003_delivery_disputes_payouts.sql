alter table public.bookings drop constraint bookings_status_check;
alter table public.bookings add constraint bookings_status_check check (
  status in ('requested','approved','awaiting_deposit','awaiting_payment','confirmed',
    'awaiting_customer_confirmation','under_admin_review','disputed','completed',
    'payout_eligible','payout_released','declined','cancelled','refunded')
);

alter table public.creative_profiles
  add column payout_bank_name text,
  add column payout_account_last4 text,
  add column paystack_recipient_code text,
  add column pending_paystack_recipient_code text,
  add column pending_payout_bank_name text,
  add column pending_payout_account_last4 text,
  add column payout_details_updated_at timestamptz;

create table public.booking_evidence (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete restrict,
  submitted_by uuid references auth.users(id) on delete restrict,
  submitted_as text not null check (submitted_as in ('creative','customer')),
  evidence_type text not null check (evidence_type in ('delivery','handover','completion','complaint','response')),
  object_path text not null unique,
  content_type text not null,
  upload_state text not null default 'pending' check (upload_state in ('pending','uploaded')),
  created_at timestamptz not null default now()
);

create table public.booking_complaints (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete restrict,
  customer_user_id uuid,
  status text not null default 'open' check (status in ('open','under_review','resolved')),
  reason text not null check (length(trim(reason)) between 10 and 4000),
  resolution text check (resolution in ('full_refund','partial_refund','no_refund')),
  responsible_party text check (responsible_party in ('creative','zova','shared')),
  refund_kobo bigint check (refund_kobo is null or refund_kobo > 0),
  decision_note text,
  decided_by uuid references auth.users(id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index booking_one_open_complaint_idx on public.booking_complaints(booking_id) where status <> 'resolved';

create table public.booking_complaint_messages (
  id uuid primary key default gen_random_uuid(),
  complaint_id uuid not null references public.booking_complaints(id) on delete restrict,
  author_user_id uuid references auth.users(id) on delete restrict,
  author_role text not null check (author_role in ('creative','customer','admin')),
  body text not null check (length(trim(body)) between 1 and 4000),
  evidence_ids uuid[] not null default '{}',
  created_at timestamptz not null default now()
);

create table public.creative_payouts (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null unique references public.bookings(id) on delete restrict,
  creative_id uuid not null references public.creative_profiles(user_id) on delete restrict,
  gross_kobo bigint not null check (gross_kobo > 0),
  commission_kobo bigint not null check (commission_kobo >= 0),
  creative_net_kobo bigint not null check (creative_net_kobo > 0),
  status text not null default 'held' check (
    status in ('held','eligible','manual_review','transferring','released','cancelled')
  ),
  paystack_recipient_code text,
  paystack_transfer_reference text unique,
  paystack_transfer_code text,
  last_error text,
  eligible_at timestamptz,
  released_at timestamptz,
  created_at timestamptz not null default now(),
  check (gross_kobo = commission_kobo + creative_net_kobo)
);

create table public.booking_admin_decisions (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete restrict,
  complaint_id uuid references public.booking_complaints(id) on delete restrict,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  decision text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table public.booking_refunds (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete restrict,
  complaint_id uuid not null references public.booking_complaints(id) on delete restrict,
  payment_id uuid not null references public.payments(id) on delete restrict,
  refund_kobo bigint not null check (refund_kobo > 0),
  zova_share_kobo bigint not null check (zova_share_kobo >= 0),
  creative_share_kobo bigint not null check (creative_share_kobo >= 0),
  status text not null default 'pending' check (status in ('pending','processing','processed','failed','manual_review')),
  paystack_reference text not null unique,
  paystack_refund_id text,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index booking_one_live_refund_idx on public.booking_refunds(booking_id)
  where status in ('pending','processing','processed','manual_review');

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('zova-evidence','zova-evidence',false,104857600,
  array['image/jpeg','image/png','image/webp','video/mp4','video/quicktime','application/pdf'])
on conflict (id) do update set public = false, file_size_limit = 104857600,
  allowed_mime_types = excluded.allowed_mime_types;

alter table public.booking_evidence enable row level security;
alter table public.booking_complaints enable row level security;
alter table public.booking_complaint_messages enable row level security;
alter table public.creative_payouts enable row level security;
alter table public.booking_admin_decisions enable row level security;
alter table public.booking_refunds enable row level security;
revoke all on public.booking_evidence, public.booking_complaints, public.booking_complaint_messages,
  public.creative_payouts, public.booking_admin_decisions, public.booking_refunds
  from public, anon, authenticated;
grant all on public.booking_evidence, public.booking_complaints, public.booking_complaint_messages,
  public.creative_payouts, public.booking_admin_decisions, public.booking_refunds to service_role;

create function public.creative_submit_delivery(p_booking_id uuid, p_actor_id uuid, p_items jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  b public.bookings%rowtype;
  item jsonb;
begin
  if coalesce(jsonb_typeof(p_items),'') <> 'array' or jsonb_array_length(p_items) < 1 or jsonb_array_length(p_items) > 20 then
    raise exception 'Submit between one and twenty evidence files';
  end if;
  select * into b from public.bookings where id = p_booking_id and creative_id = p_actor_id for update;
  if not found or b.status <> 'confirmed' or b.payment_status <> 'paid' then
    raise exception 'Only paid, confirmed assigned bookings can be marked delivered';
  end if;
  if exists (select 1 from public.booking_complaints where booking_id = b.id and status <> 'resolved') then
    raise exception 'This booking has an open complaint';
  end if;
  for item in select value from jsonb_array_elements(p_items) loop
    if item->>'path' not like b.id::text || '/' || p_actor_id::text || '/%'
      or item->>'type' not in ('delivery','handover','completion')
      or item->>'content_type' not in ('image/jpeg','image/png','image/webp','video/mp4','video/quicktime','application/pdf') then
      raise exception 'Invalid delivery evidence';
    end if;
    if not exists (select 1 from public.booking_evidence where booking_id=b.id and submitted_by=p_actor_id
      and submitted_as='creative' and evidence_type=item->>'type' and object_path=item->>'path'
      and content_type=item->>'content_type' and upload_state='uploaded') then
      raise exception 'Delivery evidence upload is incomplete';
    end if;
  end loop;
  update public.bookings set status = 'awaiting_customer_confirmation', updated_at = now() where id = b.id;
  insert into public.booking_status_history(booking_id, old_status, new_status, actor_user_id, note)
    values (b.id, b.status, 'awaiting_customer_confirmation', p_actor_id, 'Creative submitted delivery evidence.');
end;
$$;
revoke all on function public.creative_submit_delivery(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.creative_submit_delivery(uuid, uuid, jsonb) to service_role;

create function public.customer_confirm_receipt(p_booking_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  b public.bookings%rowtype;
  open_complaint boolean;
  paid_kobo bigint;
  commission bigint;
  payout public.creative_payouts%rowtype;
begin
  select * into b from public.bookings where id = p_booking_id for update;
  if not found or b.status <> 'awaiting_customer_confirmation' or b.payment_status <> 'paid' then
    raise exception 'Booking is not awaiting receipt confirmation';
  end if;
  select exists(select 1 from public.booking_complaints where booking_id = b.id and status <> 'resolved') into open_complaint;
  if open_complaint then raise exception 'An open complaint prevents payout eligibility'; end if;
  if b.creative_id is null then raise exception 'This booking has no assigned creative'; end if;
  select coalesce(sum(amount_kobo),0) into paid_kobo from public.payments where booking_id=b.id and status='verified';
  if paid_kobo <> b.price_total_naira * 100 then raise exception 'Verified payments do not match the booking total'; end if;
  commission := floor((paid_kobo::numeric * 15 + 50) / 100)::bigint;
  insert into public.creative_payouts(booking_id,creative_id,gross_kobo,commission_kobo,creative_net_kobo,status,eligible_at)
    values (b.id,b.creative_id,paid_kobo,commission,paid_kobo-commission,'eligible',now())
    on conflict (booking_id) do update set status='eligible',eligible_at=now()
    where public.creative_payouts.status='held'
    returning * into payout;
  update public.bookings set status='payout_eligible',updated_at=now() where id=b.id;
  insert into public.booking_status_history(booking_id,old_status,new_status,note)
    values (b.id,b.status,'payout_eligible','Customer confirmed receipt; payout is eligible.');
  return jsonb_build_object('booking_id',b.id,'payout_status',payout.status,'creative_net_kobo',payout.creative_net_kobo);
end;
$$;
revoke all on function public.customer_confirm_receipt(uuid) from public, anon, authenticated;
grant execute on function public.customer_confirm_receipt(uuid) to service_role;

create function public.customer_open_complaint(p_booking_id uuid,p_customer_user_id uuid,p_reason text,p_evidence jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  b public.bookings%rowtype;
  complaint_id uuid;
  item jsonb;
begin
  if length(trim(p_reason)) < 10 or length(trim(p_reason)) > 4000
    or coalesce(jsonb_typeof(p_evidence),'') <> 'array' or jsonb_array_length(p_evidence) > 20 then
    raise exception 'Enter a clear complaint and up to twenty evidence files';
  end if;
  select * into b from public.bookings where id=p_booking_id for update;
  if not found or b.payment_status <> 'paid' or b.status not in ('confirmed','awaiting_customer_confirmation','payout_eligible','under_admin_review') then
    raise exception 'Booking is not eligible for a complaint';
  end if;
  if exists(select 1 from public.booking_complaints where booking_id=b.id and status<>'resolved') then
    raise exception 'An open complaint already exists';
  end if;
  insert into public.booking_complaints(booking_id,customer_user_id,reason)
    values(b.id,p_customer_user_id,trim(p_reason)) returning id into complaint_id;
  for item in select value from jsonb_array_elements(p_evidence) loop
    if item->>'path' not like b.id::text || '/customer/%'
      or item->>'content_type' not in ('image/jpeg','image/png','image/webp','video/mp4','video/quicktime','application/pdf') then
      raise exception 'Invalid complaint evidence';
    end if;
    if not exists (select 1 from public.booking_evidence where booking_id=b.id and submitted_by is null
      and submitted_as='customer' and evidence_type='complaint' and object_path=item->>'path'
      and content_type=item->>'content_type' and upload_state='uploaded') then
      raise exception 'Complaint evidence upload is incomplete';
    end if;
  end loop;
  update public.bookings set status='disputed',updated_at=now() where id=b.id;
  update public.creative_payouts set status='held' where booking_id=b.id and status='eligible';
  insert into public.booking_status_history(booking_id,old_status,new_status,note)
    values(b.id,b.status,'disputed','Customer opened a complaint; payout held.');
  return complaint_id;
end;
$$;
revoke all on function public.customer_open_complaint(uuid,uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.customer_open_complaint(uuid,uuid,text,jsonb) to service_role;

create function public.creative_reply_to_complaint(p_complaint_id uuid,p_actor_id uuid,p_body text,p_items jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  c public.booking_complaints%rowtype;
  b public.bookings%rowtype;
  item jsonb;
begin
  if length(trim(p_body)) < 1 or length(trim(p_body)) > 4000
    or coalesce(jsonb_typeof(p_items),'') <> 'array' or jsonb_array_length(p_items) > 20 then
    raise exception 'Enter a response and up to twenty evidence files';
  end if;
  select * into c from public.booking_complaints where id=p_complaint_id for update;
  if not found or c.status='resolved' then raise exception 'Complaint is not open'; end if;
  select * into b from public.bookings where id=c.booking_id and creative_id=p_actor_id for update;
  if not found then raise exception 'Creative is not assigned to this booking'; end if;
  for item in select value from jsonb_array_elements(p_items) loop
    if item->>'path' not like b.id::text || '/' || p_actor_id::text || '/%'
      or item->>'content_type' not in ('image/jpeg','image/png','image/webp','video/mp4','video/quicktime','application/pdf')
      or not exists(select 1 from public.booking_evidence where booking_id=b.id and submitted_by=p_actor_id
        and submitted_as='creative' and evidence_type='response' and object_path=item->>'path'
        and content_type=item->>'content_type' and upload_state='uploaded') then
      raise exception 'Invalid or incomplete response evidence';
    end if;
  end loop;
  insert into public.booking_complaint_messages(complaint_id,author_user_id,author_role,body,evidence_ids)
    select c.id,p_actor_id,'creative',trim(p_body),
      coalesce(array_agg(e.id) filter(where e.id is not null),'{}'::uuid[])
    from jsonb_to_recordset(p_items) as x(path text)
    left join public.booking_evidence e on e.object_path=x.path;
  update public.booking_complaints set status='under_review',updated_at=now() where id=c.id;
  update public.bookings set status='under_admin_review',updated_at=now() where id=b.id;
  insert into public.booking_status_history(booking_id,old_status,new_status,actor_user_id,note)
    values(b.id,'disputed','under_admin_review',p_actor_id,'Creative responded to the customer complaint.');
end;
$$;
revoke all on function public.creative_reply_to_complaint(uuid,uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.creative_reply_to_complaint(uuid,uuid,text,jsonb) to service_role;

create function public.admin_decide_complaint(
  p_complaint_id uuid,p_actor_id uuid,p_resolution text,p_responsible text,
  p_refund_kobo bigint,p_note text,p_refund_reference text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  c public.booking_complaints%rowtype;
  b public.bookings%rowtype;
  payment_row public.payments%rowtype;
  total_kobo bigint;
  commission bigint;
  zova_share bigint;
  creative_share bigint;
  payout_net bigint;
  payout_commission bigint;
  refund_id uuid;
begin
  if p_resolution is null or p_resolution not in ('no_refund','partial_refund','full_refund')
    or p_responsible is null or p_responsible not in ('creative','zova') or length(trim(coalesce(p_note,''))) < 5
    or length(trim(p_note)) > 4000 then
    raise exception 'Select a valid resolution, responsible party and decision note';
  end if;
  select * into c from public.booking_complaints where id=p_complaint_id for update;
  if not found or c.status='resolved' then raise exception 'Complaint is not open'; end if;
  select * into b from public.bookings where id=c.booking_id for update;
  if b.payment_status <> 'paid' then raise exception 'Booking is not fully paid'; end if;
  select coalesce(sum(amount_kobo),0) into total_kobo from public.payments
    where booking_id=b.id and status='verified';
  if total_kobo <> b.price_total_naira*100 then raise exception 'Verified payments do not match booking total'; end if;
  select * into payment_row from public.payments where booking_id=b.id and status='verified' order by created_at asc limit 1 for update;
  if not found then raise exception 'Verified booking payment not found'; end if;

  if p_resolution='no_refund' then
    commission := floor((total_kobo::numeric*15+50)/100)::bigint;
    insert into public.creative_payouts(booking_id,creative_id,gross_kobo,commission_kobo,creative_net_kobo,status,eligible_at)
      values(b.id,b.creative_id,total_kobo,commission,total_kobo-commission,'eligible',now())
      on conflict (booking_id) do update set status='eligible',eligible_at=now()
      where public.creative_payouts.status in ('held','manual_review');
    update public.booking_complaints set status='resolved',resolution='no_refund',
      responsible_party=p_responsible,refund_kobo=null,decision_note=trim(p_note),
      decided_by=p_actor_id,decided_at=now(),updated_at=now() where id=c.id;
    update public.bookings set status='payout_eligible',updated_at=now() where id=b.id;
    insert into public.booking_admin_decisions(booking_id,complaint_id,actor_user_id,decision,details)
      values(b.id,c.id,p_actor_id,'no_refund',jsonb_build_object('responsible_party',p_responsible,'note',trim(p_note)));
    insert into public.booking_status_history(booking_id,old_status,new_status,actor_user_id,note)
      values(b.id,b.status,'payout_eligible',p_actor_id,'Admin resolved complaint without refund; payout eligible.');
    return jsonb_build_object('status','payout_eligible','refund_id',null);
  end if;

  if p_refund_kobo is null or p_refund_kobo<=0 or p_refund_kobo>total_kobo
    or (p_resolution='partial_refund' and p_refund_kobo>=total_kobo)
    or (p_resolution='full_refund' and p_refund_kobo<>total_kobo) then
    raise exception 'Refund amount does not match the selected resolution';
  end if;
  commission := floor((total_kobo::numeric*15+50)/100)::bigint;
  zova_share := floor((p_refund_kobo::numeric*
    case when p_responsible='zova' then 60 else 40 end + 50)/100)::bigint;
  creative_share := p_refund_kobo-zova_share;
  payout_net := total_kobo-commission-creative_share;
  payout_commission := commission-zova_share;
  if payout_commission<0 or payout_net<=0 or p_refund_kobo>payment_row.amount_kobo then
    update public.creative_payouts set status='manual_review' where booking_id=b.id and status<>'released';
    update public.booking_complaints set status='under_review',decision_note='Manual settlement required: refund responsibility exceeds available earnings.',updated_at=now() where id=c.id;
    update public.bookings set status='under_admin_review',updated_at=now() where id=b.id;
    insert into public.booking_admin_decisions(booking_id,complaint_id,actor_user_id,decision,details)
      values(b.id,c.id,p_actor_id,'manual_settlement_required',
        jsonb_build_object('requested_resolution',p_resolution,'responsible_party',p_responsible,
          'refund_kobo',p_refund_kobo,'zova_share_kobo',zova_share,'creative_share_kobo',creative_share,'note',trim(p_note)));
    return jsonb_build_object('status','manual_review','refund_id',null);
  end if;
  if exists(select 1 from public.booking_refunds where booking_id=b.id and status in ('pending','processing','processed','manual_review')) then
    raise exception 'A refund has already been recorded for this booking';
  end if;
  insert into public.booking_refunds(booking_id,complaint_id,payment_id,refund_kobo,zova_share_kobo,
    creative_share_kobo,paystack_reference,status,created_by)
    values(b.id,c.id,payment_row.id,p_refund_kobo,zova_share,creative_share,p_refund_reference,'pending',p_actor_id)
    returning id into refund_id;
  insert into public.creative_payouts(booking_id,creative_id,gross_kobo,commission_kobo,creative_net_kobo,status)
    values(b.id,b.creative_id,total_kobo-p_refund_kobo,payout_commission,payout_net,'held')
    on conflict (booking_id) do update set gross_kobo=excluded.gross_kobo,
      commission_kobo=excluded.commission_kobo,creative_net_kobo=excluded.creative_net_kobo,status='held'
    where public.creative_payouts.status in ('held','eligible','manual_review');
  update public.booking_complaints set status='resolved',
    resolution=case when p_resolution='full_refund' then 'full_refund' else 'partial_refund' end,
    responsible_party=p_responsible,refund_kobo=p_refund_kobo,decision_note=trim(p_note),
    decided_by=p_actor_id,decided_at=now(),updated_at=now() where id=c.id;
  update public.bookings set status='under_admin_review',updated_at=now() where id=b.id;
  insert into public.booking_admin_decisions(booking_id,complaint_id,actor_user_id,decision,details)
    values(b.id,c.id,p_actor_id,p_resolution,jsonb_build_object('responsible_party',p_responsible,
      'refund_kobo',p_refund_kobo,'zova_share_kobo',zova_share,'creative_share_kobo',creative_share,'note',trim(p_note)));
  insert into public.booking_status_history(booking_id,old_status,new_status,actor_user_id,note)
    values(b.id,b.status,'under_admin_review',p_actor_id,'Admin approved a refund; awaiting Paystack refund processing.');
  return jsonb_build_object('status','refund_pending','refund_id',refund_id,'refund_kobo',p_refund_kobo,
    'zova_share_kobo',zova_share,'creative_share_kobo',creative_share,'transaction_id',payment_row.provider_transaction_id);
end;
$$;
revoke all on function public.admin_decide_complaint(uuid,uuid,text,text,bigint,text,text) from public, anon, authenticated;
grant execute on function public.admin_decide_complaint(uuid,uuid,text,text,bigint,text,text) to service_role;

create function public.finish_booking_refund(p_paystack_reference text,p_paystack_refund_id text,p_state text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  refund public.booking_refunds%rowtype;
  b public.bookings%rowtype;
begin
  if p_state not in ('processed','failed') then raise exception 'Invalid refund state'; end if;
  select * into refund from public.booking_refunds where paystack_reference=p_paystack_reference for update;
  if not found then return jsonb_build_object('found',false); end if;
  if refund.status='processed' then return jsonb_build_object('found',true,'already_processed',true,'booking_id',refund.booking_id); end if;
  update public.booking_refunds set status=p_state,
    paystack_refund_id=coalesce(p_paystack_refund_id,paystack_refund_id),updated_at=now()
    where id=refund.id;
  select * into b from public.bookings where id=refund.booking_id for update;
  if p_state='processed' then
    update public.bookings set status=case when refund.refund_kobo=b.price_total_naira*100 then 'refunded' else 'payout_eligible' end,
      payment_status=case when refund.refund_kobo=b.price_total_naira*100 then 'refunded' else payment_status end,
      updated_at=now() where id=b.id;
    update public.creative_payouts set status=case when creative_net_kobo>0 then 'eligible' else 'cancelled' end,
      eligible_at=now() where booking_id=b.id and status='held';
  else
    update public.bookings set status='under_admin_review',updated_at=now() where id=b.id;
    update public.creative_payouts set status='manual_review',last_error='Paystack refund failed; administrator review required.'
      where booking_id=b.id and status='held';
  end if;
  insert into public.booking_admin_decisions(booking_id,complaint_id,actor_user_id,decision,details)
    values(refund.booking_id,refund.complaint_id,refund.created_by,'paystack_refund_'||p_state,
      jsonb_build_object('refund_id',refund.id,'paystack_refund_id',p_paystack_refund_id,'refund_kobo',refund.refund_kobo));
  return jsonb_build_object('found',true,'booking_id',b.id,'status',p_state);
end;
$$;
revoke all on function public.finish_booking_refund(text,text,text) from public, anon, authenticated;
grant execute on function public.finish_booking_refund(text,text,text) to service_role;

create function public.get_payout_candidate(p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  p public.creative_payouts%rowtype;
begin
  select * into p from public.creative_payouts
    where status='eligible' and eligible_at<=p_now order by eligible_at for update skip locked limit 1;
  if not found then return null; end if;
  if exists(select 1 from public.booking_complaints where booking_id=p.booking_id and status<>'resolved') then
    update public.creative_payouts set status='held' where id=p.id;
    return null;
  end if;
  update public.creative_payouts set status='transferring',
    paystack_recipient_code=(select paystack_recipient_code from public.creative_profiles where user_id=p.creative_id),
    paystack_transfer_reference='zova_payout_'||replace(p.id::text,'-','')
    where id=p.id returning * into p;
  return to_jsonb(p);
end;
$$;
revoke all on function public.get_payout_candidate(timestamptz) from public, anon, authenticated;
grant execute on function public.get_payout_candidate(timestamptz) to service_role;

create function public.record_payout_transfer(p_payout_id uuid,p_transfer_code text,p_state text,p_error text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  p public.creative_payouts%rowtype;
  b public.bookings%rowtype;
begin
  if p_state not in ('pending','success','failed','otp') then raise exception 'Invalid transfer state'; end if;
  select * into p from public.creative_payouts where id=p_payout_id for update;
  if not found then raise exception 'Payout not found'; end if;
  select * into b from public.bookings where id=p.booking_id for update;
  if p.status='released' then return jsonb_build_object('already_processed',true,'booking_id',b.id); end if;
  if p_state='success' then
    update public.creative_payouts set status='released',paystack_transfer_code=coalesce(p_transfer_code,paystack_transfer_code),
      released_at=now(),last_error=null where id=p.id;
    update public.bookings set status='payout_released',updated_at=now() where id=b.id;
    insert into public.booking_status_history(booking_id,old_status,new_status,note)
      values(b.id,b.status,'payout_released','Paystack confirmed creative payout.');
    insert into public.audit_log(action,entity_type,entity_id,details)
      values('payout_transfer_released','creative_payout',p.id::text,
        jsonb_build_object('booking_id',b.id,'transfer_reference',p.paystack_transfer_reference,
          'transfer_code',p_transfer_code,'amount_kobo',p.creative_net_kobo));
  elsif p_state='failed' then
    update public.creative_payouts set status='manual_review',paystack_transfer_code=coalesce(p_transfer_code,paystack_transfer_code),
      last_error=left(coalesce(p_error,'Paystack transfer failed.'),500) where id=p.id;
    insert into public.audit_log(action,entity_type,entity_id,details)
      values('payout_transfer_failed','creative_payout',p.id::text,
        jsonb_build_object('booking_id',b.id,'error',left(coalesce(p_error,'Paystack transfer failed.'),500)));
  else
    update public.creative_payouts set status='transferring',paystack_transfer_code=coalesce(p_transfer_code,paystack_transfer_code),
      last_error=case when p_state='otp' then 'Paystack transfer is awaiting administrator OTP.' else null end where id=p.id;
  end if;
  return jsonb_build_object('already_processed',false,'booking_id',b.id,'status',p_state,'creative_id',p.creative_id);
end;
$$;
revoke all on function public.record_payout_transfer(uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.record_payout_transfer(uuid,text,text,text) to service_role;

create function public.review_creative_payout_account(p_user_id uuid,p_actor_id uuid,p_actor_email text,p_approve boolean)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  profile public.creative_profiles%rowtype;
begin
  select * into profile from public.creative_profiles where user_id=p_user_id for update;
  if not found or profile.pending_paystack_recipient_code is null then
    raise exception 'No pending payout account to review';
  end if;
  if p_approve then
    update public.creative_profiles set paystack_recipient_code=pending_paystack_recipient_code,
      payout_bank_name=pending_payout_bank_name,payout_account_last4=pending_payout_account_last4,
      pending_paystack_recipient_code=null,pending_payout_bank_name=null,pending_payout_account_last4=null,
      updated_at=now() where user_id=p_user_id;
  else
    update public.creative_profiles set pending_paystack_recipient_code=null,
      pending_payout_bank_name=null,pending_payout_account_last4=null,updated_at=now() where user_id=p_user_id;
  end if;
  insert into public.audit_log(action,entity_type,entity_id,actor_user_id,actor_email,details)
    values(case when p_approve then 'creative_payout_account_approved' else 'creative_payout_account_rejected' end,
      'creative_profile',p_user_id::text,p_actor_id,p_actor_email,
      jsonb_build_object('bank_name',profile.pending_payout_bank_name,'account_last4',profile.pending_payout_account_last4));
end;
$$;
revoke all on function public.review_creative_payout_account(uuid,uuid,text,boolean) from public, anon, authenticated;
grant execute on function public.review_creative_payout_account(uuid,uuid,text,boolean) to service_role;

create function public.admin_retry_payout(p_payout_id uuid,p_actor_id uuid,p_actor_email text)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  p public.creative_payouts%rowtype;
  b public.bookings%rowtype;
begin
  select * into p from public.creative_payouts where id=p_payout_id for update;
  if not found or p.status<>'manual_review' then raise exception 'Payout is not available for retry'; end if;
  if p.last_error not in (
    'Creative has not completed payout account setup.',
    'Paystack did not accept the transfer. Reconcile this reference before retrying.',
    'Transfer outcome is uncertain. Check Paystack using the unique transfer reference before any retry.',
    'Paystack transfer failed; administrator review required.'
  ) then raise exception 'This payout needs manual settlement, not an automatic retry'; end if;
  select * into b from public.bookings where id=p.booking_id for update;
  if b.payment_status<>'paid' or exists(select 1 from public.booking_complaints where booking_id=b.id and status<>'resolved') then
    raise exception 'Booking payment or complaint state prevents payout';
  end if;
  if not exists(select 1 from public.creative_profiles where user_id=p.creative_id and status='approved' and paystack_recipient_code is not null) then
    raise exception 'Creative payout account is not approved';
  end if;
  update public.creative_payouts set status='eligible',paystack_transfer_reference=null,
    paystack_transfer_code=null,paystack_recipient_code=null,last_error=null,eligible_at=now() where id=p.id;
  update public.bookings set status='payout_eligible',updated_at=now() where id=b.id;
  insert into public.booking_admin_decisions(booking_id,actor_user_id,decision,details)
    values(b.id,p_actor_id,'payout_retry_approved',jsonb_build_object('previous_transfer_reference',p.paystack_transfer_reference));
  insert into public.audit_log(action,entity_type,entity_id,actor_user_id,actor_email,details)
    values('payout_retry_approved','creative_payout',p.id::text,p_actor_id,p_actor_email,
      jsonb_build_object('previous_transfer_reference',p.paystack_transfer_reference));
end;
$$;
revoke all on function public.admin_retry_payout(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.admin_retry_payout(uuid,uuid,text) to service_role;
