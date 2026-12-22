create or replace function public.is_within_booking_hours(p_booking_date date,p_start_time time,p_duration_hours integer)
returns boolean
language plpgsql
stable
security invoker
set search_path = pg_catalog, public
as $$
declare
  booking_hours record;
  previous_hours record;
  start_seconds integer;
  end_seconds integer;
begin
  if p_booking_date is null or p_start_time is null or p_duration_hours is null or p_duration_hours not between 1 and 4 then
    return false;
  end if;

  select coalesce(ex.open_time,oh.open_time) as open_time,
         coalesce(ex.close_time,oh.close_time) as close_time,
         coalesce(ex.closed,oh.closed,false) as closed
    into booking_hours
    from (select 1) seed
    left join public.operating_hours oh on oh.weekday=extract(dow from p_booking_date)::smallint
    left join public.operating_hour_exceptions ex on ex.exception_date=p_booking_date;

  if booking_hours.closed or booking_hours.open_time is null or booking_hours.close_time is null then
    return false;
  end if;

  start_seconds := extract(epoch from p_start_time)::integer;
  end_seconds := start_seconds + p_duration_hours * 3600;

  if p_start_time < booking_hours.open_time then
    select coalesce(ex.open_time,oh.open_time) as open_time,
           coalesce(ex.close_time,oh.close_time) as close_time,
           coalesce(ex.closed,oh.closed,false) as closed
      into previous_hours
      from (select 1) seed
      left join public.operating_hours oh on oh.weekday=extract(dow from (p_booking_date-1))::smallint
      left join public.operating_hour_exceptions ex on ex.exception_date=p_booking_date-1;

    return not coalesce(previous_hours.closed,true)
      and previous_hours.open_time is not null
      and previous_hours.close_time=time '24:00'
      and start_seconds >= 0
      and end_seconds <= extract(epoch from booking_hours.open_time)::integer;
  end if;

  return start_seconds >= extract(epoch from booking_hours.open_time)::integer
    and end_seconds <= extract(epoch from booking_hours.close_time)::integer;
end;
$$;

revoke all on function public.is_within_booking_hours(date,time,integer) from public,anon,authenticated;
grant execute on function public.is_within_booking_hours(date,time,integer) to service_role;

create or replace function public.create_booking_hold(p_player_id uuid,p_court_id uuid,p_booking_date date,p_start_time time,p_duration_hours integer)
returns public.bookings
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  court_row public.courts;
  settings_row public.venue_settings;
  new_booking public.bookings;
  slot_start timestamptz;
  slot_end timestamptz;
begin
  perform public.expire_booking_holds();
  select * into court_row from public.courts where id=p_court_id and active for update;
  if not found then raise exception 'Court is unavailable.'; end if;
  select * into settings_row from public.venue_settings where id=1;
  if p_booking_date<current_date or p_booking_date>current_date+settings_row.advance_booking_days then raise exception 'This date is outside the booking window.'; end if;
  if p_duration_hours<settings_row.minimum_duration_hours or p_duration_hours>settings_row.maximum_duration_hours then raise exception 'This rental duration is unavailable.'; end if;
  if not public.is_within_booking_hours(p_booking_date,p_start_time,p_duration_hours) then raise exception 'Venue is closed or outside operating hours.'; end if;

  slot_start := (p_booking_date+p_start_time) at time zone settings_row.timezone;
  slot_end := slot_start+make_interval(hours=>p_duration_hours);
  if exists(select 1 from public.unavailable_periods up where (up.court_id is null or up.court_id=p_court_id) and tstzrange(up.starts_at,up.ends_at,'[)') && tstzrange(slot_start,slot_end,'[)')) then raise exception 'This court is unavailable during maintenance.'; end if;
  if exists(select 1 from public.bookings b where b.court_id=p_court_id and b.booking_date between p_booking_date-1 and p_booking_date and b.status in ('HOLD','CONFIRMED') and (b.status<>'HOLD' or b.hold_expires_at>now()) and tstzrange((b.booking_date+b.start_time) at time zone settings_row.timezone,((b.booking_date+b.start_time) at time zone settings_row.timezone)+make_interval(hours=>b.duration_hours),'[)') && tstzrange(slot_start,slot_end,'[)')) then raise exception 'This court and time is no longer available.'; end if;

  insert into public.bookings(player_id,court_id,booking_date,start_time,duration_hours,total_price,status,hold_expires_at,policy_snapshot)
  values(p_player_id,p_court_id,p_booking_date,p_start_time,p_duration_hours,public.booking_total_price(p_court_id,p_booking_date,p_start_time,p_duration_hours),'HOLD',now()+make_interval(mins=>settings_row.hold_minutes),settings_row.policies)
  returning * into new_booking;
  insert into public.payments(booking_id,provider,amount,currency,status) values(new_booking.id,'PENDING_PROVIDER',new_booking.total_price,'PHP','PENDING');
  insert into public.notification_log(player_id,booking_id,channel,type,payload) values(p_player_id,new_booking.id,'WEBSITE','BOOKING_HOLD_STARTED',jsonb_build_object('hold_expires_at',new_booking.hold_expires_at,'total_price',new_booking.total_price));
  insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata) values(p_player_id,'BOOKING_HOLD_CREATED','booking',new_booking.id::text,jsonb_build_object('court_id',p_court_id,'date',p_booking_date,'start_time',p_start_time,'duration_hours',p_duration_hours,'total_price',new_booking.total_price));
  return new_booking;
end;
$$;

