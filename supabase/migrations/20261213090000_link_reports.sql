-- Reports from visitors who think a check got it wrong.
-- Visitors can add a report, but nobody can read the list from the website.
-- You read it in the Supabase dashboard (Table Editor > link_reports) and use it to improve the checker.
create table if not exists public.link_reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  checked_input text not null check (char_length(checked_input) between 1 and 2048),
  verdict text not null check (verdict in ('safe', 'warning', 'danger')),
  says text not null check (says in ('is_safe', 'is_unsafe')),
  note text check (note is null or char_length(note) <= 500)
);

alter table public.link_reports enable row level security;

create policy "Visitors can add a report"
  on public.link_reports
  for insert
  to anon, authenticated
  with check (true);
