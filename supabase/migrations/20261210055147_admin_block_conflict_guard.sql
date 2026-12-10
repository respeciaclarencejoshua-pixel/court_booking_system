create or replace function public.admin_block_court_period(
  p_actor_id uuid,p_court_id uuid,p_starts_at timestamptz,p_ends_at timestamptz,p_reason text
)
returns public.unavailable_periods language plpgsql security definer set search_path = pg_catalog, public as $$
declare period_row public.unavailable_periods; settings_row public.venue_settings;
begin
  if p_starts_at is null or p_ends_at is null or p_ends_at<=p_starts_at then raise exception 'End time must be after start time.'; end if;
  if p_court_id is not null and not exists(select 1 from public.courts where id=p_court_id) then raise exception 'Choose a valid court.'; end if;
  perform 1 from public.courts where p_court_id is null or id=p_court_id order by id for update;
  select * into settings_row from public.venue_settings where id=1;
  if exists(
    select 1 from public.bookings b
    where (p_court_id is null or b.court_id=p_court_id)
      and (b.status='CONFIRMED' or (b.status='HOLD' and b.hold_expires_at>now()))
      and tstzrange((b.booking_date+b.start_time) at time zone settings_row.timezone,((b.booking_date+b.start_time) at time zone settings_row.timezone)+make_interval(hours=>b.duration_hours),'[)')
        && tstzrange(p_starts_at,p_ends_at,'[)')
  ) then raise exception 'This time overlaps an active booking or hold.'; end if;
  insert into public.unavailable_periods(court_id,starts_at,ends_at,reason,created_by)
  values(p_court_id,p_starts_at,p_ends_at,left(trim(p_reason),500),p_actor_id) returning * into period_row;
  insert into public.audit_log(actor_id,action,entity_type,entity_id,metadata)
  values(p_actor_id,'COURT_BLOCK_CREATED','unavailable_period',period_row.id::text,jsonb_build_object('court_id',p_court_id,'starts_at',p_starts_at,'ends_at',p_ends_at,'reason',p_reason));
  return period_row;
end;
$$;

revoke all on function public.admin_block_court_period(uuid,uuid,timestamptz,timestamptz,text) from public,anon,authenticated;
grant execute on function public.admin_block_court_period(uuid,uuid,timestamptz,timestamptz,text) to service_role;
