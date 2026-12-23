update public.court_rate_rules
set price_per_hour = 225
where court_id is null
  and start_time = '17:00:00'
  and end_time = '07:00:00'
  and weekdays = array[0,1,2,3,4,5,6]::smallint[]
  and price_per_hour = 200;