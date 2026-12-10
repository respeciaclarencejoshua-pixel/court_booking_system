create or replace function public.create_booking_hold(p_player_id uuid,p_court_id uuid,p_booking_date date,p_start_time time,p_duration_hours integer)
returns public.bookings language plpgsql security definer set search_path = pg_catalog, public as $$
declare court_row public.courts; settings_row public.venue_settings; new_booking public.bookings; slot_start timestamptz; slot_end timestamptz; hourly_rate numeric(10,2); hours_row record;
begin
  perform public.expire_booking_holds();
  select * into court_row from public.courts where id=p_court_id and active for update;
  if not found then raise exception 'Court is unavailable.'; end if;
  select * into settings_row from public.venue_settings where id=1;
  if p_booking_date<current_date or p_booking_date>current_date+settings_row.advance_booking_days then raise exception 'This date is outside the booking window.'; end if;
  if p_duration_hours<settings_row.minimum_duration_hours or p_duration_hours>settings_row.maximum_duration_hours then raise exception 'This rental duration is unavailable.'; end if;
  select coalesce(ex.open_time,oh.open_time) as open_time,coalesce(ex.close_time,oh.close_time) as close_time,coalesce(ex.closed,oh.closed,false) as closed
    into hours_row from (select 1) seed left join public.operating_hours oh on oh.weekday=extract(dow from p_booking_date)::smallint left join public.operating_hour_exceptions ex on ex.exception_date=p_booking_date;
  if hours_row.closed or hours_row.open_time is null or p_start_time<hours_row.open_time or p_start_time+make_interval(hours=>p_duration_hours)>hours_row.close_time then raise exception 'Venue is closed or outside operating hours.'; end if;
  slot_start := (p_booking_date+p_start_time) at time zone settings_row.timezone;
  slot_end := slot_start+make_interval(hours=>p_duration_hours);
  if exists(select 1 from public.unavailable_periods up where (up.court_id is null or up.court_id=p_court_id) and tstzrange(up.starts_at,up.ends_at,'[)') && tstzrange(slot_start,slot_end,'[)')) then raise exception 'This court is unavailable during maintenance.'; end if;
  if exists(select 1 from public.bookings b where b.court_id=p_court_id and b.booking_date=p_booking_date and b.status in ('HOLD','CONFIRMED') and (b.status<>'HOLD' or b.hold_expires_at>now()) and tstzrange((b.booking_date+b.start_time) at time zone settings_row.timezone,((b.booking_date+b.start_time) at time zone settings_row.timezone)+make_interval(hours=>b.duration_hours),'[)') && tstzrange(slot_start,slot_end,'[)')) then raise exception 'This court and time is no longer available.'; end if;
  select o.price_per_hour into hourly_rate from public.court_price_overrides o where o.court_id=p_court_id and o.starts_at<=slot_start and o.ends_at>=slot_end order by o.created_at desc limit 1;
  hourly_rate := coalesce(hourly_rate,court_row.price_per_hour);
  insert into public.bookings(player_id,court_id,booking_date,start_time,duration_hours,total_price,status,hold_expires_at,policy_snapshot)
  values(p_player_id,p_court_id,p_booking_date,p_start_time,p_duration_hours,hourly_rate*p_duration_hours,'HOLD',now()+make_interval(mins=>settings_row.hold_minutes),settings_row.policies) returning * into new_booking;
  insert into public.payments(booking_id,provider,amount,currency,status) values(new_booking.id,'PENDING_PROVIDER',new_booking.total_price,'PHP','PENDING');
  insert into public.notification_log(player_id,booking_id,channel,type,payload) values(p_player_id,new_booking.id,'WEBSITE','BOOKING_HOLD_STARTED',jsonb_build_object('hold_expires_at',new_booking.hold_expires_at,'total_price',new_booking.total_price));
  insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata) values(p_player_id,'BOOKING_HOLD_CREATED','booking',new_booking.id::text,jsonb_build_object('court_id',p_court_id,'date',p_booking_date,'start_time',p_start_time,'duration_hours',p_duration_hours,'total_price',new_booking.total_price));
  return new_booking;
