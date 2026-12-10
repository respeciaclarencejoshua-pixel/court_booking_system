create table if not exists public.payment_groups (
  id uuid primary key default gen_random_uuid(),
  player_id uuid not null references public.profiles(id),
  provider text not null default 'PAYMONGO' check (provider = 'PAYMONGO'),
  provider_checkout_id text unique,
  provider_payment_id text unique,
  amount numeric(10,2) not null check (amount > 0),
  currency text not null default 'PHP' check (currency = 'PHP'),
  status text not null default 'PENDING' check (status in ('PENDING','CONFIRMED','FAILED','REVIEW_REQUIRED')),
  provider_event_id text unique,
  checkout_url text,
  verified_notification jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists payment_groups_player_created_idx on public.payment_groups (player_id, created_at desc);

create table if not exists public.payment_group_items (
  payment_group_id uuid not null references public.payment_groups(id) on delete cascade,
  booking_id uuid not null unique references public.bookings(id),
  payment_id uuid not null unique references public.payments(id),
  amount numeric(10,2) not null check (amount > 0),
  created_at timestamptz not null default now(),
  primary key (payment_group_id, booking_id)
);

alter table public.payment_groups enable row level security;
alter table public.payment_group_items enable row level security;
revoke all on public.payment_groups, public.payment_group_items from public, anon, authenticated;
grant select, insert, update on public.payment_groups to service_role;
grant select, insert, update on public.payment_group_items to service_role;

create or replace function public.create_paymongo_payment_group(p_player_id uuid, p_booking_ids uuid[])
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  group_id uuid;
  group_amount numeric(10,2);
  booking_count integer;
  payment_count integer;
begin
  perform public.expire_booking_holds();
  if p_booking_ids is null or cardinality(p_booking_ids) < 1 or cardinality(p_booking_ids) > 20 then
    raise exception 'Choose between 1 and 20 payment holds.';
  end if;
  if (select count(distinct id) from unnest(p_booking_ids) as ids(id)) <> cardinality(p_booking_ids) then
    raise exception 'A booking was included more than once.';
  end if;

  perform 1 from public.bookings b where b.id = any(p_booking_ids) order by b.id for update;
  get diagnostics booking_count = row_count;
  if booking_count <> cardinality(p_booking_ids) then raise exception 'One or more bookings could not be found.'; end if;
  if exists (
    select 1 from public.bookings b
    where b.id = any(p_booking_ids) and (b.player_id <> p_player_id or b.status <> 'HOLD' or b.hold_expires_at <= now())
  ) then raise exception 'One or more payment holds expired or are unavailable.'; end if;

  perform 1 from public.payments p join public.bookings b on b.id = p.booking_id
  where b.id = any(p_booking_ids) and p.status = 'PENDING' order by p.id for update of p;
  get diagnostics payment_count = row_count;
  if payment_count <> cardinality(p_booking_ids) then raise exception 'Every booking must have one pending payment.'; end if;
  if exists (
    select 1 from public.payment_group_items i join public.payment_groups g on g.id = i.payment_group_id
    where i.booking_id = any(p_booking_ids) and g.status = 'PENDING'
  ) then raise exception 'One or more holds already have a payment checkout.'; end if;

  select sum(b.total_price) into group_amount from public.bookings b where b.id = any(p_booking_ids);
  insert into public.payment_groups (player_id, amount) values (p_player_id, group_amount) returning id into group_id;
  insert into public.payment_group_items (payment_group_id, booking_id, payment_id, amount)
  select group_id, b.id, p.id, p.amount
  from public.bookings b
  join lateral (select p0.id, p0.amount from public.payments p0 where p0.booking_id = b.id and p0.status = 'PENDING' order by p0.created_at desc limit 1) p on true
  where b.id = any(p_booking_ids);
  update public.payments p set provider = 'PAYMONGO', updated_at = now()
  where p.id in (select i.payment_id from public.payment_group_items i where i.payment_group_id = group_id);
  return jsonb_build_object('id', group_id, 'amount', group_amount, 'currency', 'PHP', 'booking_count', booking_count);
end;
$$;

create or replace function public.attach_paymongo_checkout(p_group_id uuid, p_checkout_id text, p_checkout_url text)
returns void
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
  update public.payment_groups set provider_checkout_id = p_checkout_id, checkout_url = p_checkout_url, updated_at = now()
  where id = p_group_id and status = 'PENDING' and provider_checkout_id is null;
  if not found then raise exception 'Payment group is no longer pending or already has a checkout.'; end if;
end;
$$;

create or replace function public.confirm_paymongo_payment_group(
  p_checkout_id text,
  p_payment_id text,
  p_event_id text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  group_row public.payment_groups;
  all_live boolean;
  result_status text;
begin
  select * into group_row from public.payment_groups where provider_checkout_id = p_checkout_id for update;
  if not found then raise exception 'PayMongo checkout session is not recognized.'; end if;
  if group_row.status <> 'PENDING' then
    return jsonb_build_object('status', group_row.status, 'group_id', group_row.id);
  end if;

  perform 1 from public.bookings b join public.payment_group_items i on i.booking_id = b.id
  where i.payment_group_id = group_row.id order by b.id for update of b;
  select coalesce(bool_and(b.status = 'HOLD' and b.hold_expires_at > now()), false)
  into all_live from public.bookings b join public.payment_group_items i on i.booking_id = b.id
  where i.payment_group_id = group_row.id;

  if all_live then
    result_status := 'CONFIRMED';
    update public.bookings b set status = 'CONFIRMED', payment_status = 'CONFIRMED', updated_at = now()
    where b.id in (select i.booking_id from public.payment_group_items i where i.payment_group_id = group_row.id);
  else
    result_status := 'REVIEW_REQUIRED';
    update public.bookings b set status = 'CANCELLED', payment_status = 'REVIEW_REQUIRED',
      cancellation_note = 'Payment received after one or more booking holds ended; staff review required.',
      cancelled_at = coalesce(b.cancelled_at, now()), updated_at = now()
    where b.id in (select i.booking_id from public.payment_group_items i where i.payment_group_id = group_row.id)
      and b.status = 'HOLD';
  end if;

  update public.payments p set status = case when all_live then 'CONFIRMED'::public.payment_status else 'REVIEW_REQUIRED'::public.payment_status end,
    provider_payment_id = case when p.provider_payment_id is null then p_payment_id || ':' || p.id::text else p.provider_payment_id end,
    receipt_reference = p_payment_id, verified_notification = p_payload, updated_at = now()
  where p.id in (select i.payment_id from public.payment_group_items i where i.payment_group_id = group_row.id);

  update public.payment_groups set status = result_status, provider_payment_id = p_payment_id,
    provider_event_id = p_event_id, verified_notification = p_payload, updated_at = now()
  where id = group_row.id;

  insert into public.notification_log (player_id, booking_id, channel, type, payload)
  select group_row.player_id, i.booking_id, 'WEBSITE',
    case when all_live then 'BOOKING_CONFIRMED' else 'GROUP_PAYMENT_REVIEW_REQUIRED' end,
    jsonb_build_object('payment_group_id', group_row.id, 'payment_reference', p_payment_id, 'amount', i.amount, 'group_amount', group_row.amount)
  from public.payment_group_items i where i.payment_group_id = group_row.id;
  insert into public.audit_log (actor_id, action, entity_type, entity_id, metadata)
  values (null, case when all_live then 'PAYMONGO_GROUP_PAYMENT_CONFIRMED' else 'PAYMONGO_GROUP_PAYMENT_REVIEW_REQUIRED' end,
    'payment_group', group_row.id::text, jsonb_build_object('payment_id', p_payment_id, 'event_id', p_event_id, 'amount', group_row.amount));
  return jsonb_build_object('status', result_status, 'group_id', group_row.id);
end;
$$;

revoke all on function public.create_paymongo_payment_group(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.create_paymongo_payment_group(uuid, uuid[]) to service_role;
revoke all on function public.attach_paymongo_checkout(uuid, text, text) from public, anon, authenticated;
grant execute on function public.attach_paymongo_checkout(uuid, text, text) to service_role;
revoke all on function public.confirm_paymongo_payment_group(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.confirm_paymongo_payment_group(text, text, text, jsonb) to service_role;
