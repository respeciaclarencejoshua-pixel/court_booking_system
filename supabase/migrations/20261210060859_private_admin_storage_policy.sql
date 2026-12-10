create schema if not exists private;
revoke all on schema private from public,anon;
grant usage on schema private to authenticated;

create or replace function private.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(
    select 1 from public.profiles p
    where p.id=(select auth.uid()) and p.role='ADMIN'::public.user_role
  );
$$;
revoke all on function private.is_admin() from public,anon;
grant execute on function private.is_admin() to authenticated;

drop policy "Admins upload payment receipts" on storage.objects;
create policy "Admins upload payment receipts" on storage.objects for insert to authenticated
with check (
  bucket_id='payment-receipts'
  and (storage.foldername(name))[1]=(select auth.uid())::text
  and (select private.is_admin())
);
drop policy "Admins view payment receipts" on storage.objects;
create policy "Admins view payment receipts" on storage.objects for select to authenticated
using (bucket_id='payment-receipts' and (select private.is_admin()));
