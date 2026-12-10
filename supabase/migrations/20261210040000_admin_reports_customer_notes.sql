create table if not exists public.customer_staff_notes (
  id uuid primary key default gen_random_uuid(),
  player_id uuid not null references public.profiles(id) on delete cascade,
  staff_id uuid not null references public.profiles(id),
  note text not null check (length(trim(note)) between 2 and 2000),
  created_at timestamptz not null default now()
);
create index if not exists customer_staff_notes_player_created_idx on public.customer_staff_notes(player_id, created_at desc);
alter table public.customer_staff_notes enable row level security;
revoke all on public.customer_staff_notes from public, anon, authenticated;
grant select, insert on public.customer_staff_notes to service_role;
