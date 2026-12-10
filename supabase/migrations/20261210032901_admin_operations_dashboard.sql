create table if not exists public.court_price_overrides (
  id uuid primary key default gen_random_uuid(),
  court_id uuid not null references public.courts(id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  price_per_hour numeric(10,2) not null check (price_per_hour >= 0),
  reason text not null check (length(trim(reason)) between 2 and 500),
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);
create index if not exists court_price_overrides_court_start_idx on public.court_price_overrides(court_id, starts_at desc);
alter table public.court_price_overrides enable row level security;
revoke all on public.court_price_overrides from public, anon, authenticated;
grant select, insert, update, delete on public.court_price_overrides to service_role;

create table if not exists public.operating_hour_exceptions (
  exception_date date primary key,
  open_time time,
  close_time time,
  closed boolean not null default false,
  note text not null default '',
  created_by uuid not null references public.profiles(id),
  updated_at timestamptz not null default now(),
  check ((closed and open_time is null and close_time is null) or (not closed and open_time is not null and close_time is not null and close_time > open_time))
);
alter table public.operating_hour_exceptions enable row level security;
revoke all on public.operating_hour_exceptions from public, anon, authenticated;
grant select, insert, update, delete on public.operating_hour_exceptions to service_role;

create or replace function public.admin_manage_booking(
  p_actor_id uuid, p_action text, p_booking_id uuid, p_player_id uuid,
  p_court_id uuid, p_booking_date date, p_start_time time, p_duration_hours integer,
  p_reason text, p_acknowledge_paid_change boolean
)
returns public.bookings
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  existing_row public.bookings;
  new_row public.bookings;
  court_row public.courts;
  settings_row public.venue_settings;
  hours_row record;
  slot_start timestamptz;
  slot_end timestamptz;
  hourly_rate numeric(10,2);
begin
  if p_action not in ('CREATE','RESCHEDULE','CANCEL') then raise exception 'Choose create, reschedule, or cancel.'; end if;
  perform public.expire_booking_holds();
  if p_action = 'CANCEL' or p_action = 'RESCHEDULE' then
    select * into existing_row from public.bookings where id = p_booking_id for update;
    if not found or existing_row.status = 'CANCELLED' then raise exception 'This booking is not active.'; end if;
    if existing_row.payment_status = 'CONFIRMED' and not p_acknowledge_paid_change then raise exception 'Confirm the paid booking change before continuing.'; end if;
    if p_action = 'CANCEL' then
      update public.bookings set status = 'CANCELLED', hold_expires_at = null,
        cancellation_note = left(trim(coalesce(p_reason,'')), 2000), cancelled_at = now(), cancelled_by = p_actor_id, updated_at = now()
      where id = existing_row.id returning * into new_row;
      insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata)
      values(p_actor_id,'ADMIN_BOOKING_CANCELLED','booking',new_row.id::text,jsonb_build_object('reason',p_reason,'before',to_jsonb(existing_row),'after',to_jsonb(new_row)));
      return new_row;
    end if;
  elsif p_booking_id is not null then
    raise exception 'A new booking cannot include an existing booking ID.';
  end if;

  if p_player_id is null or p_court_id is null or p_booking_date is null or p_start_time is null or p_duration_hours not between 1 and 4 then
    raise exception 'Player, court, date, time, and a duration from 1 to 4 hours are required.';
  end if;
  select * into court_row from public.courts where id = p_court_id and active for update;
  if not found then raise exception 'Choose an active court.'; end if;
  select * into settings_row from public.venue_settings where id = 1;
  select coalesce(ex.open_time,oh.open_time) as open_time, coalesce(ex.close_time,oh.close_time) as close_time,
    coalesce(ex.closed,oh.closed,false) as closed
  into hours_row from (select 1) seed
  left join public.operating_hours oh on oh.weekday = extract(dow from p_booking_date)::smallint
  left join public.operating_hour_exceptions ex on ex.exception_date = p_booking_date;
  if hours_row.closed or hours_row.open_time is null or p_start_time < hours_row.open_time or p_start_time + make_interval(hours => p_duration_hours) > hours_row.close_time then
    raise exception 'The booking is outside the venue hours for that date.';
  end if;
  slot_start := (p_booking_date + p_start_time) at time zone settings_row.timezone;
  slot_end := slot_start + make_interval(hours => p_duration_hours);
  if exists(select 1 from public.unavailable_periods up where (up.court_id is null or up.court_id=p_court_id) and tstzrange(up.starts_at,up.ends_at,'[)') && tstzrange(slot_start,slot_end,'[)')) then
    raise exception 'This court is blocked for maintenance or an event during that time.';
  end if;
  if exists(select 1 from public.bookings b where b.court_id=p_court_id and b.id is distinct from p_booking_id and b.status in ('HOLD','CONFIRMED') and (b.status <> 'HOLD' or b.hold_expires_at > now()) and tstzrange((b.booking_date+b.start_time) at time zone settings_row.timezone,((b.booking_date+b.start_time) at time zone settings_row.timezone)+make_interval(hours=>b.duration_hours),'[)') && tstzrange(slot_start,slot_end,'[)')) then
    raise exception 'That court and time conflicts with another active booking.';
  end if;
  select o.price_per_hour into hourly_rate from public.court_price_overrides o
  where o.court_id=p_court_id and o.starts_at<=slot_start and o.ends_at>=slot_end
  order by o.created_at desc limit 1;
  hourly_rate := coalesce(hourly_rate,court_row.price_per_hour);
  if p_action = 'CREATE' then
    insert into public.bookings(player_id,court_id,booking_date,start_time,duration_hours,total_price,status,payment_status,policy_snapshot)
    values(p_player_id,p_court_id,p_booking_date,p_start_time,p_duration_hours,hourly_rate*p_duration_hours,'CONFIRMED','PENDING',settings_row.policies)
    returning * into new_row;
    insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata)
    values(p_actor_id,'ADMIN_BOOKING_CREATED','booking',new_row.id::text,jsonb_build_object('reason',p_reason,'after',to_jsonb(new_row)));
  else
    update public.bookings set player_id=p_player_id,court_id=p_court_id,booking_date=p_booking_date,start_time=p_start_time,
      duration_hours=p_duration_hours,total_price=hourly_rate*p_duration_hours,updated_at=now()
    where id=existing_row.id returning * into new_row;
    insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata)
    values(p_actor_id,'ADMIN_BOOKING_RESCHEDULED','booking',new_row.id::text,jsonb_build_object('reason',p_reason,'before',to_jsonb(existing_row),'after',to_jsonb(new_row)));
  end if;
  return new_row;