end;
$$;

create or replace function public.admin_manage_booking(
  p_actor_id uuid,p_action text,p_booking_id uuid,p_player_id uuid,p_court_id uuid,p_booking_date date,p_start_time time,p_duration_hours integer,p_reason text,p_acknowledge_paid_change boolean
)
returns public.bookings language plpgsql security definer set search_path = pg_catalog, public as $$
declare existing_row public.bookings; new_row public.bookings; court_row public.courts; settings_row public.venue_settings; hours_row record; slot_start timestamptz; slot_end timestamptz; hourly_rate numeric(10,2);
begin
  if p_action not in ('CREATE','RESCHEDULE','CANCEL') then raise exception 'Choose create, reschedule, or cancel.'; end if;
  perform public.expire_booking_holds();
  if p_action in ('CANCEL','RESCHEDULE') then
    select * into existing_row from public.bookings where id=p_booking_id for update;
    if not found or existing_row.status='CANCELLED' then raise exception 'This booking is not active.'; end if;
    if existing_row.payment_status='CONFIRMED' and not p_acknowledge_paid_change then raise exception 'Confirm the paid booking change before continuing.'; end if;
    if p_action='CANCEL' then
      update public.bookings set status='CANCELLED',hold_expires_at=null,cancellation_note=left(trim(coalesce(p_reason,'')),2000),cancelled_at=now(),cancelled_by=p_actor_id,updated_at=now() where id=existing_row.id returning * into new_row;
      insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata) values(p_actor_id,'ADMIN_BOOKING_CANCELLED','booking',new_row.id::text,jsonb_build_object('reason',p_reason,'before',to_jsonb(existing_row),'after',to_jsonb(new_row)));
      return new_row;
    end if;
  elsif p_booking_id is not null then raise exception 'A new booking cannot include an existing booking ID.';
  end if;
  if p_player_id is null or p_court_id is null or p_booking_date is null or p_start_time is null or p_duration_hours is null or p_duration_hours not between 1 and 4 then raise exception 'Player, court, date, time, and a duration from 1 to 4 hours are required.'; end if;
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
  if p_action='CREATE' then
    insert into public.bookings(player_id,court_id,booking_date,start_time,duration_hours,total_price,status,payment_status,policy_snapshot) values(p_player_id,p_court_id,p_booking_date,p_start_time,p_duration_hours,hourly_rate*p_duration_hours,'CONFIRMED','PENDING',settings_row.policies) returning * into new_row;
    insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata) values(p_actor_id,'ADMIN_BOOKING_CREATED','booking',new_row.id::text,jsonb_build_object('reason',p_reason,'after',to_jsonb(new_row)));
  else
    update public.bookings set player_id=p_player_id,court_id=p_court_id,booking_date=p_booking_date,start_time=p_start_time,duration_hours=p_duration_hours,total_price=hourly_rate*p_duration_hours,updated_at=now() where id=existing_row.id returning * into new_row;
    insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata) values(p_actor_id,'ADMIN_BOOKING_RESCHEDULED','booking',new_row.id::text,jsonb_build_object('reason',p_reason,'before',to_jsonb(existing_row),'after',to_jsonb(new_row)));
  end if;
  return new_row;
end;
$$;
revoke all on function public.create_booking_hold(uuid,uuid,date,time,integer) from public,anon,authenticated;
grant execute on function public.create_booking_hold(uuid,uuid,date,time,integer) to service_role;
revoke all on function public.admin_manage_booking(uuid,text,uuid,uuid,uuid,date,time,integer,text,boolean) from public,anon,authenticated;
grant execute on function public.admin_manage_booking(uuid,text,uuid,uuid,uuid,date,time,integer,text,boolean) to service_role;
