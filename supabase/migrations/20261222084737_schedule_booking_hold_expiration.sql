create extension if not exists pg_cron with schema pg_catalog;

select cron.schedule(
  'expire-booking-holds',
  '* * * * *',
  'select public.expire_booking_holds()'
);