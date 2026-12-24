-- NOT YET APPLIED to the "gut log" Supabase project (iftxfnhwdyqzllzmjoca).
-- Run this by hand in the SQL editor BEFORE deploying the matching client
-- code (js/wellness.js, js/medications.js, js/medication-reminders.js).

-- Daily wellness check-in: one row per user per local calendar day.
create table public.daily_checkins (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  checkin_date date not null,
  wellness smallint not null check (wellness between 0 and 10),
  stress smallint not null check (stress between 0 and 10),
  sleep_hours numeric(3,1) check (sleep_hours is null or (sleep_hours between 0 and 24)),
  weight_kg numeric(5,1) check (weight_kg is null or (weight_kg > 0 and weight_kg < 500)),
  temp_c numeric(4,1) check (temp_c is null or (temp_c between 30 and 45)),
  updated_at timestamptz not null default now(),
  unique (user_id, checkin_date)
);
alter table public.daily_checkins enable row level security;
create index daily_checkins_user_id_date_idx on public.daily_checkins (user_id, checkin_date desc);

create policy "Users can view their own check-ins"
  on public.daily_checkins for select
  using ((select auth.uid()) = user_id);
create policy "Users can insert their own check-ins"
  on public.daily_checkins for insert
  with check ((select auth.uid()) = user_id);
create policy "Users can update their own check-ins"
  on public.daily_checkins for update
  using ((select auth.uid()) = user_id);
create policy "Users can delete their own check-ins"
  on public.daily_checkins for delete
  using ((select auth.uid()) = user_id);

-- Medication list: one row per medication a user tracks. schedule is a
-- jsonb array of "HH:MM" strings (e.g. ["08:00","20:00"]) - advisory only,
-- read by js/medication-reminders.js's tick loop, never enforced server-side.
create table public.medications (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  dose text,
  times_per_day smallint not null default 1 check (times_per_day between 1 and 12),
  active boolean not null default true,
  schedule jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.medications enable row level security;
create index medications_user_id_idx on public.medications (user_id) where active;

create policy "Users can view their own medications"
  on public.medications for select
  using ((select auth.uid()) = user_id);
create policy "Users can insert their own medications"
  on public.medications for insert
  with check ((select auth.uid()) = user_id);
create policy "Users can update their own medications"
  on public.medications for update
  using ((select auth.uid()) = user_id);
create policy "Users can delete their own medications"
  on public.medications for delete
  using ((select auth.uid()) = user_id);

-- Medication doses: one row per logged (taken) or explicitly skipped dose.
create table public.medication_doses (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  medication_id bigint not null references public.medications(id) on delete cascade,
  taken_at timestamptz not null default now(),
  skipped boolean not null default false
);
alter table public.medication_doses enable row level security;
create index medication_doses_medication_id_taken_at_idx on public.medication_doses (medication_id, taken_at desc);

create policy "Users can view their own medication doses"
  on public.medication_doses for select
  using ((select auth.uid()) = user_id);
create policy "Users can insert their own medication doses"
  on public.medication_doses for insert
  with check ((select auth.uid()) = user_id);
create policy "Users can delete their own medication doses"
  on public.medication_doses for delete
  using ((select auth.uid()) = user_id);

-- Medication reminder log: dedup so the same dose-due notification doesn't
-- fire more than once for the same user+medication+scheduled slot, mirroring
-- reminder_log's own dedup-by-primary-key pattern (20260901_reminders_schema_and_cron.sql).
create table public.medication_reminder_log (
  user_id uuid not null references auth.users(id) on delete cascade,
  medication_id bigint not null references public.medications(id) on delete cascade,
  fire_date date not null,
  fire_time text not null,
  notified_at timestamptz not null default now(),
  primary key (user_id, medication_id, fire_date, fire_time)
);
alter table public.medication_reminder_log enable row level security;

create policy "Users can view their own medication reminder log"
  on public.medication_reminder_log for select
  using ((select auth.uid()) = user_id);
create policy "Users can insert their own medication reminder log"
  on public.medication_reminder_log for insert
  with check ((select auth.uid()) = user_id);
