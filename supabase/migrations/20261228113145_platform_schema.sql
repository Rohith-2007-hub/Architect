-- PlanMyHome: accounts, projects, plan versions, 3D models and private file storage.
-- Purely additive: creates new objects only.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- ---------------------------------------------------------------- tables

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null default '' check (char_length(full_name) <= 80),
  email text not null default '',
  avatar_path text check (avatar_path is null or split_part(avatar_path, '/', 1) = id::text),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  project_name text not null check (char_length(btrim(project_name)) between 1 and 80),
  project_type text not null default 'individual' check (project_type in ('individual')),
  plot_width_ft numeric(7, 2) check (plot_width_ft > 0 and plot_width_ft <= 1000),
  plot_length_ft numeric(7, 2) check (plot_length_ft > 0 and plot_length_ft <= 1000),
  plot_unit text not null default 'ft' check (plot_unit in ('ft', 'm', 'yd')),
  facing_direction text check (facing_direction in ('north', 'east', 'south', 'west')),
  floors text check (floors in ('G', 'G+1', 'G+2')),
  bhk smallint check (bhk between 1 and 20),
  project_status text not null default 'draft'
    check (project_status in ('draft', 'planned', 'generating', 'model_ready', 'model_failed')),
  latest_version integer not null default 0 check (latest_version >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);
create index projects_user_recent on public.projects (user_id, updated_at desc);

-- (project_id, user_id) points at the same pair in projects, so a row can never
-- belong to one person while hanging off another person's project.
create table public.floor_plans (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  user_id uuid not null default auth.uid(),
  version integer not null check (version > 0),
  plan_data jsonb not null
    check (jsonb_typeof(plan_data) = 'object' and octet_length(plan_data::text) <= 2000000),
  selected_option smallint not null default 0 check (selected_option between 0 and 9),
  selected_floor smallint not null default 0 check (selected_floor between 0 and 9),
  plan_image_path text check (plan_image_path is null or split_part(plan_image_path, '/', 1) = user_id::text),
  created_at timestamptz not null default now(),
  unique (project_id, version),
  foreign key (project_id, user_id) references public.projects (id, user_id) on delete cascade
);
create index floor_plans_owner on public.floor_plans (project_id, user_id);

create table public.generated_models (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  user_id uuid not null default auth.uid(),
  floor_plan_version integer,
  model_hash text not null check (model_hash ~ '^[a-f0-9]{16,64}$'),
  model_format text not null default 'glb' check (model_format in ('glb')),
  model_path text check (model_path is null or split_part(model_path, '/', 1) = user_id::text),
  preview_path text check (preview_path is null or split_part(preview_path, '/', 1) = user_id::text),
  generation_status text not null default 'generating' check (generation_status in ('generating', 'ready', 'failed')),
  error_message text check (char_length(error_message) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, model_hash),
  foreign key (project_id, user_id) references public.projects (id, user_id) on delete cascade
);
create index generated_models_owner on public.generated_models (project_id, user_id);
create index generated_models_user_hash on public.generated_models (user_id, model_hash);

-- One row per stored file: what it is, where it is and how big it is.
create table public.project_assets (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  user_id uuid not null default auth.uid(),
  asset_type text not null check (asset_type in ('plan_image', 'model_preview', 'model_file')),
  asset_path text not null check (split_part(asset_path, '/', 1) = user_id::text),
  mime_type text not null,
  size_bytes bigint not null check (size_bytes >= 0),
  created_at timestamptz not null default now(),
  unique (project_id, asset_path),
  foreign key (project_id, user_id) references public.projects (id, user_id) on delete cascade
);
create index project_assets_owner on public.project_assets (project_id, user_id);

-- ---------------------------------------------------------------- triggers

create function private.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger profiles_touch before update on public.profiles
  for each row execute function private.touch_updated_at();
create trigger projects_touch before update on public.projects
  for each row execute function private.touch_updated_at();
create trigger generated_models_touch before update on public.generated_models
  for each row execute function private.touch_updated_at();

