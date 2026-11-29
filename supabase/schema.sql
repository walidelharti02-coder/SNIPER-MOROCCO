-- Atlas Hawk: Sniper 2026 — national leaderboard ("ترتيب القناصة")
-- Run in Supabase → SQL Editor, then set NEXT_PUBLIC_SUPABASE_URL and
-- NEXT_PUBLIC_SUPABASE_ANON_KEY (see .env.example).

create table if not exists public.sniper_scores (
  id bigint generated always as identity primary key,
  nickname text not null check (char_length(nickname) between 1 and 24),
  city text not null default '' check (char_length(city) <= 32),
  country text not null default 'MA' check (char_length(country) <= 3),
  longest integer not null default 0 check (longest between 0 and 3000),
  accuracy integer not null default 0 check (accuracy between 0 and 100),
  score integer not null default 0 check (score between 0 and 200000),
  mission text not null default '' check (char_length(mission) <= 16),
  created_at timestamptz not null default now()
);

create index if not exists sniper_scores_score_idx on public.sniper_scores (score desc);

alter table public.sniper_scores enable row level security;

-- anyone can read the board
drop policy if exists "read scores" on public.sniper_scores;
create policy "read scores" on public.sniper_scores for select using (true);

-- anonymous inserts only (no updates / deletes from the client)
drop policy if exists "insert scores" on public.sniper_scores;
create policy "insert scores" on public.sniper_scores for insert with check (true);