create or replace function public.create_booking_holds(
  p_player_id uuid,
  p_booking_date date,
  p_duration_hours integer,
  p_slots jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  slot jsonb;
  new_booking public.bookings;
  created_bookings jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_slots) <> 'array' or jsonb_array_length(p_slots) < 1 or jsonb_array_length(p_slots) > 20 then
    raise exception 'Choose between 1 and 20 court slots.';
  end if;

  for slot in select value from jsonb_array_elements(p_slots)
  loop
    new_booking := public.create_booking_hold(
      p_player_id,
      (slot->>'courtId')::uuid,
      coalesce((slot->>'date')::date,p_booking_date),
      (slot->>'startTime')::time,
      p_duration_hours
    );
    created_bookings := created_bookings || jsonb_build_array(to_jsonb(new_booking));
  end loop;

  return created_bookings;
end;
$$;

revoke all on function public.create_booking_holds(uuid,date,integer,jsonb) from public,anon,authenticated;
grant execute on function public.create_booking_holds(uuid,date,integer,jsonb) to service_role;

create or replace function public.admin_manage_booking(
  p_actor_id uuid,p_action text,p_booking_id uuid,p_player_id uuid,p_guest_name text,
  p_court_id uuid,p_booking_date date,p_start_time time,p_duration_hours integer,
  p_reason text,p_acknowledge_paid_change boolean
)
returns public.bookings
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  existing_row public.bookings;
  new_row public.bookings;
  court_row public.courts;
  settings_row public.venue_settings;
  slot_start timestamptz;
  slot_end timestamptz;
  hourly_rate numeric(10,2);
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
  elsif p_booking_id is not null then
    raise exception 'A new booking cannot include an existing booking ID.';
  end if;

  if (p_player_id is null and length(trim(coalesce(p_guest_name,'')))<2) or p_court_id is null or p_booking_date is null or p_start_time is null or p_duration_hours is null or p_duration_hours not between 1 and 4 then
    raise exception 'Choose a registered player or enter a walk-in name, court, date, time, and duration.';
  end if;
  select * into court_row from public.courts where id=p_court_id and active for update;
  if not found then raise exception 'Choose an active court.'; end if;
  select * into settings_row from public.venue_settings where id=1;
  if not public.is_within_booking_hours(p_booking_date,p_start_time,p_duration_hours) then raise exception 'The booking is outside the venue hours for that date.'; end if;
  slot_start := (p_booking_date+p_start_time) at time zone settings_row.timezone;
  slot_end := slot_start+make_interval(hours=>p_duration_hours);
  if exists(select 1 from public.unavailable_periods up where (up.court_id is null or up.court_id=p_court_id) and tstzrange(up.starts_at,up.ends_at,'[)') && tstzrange(slot_start,slot_end,'[)')) then
    raise exception 'This court is blocked for maintenance or an event during that time.';
  end if;
  if exists(select 1 from public.bookings b where b.court_id=p_court_id and b.id is distinct from p_booking_id and b.status in ('HOLD','CONFIRMED') and (b.status<>'HOLD' or b.hold_expires_at>now()) and tstzrange((b.booking_date+b.start_time) at time zone settings_row.timezone,((b.booking_date+b.start_time) at time zone settings_row.timezone)+make_interval(hours=>b.duration_hours),'[)') && tstzrange(slot_start,slot_end,'[)')) then
    raise exception 'That court and time conflicts with another active booking.';
  end if;
  hourly_rate := public.booking_total_price(p_court_id,p_booking_date,p_start_time,p_duration_hours);
  if p_action in ('CREATE','HOLD') then
    insert into public.bookings(player_id,guest_name,court_id,booking_date,start_time,duration_hours,total_price,status,payment_status,hold_expires_at,policy_snapshot)
    values(p_player_id,case when p_player_id is null then left(trim(p_guest_name),100) else null end,p_court_id,p_booking_date,p_start_time,p_duration_hours,hourly_rate,case when p_action='HOLD' then 'HOLD'::public.booking_status else 'CONFIRMED'::public.booking_status end,'PENDING',case when p_action='HOLD' then now()+make_interval(mins=>settings_row.hold_minutes) else null end,settings_row.policies) returning * into new_row;
    insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata) values(p_actor_id,case when p_action='HOLD' then 'ADMIN_BOOKING_HOLD_CREATED' else 'ADMIN_BOOKING_CREATED' end,'booking',new_row.id::text,jsonb_build_object('reason',p_reason,'after',to_jsonb(new_row)));
  else
    update public.bookings set player_id=p_player_id,guest_name=case when p_player_id is null then left(trim(p_guest_name),100) else null end,court_id=p_court_id,booking_date=p_booking_date,start_time=p_start_time,duration_hours=p_duration_hours,total_price=hourly_rate,updated_at=now() where id=existing_row.id returning * into new_row;
    insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata) values(p_actor_id,'ADMIN_BOOKING_RESCHEDULED','booking',new_row.id::text,jsonb_build_object('reason',p_reason,'before',to_jsonb(existing_row),'after',to_jsonb(new_row)));
  end if;
  return new_row;
end;
$$;

revoke all on function public.create_booking_hold(uuid,uuid,date,time,integer) from public,anon,authenticated;
grant execute on function public.create_booking_hold(uuid,uuid,date,time,integer) to service_role;
revoke all on function public.create_booking_holds(uuid,date,integer,jsonb) from public,anon,authenticated;
grant execute on function public.create_booking_holds(uuid,date,integer,jsonb) to service_role;
revoke all on function public.admin_manage_booking(uuid,text,uuid,uuid,text,uuid,date,time,integer,text,boolean) from public,anon,authenticated;
grant execute on function public.admin_manage_booking(uuid,text,uuid,uuid,text,uuid,date,time,integer,text,boolean) to service_role;