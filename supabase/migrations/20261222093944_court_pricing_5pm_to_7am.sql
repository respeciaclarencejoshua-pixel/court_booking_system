update public.court_rate_rules
set
  start_time = case
    when start_time = '18:00' then '17:00'
    else start_time
  end,
  end_time = case
    when start_time = '07:00' then '17:00'
    when start_time = '18:00' then '07:00'
    else end_time
  end,
  price_per_hour = case
    when start_time = '07:00' then 150
    when start_time = '18:00' then 200
    else price_per_hour
  end
where court_id is null
  and weekdays = array[0,1,2,3,4,5,6]::smallint[]
  and (
    (start_time = '07:00' and end_time = '18:00')
    or (start_time = '18:00' and end_time = '24:00')
  );