end;
$$;
revoke all on function public.admin_manage_booking(uuid,text,uuid,uuid,uuid,date,time,integer,text,boolean) from public,anon,authenticated;
grant execute on function public.admin_manage_booking(uuid,text,uuid,uuid,uuid,date,time,integer,text,boolean) to service_role;

create or replace function public.admin_record_manual_payment(
  p_actor_id uuid,p_booking_ids uuid[],p_amount numeric,p_method text,p_reference text,p_staff_note text
)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare b public.bookings; payment public.payments; total_due numeric(10,2); supplied_count integer; result jsonb := '[]'::jsonb;
begin
  if p_booking_ids is null or cardinality(p_booking_ids)<1 or cardinality(p_booking_ids)>20 then raise exception 'Choose between 1 and 20 bookings.'; end if;
  if (select count(distinct id) from unnest(p_booking_ids) as ids(id))<>cardinality(p_booking_ids) then raise exception 'A booking was selected more than once.'; end if;
  perform 1 from public.bookings where id=any(p_booking_ids) order by id for update;
  get diagnostics supplied_count=row_count;
  if supplied_count<>cardinality(p_booking_ids) then raise exception 'One or more bookings could not be found.'; end if;
  if exists(select 1 from public.bookings where id=any(p_booking_ids) and (status='CANCELLED' or (status='HOLD' and hold_expires_at<=now()))) then raise exception 'One or more bookings are no longer active.'; end if;
  select sum(total_price) into total_due from public.bookings where id=any(p_booking_ids);
  if p_amount is null or p_amount<>total_due then raise exception 'The recorded amount must match the selected booking total (%).',total_due; end if;
  if length(trim(coalesce(p_method,'')))<2 or length(trim(coalesce(p_reference,'')))<2 or length(trim(coalesce(p_staff_note,'')))<3 then raise exception 'Payment method, reference, and staff note are required.'; end if;
  for b in select * from public.bookings where id=any(p_booking_ids) order by id loop
    insert into public.payments(booking_id,provider,amount,currency,status,receipt_reference,verified_notification)
    values(b.id,'STAFF_RECORDED:'||left(trim(p_method),40),b.total_price,'PHP','CONFIRMED',left(trim(p_reference),255),jsonb_build_object('verification_source','STAFF','staff_note',trim(p_staff_note))) returning * into payment;
    update public.bookings set status='CONFIRMED',payment_status='CONFIRMED',hold_expires_at=null,updated_at=now() where id=b.id;
    result := result || jsonb_build_array(to_jsonb(payment));
  end loop;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata)
  values(p_actor_id,'STAFF_MANUAL_PAYMENT_RECORDED','payment_group',null,jsonb_build_object('booking_ids',p_booking_ids,'amount',p_amount,'method',p_method,'reference',p_reference,'note',p_staff_note));
  return result;
