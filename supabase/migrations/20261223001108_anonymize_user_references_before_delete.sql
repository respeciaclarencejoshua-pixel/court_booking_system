alter table public.unavailable_periods alter column created_by drop not null;
alter table public.booking_requests alter column player_id drop not null;
alter table public.payment_adjustments alter column staff_id drop not null;
alter table public.support_messages alter column player_id drop not null;
alter table public.notification_log alter column player_id drop not null;
alter table public.payment_groups alter column player_id drop not null;
alter table public.court_price_overrides alter column created_by drop not null;
alter table public.operating_hour_exceptions alter column created_by drop not null;
alter table public.customer_staff_notes alter column staff_id drop not null;

alter table public.venue_settings drop constraint if exists venue_settings_updated_by_fkey;
alter table public.venue_settings
  add constraint venue_settings_updated_by_fkey
  foreign key (updated_by) references public.profiles(id) on delete set null;

alter table public.unavailable_periods drop constraint if exists unavailable_periods_created_by_fkey;
alter table public.unavailable_periods
  add constraint unavailable_periods_created_by_fkey
  foreign key (created_by) references public.profiles(id) on delete set null;

alter table public.bookings drop constraint if exists bookings_player_id_fkey;
alter table public.bookings
  add constraint bookings_player_id_fkey
  foreign key (player_id) references public.profiles(id) on delete set null;
alter table public.bookings drop constraint if exists bookings_cancelled_by_fkey;
alter table public.bookings
  add constraint bookings_cancelled_by_fkey
  foreign key (cancelled_by) references public.profiles(id) on delete set null;

alter table public.booking_requests drop constraint if exists booking_requests_player_id_fkey;
alter table public.booking_requests
  add constraint booking_requests_player_id_fkey
  foreign key (player_id) references public.profiles(id) on delete set null;
alter table public.booking_requests drop constraint if exists booking_requests_reviewed_by_fkey;
alter table public.booking_requests
  add constraint booking_requests_reviewed_by_fkey
  foreign key (reviewed_by) references public.profiles(id) on delete set null;

alter table public.payment_adjustments drop constraint if exists payment_adjustments_staff_id_fkey;
alter table public.payment_adjustments
  add constraint payment_adjustments_staff_id_fkey
  foreign key (staff_id) references public.profiles(id) on delete set null;

alter table public.support_messages drop constraint if exists support_messages_player_id_fkey;
alter table public.support_messages
  add constraint support_messages_player_id_fkey
  foreign key (player_id) references public.profiles(id) on delete set null;
alter table public.support_messages drop constraint if exists support_messages_handled_by_fkey;
alter table public.support_messages
  add constraint support_messages_handled_by_fkey
  foreign key (handled_by) references public.profiles(id) on delete set null;

alter table public.audit_log drop constraint if exists audit_log_actor_id_fkey;
alter table public.audit_log
  add constraint audit_log_actor_id_fkey
  foreign key (actor_id) references public.profiles(id) on delete set null;

alter table public.notification_log drop constraint if exists notification_log_player_id_fkey;
alter table public.notification_log
  add constraint notification_log_player_id_fkey
  foreign key (player_id) references public.profiles(id) on delete set null;

alter table public.payment_groups drop constraint if exists payment_groups_player_id_fkey;
alter table public.payment_groups
  add constraint payment_groups_player_id_fkey
  foreign key (player_id) references public.profiles(id) on delete set null;

alter table public.court_price_overrides drop constraint if exists court_price_overrides_created_by_fkey;
alter table public.court_price_overrides
  add constraint court_price_overrides_created_by_fkey
  foreign key (created_by) references public.profiles(id) on delete set null;

alter table public.operating_hour_exceptions drop constraint if exists operating_hour_exceptions_created_by_fkey;
alter table public.operating_hour_exceptions
  add constraint operating_hour_exceptions_created_by_fkey
  foreign key (created_by) references public.profiles(id) on delete set null;

alter table public.customer_staff_notes drop constraint if exists customer_staff_notes_staff_id_fkey;
alter table public.customer_staff_notes
  add constraint customer_staff_notes_staff_id_fkey
  foreign key (staff_id) references public.profiles(id) on delete set null;

create or replace function private.anonymize_profile_before_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.payments p
  set receipt_path = null,
      verified_notification = '{}'::jsonb
  where exists (
    select 1
    from public.bookings b
    where b.id = p.booking_id
      and b.player_id = old.id
  );

  update public.bookings
  set guest_name = 'Deleted user',
      guest_phone = null,
      guest_email = null,
      cancellation_note = null,
      status = case when status = 'HOLD' then 'CANCELLED'::public.booking_status else status end,
      hold_expires_at = case when status = 'HOLD' then null else hold_expires_at end,
      cancelled_at = case when status = 'HOLD' then now() else cancelled_at end
  where player_id = old.id;

  update public.payment_groups
  set checkout_url = null,
      verified_notification = '{}'::jsonb,
      status = case when status = 'PENDING' then 'FAILED' else status end
  where player_id = old.id;

  update public.booking_requests
  set message = 'Request removed after account deletion',
      staff_note = null
  where player_id = old.id;

  update public.support_messages
  set contact_email = null,
      message = 'Message removed after account deletion',
      staff_note = null
  where player_id = old.id;

  update public.payment_adjustments
  set staff_note = 'Staff note removed after account deletion'
  where staff_id = old.id;

  update public.customer_staff_notes
  set note = 'Staff note removed after account deletion'
  where staff_id = old.id;

  update public.unavailable_periods
  set reason = 'Venue block'
  where created_by = old.id;

  update public.court_price_overrides
  set reason = 'Venue price adjustment'
  where created_by = old.id;

  update public.operating_hour_exceptions
  set note = 'Venue hours exception'
  where created_by = old.id;

  update public.notification_log
  set payload = '{}'::jsonb
  where player_id = old.id;

  update public.audit_log
  set actor_id = case when actor_id = old.id then null else actor_id end,
      metadata = '{}'::jsonb,
      entity_id = case when entity_type = 'profile' and entity_id = old.id::text then null else entity_id end
  where actor_id = old.id
     or (entity_type = 'profile' and entity_id = old.id::text)
     or metadata->>'player_id' = old.id::text;

  return old;
end;
$$;

revoke all on function private.anonymize_profile_before_delete() from public, anon, authenticated;

drop trigger if exists anonymize_profile_before_delete on public.profiles;
create trigger anonymize_profile_before_delete
before delete on public.profiles
for each row execute function private.anonymize_profile_before_delete();