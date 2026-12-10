alter table public.bookings alter column player_id drop not null;
alter table public.bookings add column guest_name text;
alter table public.bookings add constraint bookings_customer_present check (player_id is not null or nullif(trim(guest_name),'') is not null);
alter table public.payments add column receipt_path text;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('payment-receipts','payment-receipts',false,5242880,array['image/jpeg','image/png','image/webp'])
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;

create policy "Admins upload payment receipts" on storage.objects for insert to authenticated
with check (
  bucket_id='payment-receipts'
  and (storage.foldername(name))[1]=(select auth.uid())::text
  and exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.role='ADMIN')
);
create policy "Admins view payment receipts" on storage.objects for select to authenticated
using (
  bucket_id='payment-receipts'
  and exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.role='ADMIN')
);

create or replace function public.admin_manage_booking(
  p_actor_id uuid,p_action text,p_booking_id uuid,p_player_id uuid,p_guest_name text,
  p_court_id uuid,p_booking_date date,p_start_time time,p_duration_hours integer,
  p_reason text,p_acknowledge_paid_change boolean
)
returns public.bookings language plpgsql security definer set search_path = pg_catalog, public as $$
declare existing_row public.bookings; new_row public.bookings; court_row public.courts; settings_row public.venue_settings; hours_row record; slot_start timestamptz; slot_end timestamptz; hourly_rate numeric(10,2);
begin
  if p_action not in ('CREATE','HOLD','RESCHEDULE','CANCEL') then raise exception 'Choose create, hold, reschedule, or cancel.'; end if;
  perform public.expire_booking_holds();
  if p_action in ('CANCEL','RESCHEDULE','HOLD') then
    select * into existing_row from public.bookings where id=p_booking_id for update;
    if not found or existing_row.status='CANCELLED' then raise exception 'This booking is not active.'; end if;
    if existing_row.payment_status='CONFIRMED' and not p_acknowledge_paid_change then raise exception 'Confirm the paid booking change before continuing.'; end if;
    if p_action='CANCEL' then
      update public.bookings set status='CANCELLED',hold_expires_at=null,cancellation_note=left(trim(coalesce(p_reason,'')),2000),cancelled_at=now(),cancelled_by=p_actor_id,updated_at=now() where id=existing_row.id returning * into new_row;
      insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata) values(p_actor_id,'ADMIN_BOOKING_CANCELLED','booking',new_row.id::text,jsonb_build_object('reason',p_reason,'before',to_jsonb(existing_row),'after',to_jsonb(new_row)));
      return new_row;
    elsif p_action='HOLD' then
      select * into settings_row from public.venue_settings where id=1;
      update public.bookings set status='HOLD',hold_expires_at=now()+make_interval(mins=>settings_row.hold_minutes),updated_at=now() where id=existing_row.id returning * into new_row;
      insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata) values(p_actor_id,'ADMIN_BOOKING_HELD','booking',new_row.id::text,jsonb_build_object('reason',p_reason,'before',to_jsonb(existing_row),'after',to_jsonb(new_row)));
      return new_row;
    end if;
  elsif p_booking_id is not null then raise exception 'A new booking cannot include an existing booking ID.';
  end if;

  if (p_player_id is null and length(trim(coalesce(p_guest_name,'')))<2) or p_court_id is null or p_booking_date is null or p_start_time is null or p_duration_hours is null or p_duration_hours not between 1 and 4 then
    raise exception 'Choose a registered player or enter a walk-in name, court, date, time, and duration.';
  end if;
  select * into court_row from public.courts where id=p_court_id and active for update;
  if not found then raise exception 'Choose an active court.'; end if;
  select * into settings_row from public.venue_settings where id=1;
  select coalesce(ex.open_time,oh.open_time) as open_time,coalesce(ex.close_time,oh.close_time) as close_time,coalesce(ex.closed,oh.closed,false) as closed
    into hours_row from (select 1) seed left join public.operating_hours oh on oh.weekday=extract(dow from p_booking_date)::smallint left join public.operating_hour_exceptions ex on ex.exception_date=p_booking_date;
  if hours_row.closed or hours_row.open_time is null or p_start_time<hours_row.open_time or p_start_time+make_interval(hours=>p_duration_hours)>hours_row.close_time then raise exception 'The booking is outside the venue hours for that date.'; end if;
  slot_start := (p_booking_date+p_start_time) at time zone settings_row.timezone; slot_end := slot_start+make_interval(hours=>p_duration_hours);
  if exists(select 1 from public.unavailable_periods up where (up.court_id is null or up.court_id=p_court_id) and tstzrange(up.starts_at,up.ends_at,'[)') && tstzrange(slot_start,slot_end,'[)')) then raise exception 'This court is blocked for maintenance or an event during that time.'; end if;
  if exists(select 1 from public.bookings b where b.court_id=p_court_id and b.id is distinct from p_booking_id and b.status in ('HOLD','CONFIRMED') and (b.status<>'HOLD' or b.hold_expires_at>now()) and tstzrange((b.booking_date+b.start_time) at time zone settings_row.timezone,((b.booking_date+b.start_time) at time zone settings_row.timezone)+make_interval(hours=>b.duration_hours),'[)') && tstzrange(slot_start,slot_end,'[)')) then raise exception 'That court and time conflicts with another active booking.'; end if;
  select o.price_per_hour into hourly_rate from public.court_price_overrides o where o.court_id=p_court_id and o.starts_at<=slot_start and o.ends_at>=slot_end order by o.created_at desc limit 1;
  hourly_rate := coalesce(hourly_rate,court_row.price_per_hour);
  if p_action in ('CREATE','HOLD') then
    insert into public.bookings(player_id,guest_name,court_id,booking_date,start_time,duration_hours,total_price,status,payment_status,hold_expires_at,policy_snapshot)
    values(p_player_id,case when p_player_id is null then left(trim(p_guest_name),100) else null end,p_court_id,p_booking_date,p_start_time,p_duration_hours,hourly_rate*p_duration_hours,case when p_action='HOLD' then 'HOLD'::public.booking_status else 'CONFIRMED'::public.booking_status end,'PENDING',case when p_action='HOLD' then now()+make_interval(mins=>settings_row.hold_minutes) else null end,settings_row.policies) returning * into new_row;
    insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata) values(p_actor_id,case when p_action='HOLD' then 'ADMIN_BOOKING_HOLD_CREATED' else 'ADMIN_BOOKING_CREATED' end,'booking',new_row.id::text,jsonb_build_object('reason',p_reason,'after',to_jsonb(new_row)));
  else
    update public.bookings set player_id=p_player_id,guest_name=case when p_player_id is null then left(trim(p_guest_name),100) else null end,court_id=p_court_id,booking_date=p_booking_date,start_time=p_start_time,duration_hours=p_duration_hours,total_price=hourly_rate*p_duration_hours,updated_at=now() where id=existing_row.id returning * into new_row;
    insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata) values(p_actor_id,'ADMIN_BOOKING_RESCHEDULED','booking',new_row.id::text,jsonb_build_object('reason',p_reason,'before',to_jsonb(existing_row),'after',to_jsonb(new_row)));
  end if;
  return new_row;
