-- Casework (support case console) schema for Postgres / Supabase.
-- Safe to run more than once. Run it in Supabase: SQL Editor > New query > paste > Run.
-- Money is stored as integer paise (bigint) so no amount is ever a float.

-- One row per customer request and everything decided and done about it.
create table if not exists cases (
  id              text primary key,                 -- TC01, C-0001 ...
  order_ref       text not null,                    -- CX-1071
  claim_type      text not null,                    -- damaged | wrong_item | missing | not_received | cancel | reattempt | other
  decision        text not null check (decision in ('approve','reject','hold','escalate')),
  status          text not null check (status in ('resolved','rejected','waiting','escalated','action_failed','awaiting_transfer','in_progress')),
  waiting_on      text,                             -- photo | identity | rto_delivered | courier | team_lead | bank_details
  amount_paise    bigint not null default 0,
  action_summary  text not null,
  reason          text not null,
  customer_name   text,
  order_store_id  text,                             -- Shopify order gid, for admin links
  shipment_status text,
  request         jsonb not null,                   -- what the agent entered
  checks          jsonb not null default '[]',      -- policy rules checked
  breakdown       jsonb,                            -- refund maths
  planned         jsonb not null default '[]',      -- actions the decision requires
  executed        jsonb not null default '[]',      -- what was done in Shopify / courier, with results
  timeline        jsonb not null default '[]',
  cod             jsonb,                            -- COD refund: bank details, UTR
  lead            jsonb,                            -- team lead decision
  initial         jsonb,                            -- first decision, kept for the results CSV
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists cases_order_ref_idx on cases (order_ref);
create index if not exists cases_status_idx on cases (status);

-- Claims ledger: past claims from claims_history.csv (source = 'history') plus claims approved here
-- (source = 'console'). Drives duplicate-claim, repeat-claimer and refund-cap checks.
create table if not exists claims (
  id            bigserial primary key,
  order_ref     text not null,
  phone         text not null default '',
  email         text not null default '',
  claim_type    text not null,
  items         jsonb not null default '[]',        -- [{"sku":"PIL-SPF-50","quantity":1}]
  amount_paise  bigint not null default 0,
  status        text not null,                      -- refunded | replaced | approved | pending_lead | awaiting_transfer ...
  claim_date    date not null,
  source        text not null check (source in ('history','console')),
  case_id       text unique references cases (id) on delete cascade,
  created_at    timestamptz not null default now()
);
create index if not exists claims_order_ref_idx on claims (order_ref);
create index if not exists claims_phone_idx on claims (phone);
create index if not exists claims_email_idx on claims (lower(email));
-- the same history row can't be loaded twice
create unique index if not exists claims_history_uniq on claims (order_ref, claim_type, claim_date, items) where source = 'history';

-- Courier webhook events: each event_id is processed once, however many times it is delivered.
create table if not exists webhook_events (
  event_id      text primary key,
  type          text not null,
  payload       jsonb not null,
  received_at   timestamptz not null default now()
);

-- Last known courier status per shipment and per reverse pickup.
create table if not exists shipments (
  awb           text primary key,
  order_ref     text,
  status        text not null,
  updated_at    timestamptz not null default now()
);
create table if not exists pickups (
  pickup_id     text primary key,
  case_id       text references cases (id) on delete set null,
  awb           text,
  order_ref     text,
  status        text not null,
  updated_at    timestamptz not null default now()
);

-- Shopify ids for our references: kind = 'order' (CX-1071 -> Order gid), 'variant' (SKU -> variant gid), 'location'.
create table if not exists shopify_refs (
  kind          text not null,
  key           text not null,
  gid           text not null,
  updated_at    timestamptz not null default now(),
  primary key (kind, key)
);

-- Case numbers for cases opened in the console (C-0001, C-0002, ...).
create sequence if not exists case_number_seq;

-- Supabase exposes the public schema through its REST API. The console connects directly as the
-- database owner, so lock the tables against the public API keys.
alter table cases enable row level security;
alter table claims enable row level security;
alter table webhook_events enable row level security;
alter table shipments enable row level security;
alter table pickups enable row level security;
alter table shopify_refs enable row level security;
