alter table public.venue_settings
  add column if not exists currency_code text not null default 'PHP' check (currency_code ~ '^[A-Z]{3}$'),
  add column if not exists contact_email text,
  add column if not exists contact_phone text;
