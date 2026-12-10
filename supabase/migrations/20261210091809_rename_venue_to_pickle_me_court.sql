update public.venue_settings
set venue_name = 'Pickle Me Court', updated_at = now()
where id = 1 and venue_name <> 'Pickle Me Court';
