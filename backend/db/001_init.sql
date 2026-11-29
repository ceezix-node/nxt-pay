-- NXT Pay: complete schema for a BRAND-NEW Supabase project.
-- Run once in Dashboard > SQL Editor. Do not run it in a project that
-- already has profiles or signup triggers (use schema.sql there instead).
--
-- The backend uses the secret key (bypasses RLS). The app uses the
-- publishable key and is limited by the RLS rules below.

create extension if not exists pgcrypto;

create or replace function public.nxt_set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ---------- profiles ----------
create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  full_name   text,
  phone       text,
  role        text not null default 'customer' check (role in ('customer', 'agent')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.nxt_set_updated_at();

alter table public.profiles enable row level security;

create policy "profiles_select_own" on public.profiles
  for select to authenticated using (id = auth.uid());

create policy "profiles_update_own" on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- Users may edit only name and phone. Roles are changed by an admin
-- (dashboard or service key), never by the user.
revoke update on public.profiles from authenticated, anon;
grant  update (full_name, phone) on public.profiles to authenticated;

-- Create a profile automatically when someone signs up.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name, phone)
  values (new.id, new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'phone')
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- topup_orders ----------
create table public.topup_orders (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references auth.users (id),
  disco_code          text not null,
  meter_number        text not null check (meter_number ~ '^[0-9]{6,20}$'),
  meter_type          text not null check (meter_type in ('prepaid', 'postpaid')),
  amount              numeric(12, 2) not null check (amount >= 100 and amount <= 1000000),
  currency            text not null default 'NGN' check (currency = 'NGN'),
  tx_ref              text not null unique,
  idempotency_key     text not null,
  status              text not null default 'pending_payment'
                      check (status in ('pending_payment', 'payment_verified', 'vending_pending', 'vended', 'failed')),
  provider_name       text,
  provider_order_ref  text,
  provider_receipt    jsonb,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  -- the backend relies on this for idempotent order creation
  constraint topup_orders_user_idem_key unique (user_id, idempotency_key)
);

create index topup_orders_user_created_idx on public.topup_orders (user_id, created_at desc);

create trigger topup_orders_updated_at before update on public.topup_orders
  for each row execute function public.nxt_set_updated_at();

alter table public.topup_orders enable row level security;

create policy "topup_orders_select_own" on public.topup_orders
  for select to authenticated using (user_id = auth.uid());
-- No insert/update/delete policies: only the backend writes orders.

-- ---------- payment_attempts ----------
create table public.payment_attempts (
  id                     uuid primary key default gen_random_uuid(),
  order_id               uuid not null references public.topup_orders (id),
  user_id                uuid not null references auth.users (id),
  -- one Flutterwave transaction can pay for one order only
  gateway_transaction_id text not null unique,
  tx_ref                 text not null,
  amount                 numeric(12, 2) not null,
  currency               text not null,
  gateway_status         text not null,
  verified               boolean not null default false,
  verified_at            timestamptz,
  created_at             timestamptz not null default now()
);

create index payment_attempts_order_idx on public.payment_attempts (order_id);

alter table public.payment_attempts enable row level security;
-- No policies: backend (secret key) only.

-- ---------- topup_events (audit trail) ----------
create table public.topup_events (
  id             bigint generated always as identity primary key,
  order_id       uuid not null references public.topup_orders (id),
  actor_user_id  uuid references auth.users (id),
  event_type     text not null,
  event_data     jsonb,
  created_at     timestamptz not null default now()
);

create index topup_events_order_idx on public.topup_events (order_id, created_at);

alter table public.topup_events enable row level security;
-- No policies: backend (secret key) only.

notify pgrst, 'reload schema';