end;
$$;
revoke all on function public.admin_record_manual_payment(uuid,uuid[],numeric,text,text,text) from public,anon,authenticated;
grant execute on function public.admin_record_manual_payment(uuid,uuid[],numeric,text,text,text) to service_role;

create or replace function public.admin_record_refund(p_actor_id uuid,p_payment_id uuid,p_amount numeric,p_reference text,p_staff_note text)
returns public.payment_adjustments language plpgsql security definer set search_path = pg_catalog, public as $$
declare payment_row public.payments; adjustment public.payment_adjustments; already_refunded numeric;
begin
  select * into payment_row from public.payments where id=p_payment_id for update;
  if not found or payment_row.status not in ('CONFIRMED','REFUND_ARRANGED') then raise exception 'Choose a confirmed payment.'; end if;
  select coalesce(sum(amount),0) into already_refunded from public.payment_adjustments where payment_id=p_payment_id and type='REFUND_ARRANGED';
  if p_amount is null or p_amount<=0 or already_refunded+p_amount>payment_row.amount then raise exception 'Refund amount exceeds the remaining paid amount.'; end if;
  if length(trim(coalesce(p_reference,'')))<2 or length(trim(coalesce(p_staff_note,'')))<3 then raise exception 'Refund reference and staff note are required.'; end if;
  insert into public.payment_adjustments(payment_id,booking_id,staff_id,type,amount,reference,staff_note)
  values(payment_row.id,payment_row.booking_id,p_actor_id,'REFUND_ARRANGED',p_amount,left(trim(p_reference),255),trim(p_staff_note)) returning * into adjustment;
  if already_refunded+p_amount>=payment_row.amount then update public.payments set status='REFUND_ARRANGED',updated_at=now() where id=payment_row.id; end if;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata)
  values(p_actor_id,'STAFF_REFUND_RECORDED','payment',payment_row.id::text,jsonb_build_object('amount',p_amount,'reference',p_reference,'note',p_staff_note));
  return adjustment;
end;
$$;
revoke all on function public.admin_record_refund(uuid,uuid,numeric,text,text) from public,anon,authenticated;
grant execute on function public.admin_record_refund(uuid,uuid,numeric,text,text) to service_role;