end;
$$;
revoke all on function public.admin_manage_booking(uuid,text,uuid,uuid,text,uuid,date,time,integer,text,boolean) from public,anon,authenticated;
grant execute on function public.admin_manage_booking(uuid,text,uuid,uuid,text,uuid,date,time,integer,text,boolean) to service_role;

create or replace function public.admin_record_manual_payment_with_receipt(
  p_actor_id uuid,p_booking_ids uuid[],p_amount numeric,p_method text,p_reference text,p_staff_note text,p_receipt_path text
)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare b public.bookings; payment public.payments; total_due numeric(10,2); supplied_count integer; result jsonb := '[]'::jsonb;
begin
  if p_booking_ids is null or cardinality(p_booking_ids)<1 or cardinality(p_booking_ids)>20 then raise exception 'Choose between 1 and 20 bookings.'; end if;
  if p_receipt_path is not null and p_receipt_path not like p_actor_id::text||'/%' then raise exception 'Receipt path is invalid.'; end if;
  if p_booking_ids is null or (select count(distinct id) from unnest(p_booking_ids) as ids(id))<>cardinality(p_booking_ids) then raise exception 'A booking was selected more than once.'; end if;
  perform 1 from public.bookings where id=any(p_booking_ids) order by id for update;
  get diagnostics supplied_count=row_count;
  if supplied_count<>cardinality(p_booking_ids) then raise exception 'One or more bookings could not be found.'; end if;
  if exists(select 1 from public.bookings where id=any(p_booking_ids) and (status='CANCELLED' or (status='HOLD' and hold_expires_at<=now()))) then raise exception 'One or more bookings are no longer active.'; end if;
  select sum(total_price) into total_due from public.bookings where id=any(p_booking_ids);
  if p_amount is null or p_amount<>total_due then raise exception 'The recorded amount must match the selected booking total (%).',total_due; end if;
  if length(trim(coalesce(p_method,'')))<2 or length(trim(coalesce(p_reference,'')))<2 or length(trim(coalesce(p_staff_note,'')))<3 then raise exception 'Payment method, reference, and staff note are required.'; end if;
  for b in select * from public.bookings where id=any(p_booking_ids) order by id loop
    insert into public.payments(booking_id,provider,amount,currency,status,receipt_reference,receipt_path,verified_notification)
    values(b.id,'STAFF_RECORDED:'||left(trim(p_method),40),b.total_price,'PHP','CONFIRMED',left(trim(p_reference),255),p_receipt_path,jsonb_build_object('verification_source','STAFF','staff_note',trim(p_staff_note))) returning * into payment;
    update public.bookings set status='CONFIRMED',payment_status='CONFIRMED',hold_expires_at=null,updated_at=now() where id=b.id;
    result := result || jsonb_build_array(to_jsonb(payment));
  end loop;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata)
  values(p_actor_id,'STAFF_MANUAL_PAYMENT_RECORDED','payment_group',null,jsonb_build_object('booking_ids',p_booking_ids,'amount',p_amount,'method',p_method,'reference',p_reference,'receipt_path',p_receipt_path,'note',p_staff_note));
  return result;
end;
$$;
revoke all on function public.admin_record_manual_payment_with_receipt(uuid,uuid[],numeric,text,text,text,text) from public,anon,authenticated;
grant execute on function public.admin_record_manual_payment_with_receipt(uuid,uuid[],numeric,text,text,text,text) to service_role;
