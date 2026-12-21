-- Keep historical bookings intact while removing unused courts from live views.
update public.courts
set active = false, updated_at = now()
where lower(trim(name)) in ('court 03', 'court 04');
