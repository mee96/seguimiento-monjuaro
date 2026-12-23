-- Delivery 1 tables from technical proposal v2 (issue #20).
-- Tested with synthetic data only. Applied to the real project only with the Product Owner's yes.
-- Conventions: client-generated uuid ids, user_id defaults to auth.uid(),
-- unique (id, user_id) on every parent, composite foreign keys (D3),
-- `on delete no action` between data tables, cascade only from auth.users.

create extension if not exists btree_gist with schema extensions;

-- Common columns are repeated in each table on purpose, so every table reads on its own.

-- 3.1 Profile and programme ---------------------------------------------------
create table public.profile (
  id           uuid primary key,
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  version      integer not null default 1,
  display_name text check (char_length(display_name) <= 80),
  height_cm    numeric(4,1) check (height_cm between 120 and 220),
  time_zone    text not null default 'Europe/Madrid',
  unique (user_id)
);

create table public.programme (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  version     integer not null default 1,
  starts_on   date not null,
  ends_on     date not null,
  baseline_on date,
  check (ends_on > starts_on),
  check (baseline_on is null or baseline_on between starts_on and ends_on)
);

-- 3.2 Treatment ---------------------------------------------------------------
create table public.prescription (
  id            uuid primary key,
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  version       integer not null default 1,
  medication    text not null check (char_length(medication) between 1 and 120),
  dose_mg       numeric(5,2) not null check (dose_mg > 0),
  interval_days smallint not null check (interval_days between 1 and 31),
  starts_on     date not null,
  ends_on       date,
  prescribed_by text check (char_length(prescribed_by) <= 120),
  notes         text check (char_length(notes) <= 2000),
  check (ends_on is null or ends_on >= starts_on),
  unique (id, user_id),
  exclude using gist (
    user_id with =,
    daterange(starts_on, coalesce(ends_on, 'infinity'::date), '[]') with &&
  )
);

create table public.planned_dose (
  id              uuid primary key,
  user_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  version         integer not null default 1,
  prescription_id uuid not null,
  planned_on      date not null,
  status          text not null default 'planned' check (status in ('planned', 'cancelled')),
  source          text not null check (source in ('manual', 'generated')),
  notes           text check (char_length(notes) <= 2000),
  unique (id, user_id),
  unique (user_id, prescription_id, planned_on),
  foreign key (prescription_id, user_id) references public.prescription (id, user_id) on delete no action
);

create table public.administration (
  id                 uuid primary key,
  user_id            uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  version            integer not null default 1,
  prescription_id    uuid not null,
  planned_dose_id    uuid unique,
  administered_at    timestamptz not null,
  administered_tz    text not null,
  dose_mg            numeric(5,2) not null check (dose_mg > 0),
  prescribed_dose_mg numeric(5,2) not null check (prescribed_dose_mg > 0),
  site               text not null check (site in ('abdomen', 'thigh', 'arm')),
  side               text not null check (side in ('left', 'right')),
  dose_note          text check (char_length(dose_note) <= 2000),
  notes              text check (char_length(notes) <= 2000),
  check (dose_mg = prescribed_dose_mg or dose_note is not null),
  foreign key (prescription_id, user_id) references public.prescription (id, user_id) on delete no action,
  foreign key (planned_dose_id, user_id) references public.planned_dose (id, user_id) on delete no action
);

-- 3.3 Body --------------------------------------------------------------------
create table public.device (
  id         uuid primary key,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version    integer not null default 1,
  name       text not null check (char_length(name) between 1 and 80),
  brand      text check (char_length(brand) <= 80),
  model      text check (char_length(model) <= 80),
  kind       text not null check (kind in ('gym_scale', 'home_scale', 'other')),
  active     boolean not null default true,
  unique (id, user_id)
);

create table public.body_reading (
  id            uuid primary key,
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  version       integer not null default 1,
  measured_at   timestamptz not null,
  device_id     uuid,
  weight_kg     numeric(5,2) not null check (weight_kg between 30 and 250),
  fat_pct       numeric(4,1) check (fat_pct between 3 and 70),
  muscle_kg     numeric(5,2) check (muscle_kg > 0),
  water_pct     numeric(4,1) check (water_pct between 20 and 80),
  visceral_fat  numeric(4,1) check (visceral_fat >= 0),
  method        text not null check (method in ('bia', 'weight_only')),
  is_repeat     boolean not null default false,
  is_historical boolean not null default false,
  notes         text check (char_length(notes) <= 2000),
  check (muscle_kg is null or muscle_kg <= weight_kg),
  check (method = 'weight_only' or device_id is not null),
  foreign key (device_id, user_id) references public.device (id, user_id) on delete no action
);

create table public.measurement_zone (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  version           integer not null default 1,
  name              text not null check (char_length(name) between 1 and 60),
  side              text not null default 'none' check (side in ('none', 'left', 'right')),
  view              text not null check (view in ('front', 'back')),
  tape_instructions text check (char_length(tape_instructions) <= 500),
  sort_order        smallint not null default 0,
  active            boolean not null default true,
  unique (id, user_id),
  unique (user_id, name, side)
);

create table public.measurement_session (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  version     integer not null default 1,
  measured_on date not null,
  notes       text check (char_length(notes) <= 2000),
  unique (id, user_id),
  unique (user_id, measured_on)
);

create table public.measurement_value (
  id            uuid primary key,
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  version       integer not null default 1,
  zone_id       uuid not null,
  session_id    uuid,
  measured_on   date not null,
  value_cm      numeric(5,1) not null check (value_cm between 10 and 200),
  is_historical boolean not null default false,
  unique (user_id, zone_id, measured_on),
  foreign key (zone_id, user_id) references public.measurement_zone (id, user_id) on delete no action,
  foreign key (session_id, user_id) references public.measurement_session (id, user_id) on delete no action
);

-- 3.4 Wellbeing diary ---------------------------------------------------------
create table public.diary_day (
  id              uuid primary key,
  user_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  version         integer not null default 1,
  local_date      date not null,
  overall         smallint check (overall between 1 and 5),
  mood            smallint check (mood between 1 and 5),
  energy          smallint check (energy between 1 and 5),
  sleep_h         numeric(3,1) check (sleep_h between 0 and 14 and sleep_h * 2 = trunc(sleep_h * 2)),
  sleep_quality   smallint check (sleep_quality between 1 and 5),
  appetite        smallint check (appetite between 1 and 5),
  appetite_change text check (appetite_change in ('less', 'same', 'more')),
  water_ml        integer check (water_ml between 0 and 8000),
  notes           text check (char_length(notes) <= 2000),
  unique (id, user_id),
  unique (user_id, local_date)
);

create table public.diary_section (
  id            uuid primary key,
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  version       integer not null default 1,
  day_id        uuid not null,
  section       text not null check (section in ('general', 'pain', 'bowel', 'digestive', 'appetite', 'energy', 'hydration', 'notes')),
  state         text not null check (state in ('as_usual', 'no_symptoms', 'recorded')),
  section_notes text check (char_length(section_notes) <= 2000),
  unique (day_id, section),
  check (state <> 'as_usual' or section in ('general', 'appetite', 'energy')),
  check (state <> 'no_symptoms' or section in ('pain', 'bowel', 'digestive')),
  -- Cascade is allowed here because every deleted row is captured by the history trigger.
  foreign key (day_id, user_id) references public.diary_day (id, user_id) on delete cascade
);

create table public.diary_symptom (
  id         uuid primary key,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version    integer not null default 1,
  day_id     uuid not null,
  category   text not null check (category in ('pain', 'bowel', 'digestive')),
  kind       text not null,
  kind_text  text check (char_length(kind_text) <= 120),
  intensity  smallint not null check (intensity between 0 and 3),
  unique (day_id, category, kind),
  check (
    (category = 'pain' and kind in ('headache', 'abdominal', 'injection_site', 'joint', 'other'))
    or (category = 'bowel' and kind in ('constipation', 'diarrhoea', 'other'))
    or (category = 'digestive' and kind in ('nausea', 'vomiting', 'reflux', 'bloating', 'other'))
  ),
  check (kind <> 'other' or kind_text is not null),
  foreign key (day_id, user_id) references public.diary_day (id, user_id) on delete cascade
);

-- Security template on every table (5.4). Profile, programme, device and
-- measurement_zone cannot be deleted by the user; they are archived instead.
select private.secure_user_table('public.profile', false);
select private.secure_user_table('public.programme', false);
select private.secure_user_table('public.prescription');
select private.secure_user_table('public.planned_dose');
select private.secure_user_table('public.administration');
select private.secure_user_table('public.device', false);
select private.secure_user_table('public.body_reading');
select private.secure_user_table('public.measurement_zone', false);
select private.secure_user_table('public.measurement_session');
select private.secure_user_table('public.measurement_value');
select private.secure_user_table('public.diary_day');
select private.secure_user_table('public.diary_section');
select private.secure_user_table('public.diary_symptom');
