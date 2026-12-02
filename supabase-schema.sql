-- ============================================================================
-- TrelloClone — Supabase Postgres Schema, RLS Policies & Realtime Setup
-- Run this entire script in your Supabase Dashboard -> SQL Editor
-- ============================================================================

-- 1. Enable UUID extension (usually enabled by default in Supabase)
create extension if not exists "pgcrypto";

-- 2. BOARDS TABLE
create table if not exists public.boards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null,
  background text not null default 'trello-gradient',
  starred boolean not null default false,
  position integer not null default 0,
  created_at timestamptz not null default now()
);

-- 3. LISTS TABLE
create table if not exists public.lists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  board_id uuid not null references public.boards(id) on delete cascade,
  title text not null,
  collapsed boolean not null default false,
  position integer not null default 0,
  created_at timestamptz not null default now()
);

-- 4. LABELS TABLE (User-scoped color labels synced across devices)
create table if not exists public.labels (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  color text not null,
  created_at timestamptz not null default now()
);

-- 5. CARDS TABLE (list_id IS NULL => Card lives in global Inbox)
create table if not exists public.cards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  board_id uuid references public.boards(id) on delete set null,
  list_id uuid references public.lists(id) on delete cascade,
  title text not null,
  description text not null default '',
  completed boolean not null default false,
  cover text not null default '',
  labels jsonb not null default '[]'::jsonb,
  due_date date,
  checklist jsonb not null default '[]'::jsonb,
  activity jsonb not null default '[]'::jsonb,
  position double precision not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Helpful indexes for fast per-user & per-board queries
create index if not exists idx_boards_user on public.boards(user_id, position);
create index if not exists idx_lists_board on public.lists(board_id, position);
create index if not exists idx_cards_user_list on public.cards(user_id, list_id, position);
create index if not exists idx_labels_user on public.labels(user_id);

-- Auto-update updated_at on cards
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_cards_updated_at on public.cards;
create trigger trg_cards_updated_at
before update on public.cards
for each row
execute function public.set_updated_at();

-- ============================================================================
-- 6. ROW LEVEL SECURITY (RLS) POLICIES
-- Each user can only SELECT, INSERT, UPDATE, and DELETE their own rows.
-- ============================================================================

alter table public.boards enable row level security;
alter table public.lists enable row level security;
alter table public.cards enable row level security;
alter table public.labels enable row level security;

-- Boards policies
drop policy if exists "Users can view own boards" on public.boards;
create policy "Users can view own boards"
  on public.boards for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own boards" on public.boards;
create policy "Users can insert own boards"
  on public.boards for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own boards" on public.boards;
create policy "Users can update own boards"
  on public.boards for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own boards" on public.boards;
create policy "Users can delete own boards"
  on public.boards for delete
  using (auth.uid() = user_id);

-- Lists policies
drop policy if exists "Users can view own lists" on public.lists;
create policy "Users can view own lists"
  on public.lists for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own lists" on public.lists;
create policy "Users can insert own lists"
  on public.lists for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own lists" on public.lists;
create policy "Users can update own lists"
  on public.lists for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own lists" on public.lists;
create policy "Users can delete own lists"
  on public.lists for delete
  using (auth.uid() = user_id);

-- Cards policies
drop policy if exists "Users can view own cards" on public.cards;
create policy "Users can view own cards"
  on public.cards for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own cards" on public.cards;
create policy "Users can insert own cards"
  on public.cards for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own cards" on public.cards;
create policy "Users can update own cards"
  on public.cards for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own cards" on public.cards;
create policy "Users can delete own cards"
  on public.cards for delete
  using (auth.uid() = user_id);

-- Labels policies
drop policy if exists "Users can view own labels" on public.labels;
create policy "Users can view own labels"
  on public.labels for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own labels" on public.labels;
create policy "Users can insert own labels"
  on public.labels for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own labels" on public.labels;
create policy "Users can update own labels"
  on public.labels for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own labels" on public.labels;
create policy "Users can delete own labels"
  on public.labels for delete
  using (auth.uid() = user_id);

-- ============================================================================
-- 7. ENABLE SUPABASE REALTIME FOR MULTI-DEVICE SYNC
-- ============================================================================

alter table public.boards replica identity full;
alter table public.lists replica identity full;
alter table public.cards replica identity full;
alter table public.labels replica identity full;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'boards'
  ) then
    alter publication supabase_realtime add table public.boards;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'lists'
  ) then
    alter publication supabase_realtime add table public.lists;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'cards'
  ) then
    alter publication supabase_realtime add table public.cards;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'labels'
  ) then
    alter publication supabase_realtime add table public.labels;
  end if;
end;
$$;
