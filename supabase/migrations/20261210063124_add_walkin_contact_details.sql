alter table public.bookings
  add column guest_phone text,
  add column guest_email text;

create or replace function public.admin_create_booking_with_contact(
  p_actor_id uuid,
  p_player_id uuid,
  p_guest_name text,
  p_guest_phone text,
  p_guest_email text,
  p_court_id uuid,
  p_booking_date date,
  p_start_time time,
  p_duration_hours integer,
  p_reason text
)
returns public.bookings
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  new_row public.bookings;
begin
  if p_player_id is null and (
    length(trim(coalesce(p_guest_phone, ''))) < 7
    or length(trim(coalesce(p_guest_email, ''))) < 3
    or position('@' in trim(coalesce(p_guest_email, ''))) = 0
  ) then
    raise exception 'Enter a valid customer phone number and email address.';
  end if;

  new_row := public.admin_manage_booking(
    p_actor_id, 'CREATE', null, p_player_id, p_guest_name, p_court_id,
    p_booking_date, p_start_time, p_duration_hours, p_reason, false
  );

  if p_player_id is null then
    update public.bookings
    set guest_phone = left(trim(p_guest_phone), 30),
        guest_email = left(trim(p_guest_email), 254)
    where id = new_row.id
    returning * into new_row;
  end if;

  return new_row;
end;
$$;

revoke all on function public.admin_create_booking_with_contact(uuid,uuid,text,text,text,uuid,date,time,integer,text) from public, anon, authenticated;
grant execute on function public.admin_create_booking_with_contact(uuid,uuid,text,text,text,uuid,date,time,integer,text) to service_role;
