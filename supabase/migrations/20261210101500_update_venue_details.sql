update public.operating_hours
set open_time = '07:00',
    close_time = '24:00'
where not closed;

update public.courts
set description = 'Outdoor · Pro surface',
    price_per_hour = 150,
    updated_at = now()
where active;
