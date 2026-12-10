create or replace function public.create_booking_holds(
  p_player_id uuid,
  p_booking_date date,
  p_duration_hours integer,
  p_slots jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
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
      p_booking_date,
      (slot->>'startTime')::time,
      p_duration_hours
    );
    created_bookings := created_bookings || jsonb_build_array(to_jsonb(new_booking));
  end loop;

  return created_bookings;
end;
$$;

revoke all on function public.create_booking_holds(uuid,date,integer,jsonb) from public, anon, authenticated;
grant execute on function public.create_booking_holds(uuid,date,integer,jsonb) to service_role;
