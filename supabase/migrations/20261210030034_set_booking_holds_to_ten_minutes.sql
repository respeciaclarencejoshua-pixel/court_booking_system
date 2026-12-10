alter table public.venue_settings alter column hold_minutes set default 10;
update public.venue_settings set hold_minutes = 10, updated_at = now() where id = 1;
