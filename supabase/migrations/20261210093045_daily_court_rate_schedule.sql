create table public.court_rate_rules (
  id uuid primary key default gen_random_uuid(),
  court_id uuid references public.courts(id) on delete cascade,
  start_time time not null,
  end_time time not null,
  price_per_hour numeric(10,2) not null check (price_per_hour >= 0),
  weekdays smallint[] not null default array[0,1,2,3,4,5,6]::smallint[],
  check (start_time <> end_time),
  check (weekdays <@ array[0,1,2,3,4,5,6]::smallint[])
);
alter table public.court_rate_rules enable row level security;
grant select on public.court_rate_rules to service_role;

insert into public.court_rate_rules (court_id,start_time,end_time,price_per_hour)
values (null,'07:00','18:00',150),(null,'18:00','24:00',200);

update public.courts set price_per_hour=150;
update public.operating_hours set close_time='24:00';

create or replace function public.booking_hourly_price(p_court_id uuid,p_hour_start timestamptz)
returns numeric language sql stable security invoker set search_path = pg_catalog, public as $$
  with venue as (
    select timezone from public.venue_settings where id=1
  ), local_hour as (
    select p_hour_start at time zone venue.timezone as value,venue.timezone from venue
  )
  select coalesce(
    (select o.price_per_hour from public.court_price_overrides o,local_hour l
      where o.court_id=p_court_id and o.starts_at<=p_hour_start and o.ends_at>=p_hour_start+interval '1 hour'
      order by o.created_at desc limit 1),
    (select r.price_per_hour from public.court_rate_rules r,local_hour l
      where (r.court_id is null or r.court_id=p_court_id)
        and extract(dow from l.value)::smallint=any(r.weekdays)
        and (case when r.start_time<r.end_time then l.value::time>=r.start_time and l.value::time<r.end_time
          else l.value::time>=r.start_time or l.value::time<r.end_time end)
      order by (r.court_id is not null) desc,r.start_time desc limit 1),
    (select c.price_per_hour from public.courts c where c.id=p_court_id)
  )
$$;

create or replace function public.booking_total_price(p_court_id uuid,p_booking_date date,p_start_time time,p_duration_hours integer)
returns numeric language sql stable security invoker set search_path = pg_catalog, public as $$
  select coalesce(sum(public.booking_hourly_price(p_court_id,((p_booking_date+p_start_time+n*interval '1 hour') at time zone v.timezone))),0)
    from generate_series(0,p_duration_hours-1) as hours(n) cross join public.venue_settings v where v.id=1
$$;
revoke all on function public.booking_hourly_price(uuid,timestamptz) from public,anon,authenticated;
revoke all on function public.booking_total_price(uuid,date,time,integer) from public,anon,authenticated;
grant execute on function public.booking_hourly_price(uuid,timestamptz) to service_role;
grant execute on function public.booking_total_price(uuid,date,time,integer) to service_role;

do $$
declare f record; definition text;
begin
  for f in
    select p.oid,p.proname,pg_get_function_identity_arguments(p.oid) as identity_args
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('create_booking_hold','admin_manage_booking')
  loop
    definition := pg_get_functiondef(f.oid);
    definition := regexp_replace(definition,'hourly_rate\s*\*\s*p_duration_hours','public.booking_total_price(p_court_id,p_booking_date,p_start_time,p_duration_hours)','g');
    execute definition;
  end loop;
end $$;