-- Every new account gets its profile row; the email always mirrors the sign-in email.
create function private.sync_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into public.profiles (id, email, full_name)
    values (
      new.id,
      coalesce(new.email, ''),
      left(btrim(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', '')), 80)
    )
    on conflict (id) do nothing;
  else
    update public.profiles set email = coalesce(new.email, '') where id = new.id;
  end if;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.sync_profile();
create trigger on_auth_user_email_changed after update of email on auth.users
  for each row when (old.email is distinct from new.email) execute function private.sync_profile();

-- A ceiling per account, so one login cannot fill the database.
create function private.limit_projects() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext(new.user_id::text));
  if (select count(*) from public.projects where user_id = new.user_id) >= 100 then
    raise exception 'project limit reached' using errcode = 'P0001', hint = 'PROJECT_LIMIT';
  end if;
  return new;
end $$;

create trigger projects_limit before insert on public.projects
  for each row execute function private.limit_projects();

revoke all on all functions in schema private from public, anon, authenticated;

-- ---------------------------------------------------------------- saving a plan

-- Adds the next version of a plan and refreshes the project's summary in one step.
-- Runs with the caller's own rights, so row level security still decides everything.
-- Returns the new version and the image files of versions that were dropped.
create function public.save_floor_plan(
  p_project_id uuid,
  p_plan_data jsonb,
  p_summary jsonb,
  p_option smallint default 0,
  p_floor smallint default 0
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_version integer;
  v_dropped jsonb;
begin
  select latest_version + 1 into v_version
  from public.projects
  where id = p_project_id and user_id = (select auth.uid())
  for update;
  if v_version is null then
    raise exception 'project not found' using errcode = 'P0002';
  end if;

  insert into public.floor_plans (project_id, version, plan_data, selected_option, selected_floor)
  values (p_project_id, v_version, p_plan_data, p_option, p_floor);

  update public.projects set
    latest_version = v_version,
    plot_width_ft = (p_summary ->> 'plot_width_ft')::numeric,
    plot_length_ft = (p_summary ->> 'plot_length_ft')::numeric,
    plot_unit = p_summary ->> 'plot_unit',
    facing_direction = p_summary ->> 'facing_direction',
    floors = p_summary ->> 'floors',
    bhk = (p_summary ->> 'bhk')::smallint,
    project_status = 'planned'
  where id = p_project_id;

  with dropped as (
    delete from public.floor_plans
    where project_id = p_project_id and version <= v_version - 20
    returning plan_image_path
  )
  select coalesce(jsonb_agg(plan_image_path) filter (where plan_image_path is not null), '[]'::jsonb)
  into v_dropped from dropped;

  return jsonb_build_object('version', v_version, 'dropped_images', v_dropped);
end $$;

-- ---------------------------------------------------------------- access rules

alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.floor_plans enable row level security;
alter table public.generated_models enable row level security;
alter table public.project_assets enable row level security;

-- Start from nothing. Visitors who are not signed in get no table access at all.
revoke all on public.profiles, public.projects, public.floor_plans, public.generated_models, public.project_assets
  from public, anon, authenticated;
revoke all on function public.save_floor_plan(uuid, jsonb, jsonb, smallint, smallint) from public, anon;
grant execute on function public.save_floor_plan(uuid, jsonb, jsonb, smallint, smallint) to authenticated;

-- user_id is never writable: the database fills it from the verified login.
grant select on public.profiles, public.projects, public.floor_plans, public.generated_models, public.project_assets
  to authenticated;
grant update (full_name, avatar_path) on public.profiles to authenticated;
grant insert (project_name, project_type) on public.projects to authenticated;
grant update (project_name, plot_width_ft, plot_length_ft, plot_unit, facing_direction, floors, bhk,
  project_status, latest_version) on public.projects to authenticated;
grant delete on public.projects to authenticated;
grant insert (project_id, version, plan_data, selected_option, selected_floor) on public.floor_plans to authenticated;
grant update (selected_option, selected_floor, plan_image_path) on public.floor_plans to authenticated;
grant delete on public.floor_plans to authenticated;
grant insert (project_id, floor_plan_version, model_hash, model_format, generation_status) on public.generated_models to authenticated;
grant update (floor_plan_version, model_path, preview_path, generation_status, error_message) on public.generated_models to authenticated;
grant delete on public.generated_models to authenticated;
grant insert (project_id, asset_type, asset_path, mime_type, size_bytes) on public.project_assets to authenticated;
grant update (size_bytes, mime_type) on public.project_assets to authenticated;
grant delete on public.project_assets to authenticated;

create policy "own profile: read" on public.profiles for select to authenticated
  using (id = (select auth.uid()));
create policy "own profile: change" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "own projects: read" on public.projects for select to authenticated
  using (user_id = (select auth.uid()));
create policy "own projects: add" on public.projects for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy "own projects: change" on public.projects for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own projects: delete" on public.projects for delete to authenticated
  using (user_id = (select auth.uid()));

create policy "own plans: read" on public.floor_plans for select to authenticated
  using (user_id = (select auth.uid()));
create policy "own plans: add" on public.floor_plans for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy "own plans: change" on public.floor_plans for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own plans: delete" on public.floor_plans for delete to authenticated
  using (user_id = (select auth.uid()));

create policy "own models: read" on public.generated_models for select to authenticated
  using (user_id = (select auth.uid()));
create policy "own models: add" on public.generated_models for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy "own models: change" on public.generated_models for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own models: delete" on public.generated_models for delete to authenticated
  using (user_id = (select auth.uid()));

create policy "own assets: read" on public.project_assets for select to authenticated
  using (user_id = (select auth.uid()));
create policy "own assets: add" on public.project_assets for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy "own assets: change" on public.project_assets for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own assets: delete" on public.project_assets for delete to authenticated
  using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------- private file storage

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('avatars', 'avatars', false, 2097152, array['image/jpeg', 'image/png', 'image/webp']),
  ('project-files', 'project-files', false, 50331648, array['image/jpeg', 'image/png', 'model/gltf-binary']);

-- Paths start with the owner's id: avatars/<user>/..., project-files/<user>/<project>/...
create policy "own avatar: read" on storage.objects for select to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own avatar: add" on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own avatar: replace" on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own avatar: delete" on storage.objects for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy "own files: read" on storage.objects for select to authenticated
  using (bucket_id = 'project-files' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own files: add" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'project-files' and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists (select 1 from public.projects p where p.id::text = (storage.foldername(name))[2] and p.user_id = (select auth.uid()))
  );
create policy "own files: replace" on storage.objects for update to authenticated
  using (bucket_id = 'project-files' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (
    bucket_id = 'project-files' and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists (select 1 from public.projects p where p.id::text = (storage.foldername(name))[2] and p.user_id = (select auth.uid()))
  );
create policy "own files: delete" on storage.objects for delete to authenticated
  using (bucket_id = 'project-files' and (storage.foldername(name))[1] = (select auth.uid())::text);
