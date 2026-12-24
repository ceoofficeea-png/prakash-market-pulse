-- 0026: full workbook data store, superuser role and safe reset.
--
-- * Adds the `superuser` value to app_role and makes every RLS role check
--   treat it as administrator level.
-- * Keeps existing superuser storage working: current_is_superuser already
--   reads auth metadata, profile flags, superuser tables and user_roles.
-- * Bootstraps the existing administrator account as superuser only when no
--   superuser exists yet, so the first sign-in can see the Superuser group.
-- * Replaces reset_all_data_to_zero() with a TRUNCATE implementation (the
--   old DELETE version fails under safe-update with "DELETE requires a WHERE
--   clause").
-- * Adds workbook_imports / workbook_import_rows so every workbook sheet and
--   row is stored in the portal, including aggregate and summary sheets.

-- 1) Superuser role value ----------------------------------------------------
alter type public.app_role add value if not exists 'superuser';

-- Superuser passes every admin role check, including RLS policies.
create or replace function public.has_role(_user_id uuid, _role public.app_role)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.user_roles
    where user_id = _user_id
      and (
        role = _role
        or (role::text = 'superuser' and _role::text = 'admin')
      )
  )
$$;

create or replace function public.has_any_role(_user_id uuid, _roles public.app_role[])
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.user_roles
    where user_id = _user_id
      and (
        role = any(_roles)
        or (role::text = 'superuser' and 'admin' = any(_roles::text[]))
      )
  )
$$;

-- Bootstrap: if no account is superuser yet, promote the existing admins to
-- the superuser group. This makes the current admin account visible as a
-- superuser with reset access.
do $do$
begin
  if not exists (select 1 from auth.users u where public.current_is_superuser(u.id)) then
    begin
      execute $sql$
        insert into public.user_roles (user_id, role)
        select distinct ur.user_id, 'superuser'::public.app_role
          from public.user_roles ur
         where ur.role::text = 'admin'
        on conflict (user_id, role) do nothing
      $sql$;
    exception when others then
      null;
    end;
  end if;
end;
$do$;

-- Drop an older set_superuser_status with a different result type before
-- replacing it. Policies that depend on the old function are saved here and
-- recreated below against the new function.
do $guards$
declare
  fn_oid oid;
  pol record;
begin
  drop table if exists _recreated_policies;
  create temp table _recreated_policies (
    schema_name text not null,
    table_name text not null,
    policy_name text not null,
    permissive text not null,
    cmd text not null,
    roles text not null,
    using_expr text,
    check_expr text
  );
  fn_oid := to_regprocedure('public.set_superuser_status(uuid, boolean)');
  if fn_oid is not null and pg_get_function_result(fn_oid) <> 'boolean' then
    for pol in
      select n.nspname as schema_name,
             c.relname as table_name,
             p.polname as policy_name,
             case when p.polpermissive then 'PERMISSIVE' else 'RESTRICTIVE' end as permissive,
             case p.polcmd
               when 'r' then 'SELECT'
               when 'a' then 'INSERT'
               when 'w' then 'UPDATE'
               when 'd' then 'DELETE'
               else 'ALL'
             end as cmd,
             array_to_string(array(
               select case when r = 0 then 'public'
                           else quote_ident(pg_get_userbyid(r)::text) end
                 from unnest(p.polroles) r
             ), ', ') as roles,
             pg_get_expr(p.polqual, p.polrelid) as using_expr,
             pg_get_expr(p.polwithcheck, p.polrelid) as check_expr
        from pg_policy p
        join pg_class c on c.oid = p.polrelid
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and exists (
           select 1
             from pg_depend d
            where d.classid = 'pg_policy'::regclass
              and d.objid = p.oid
              and d.refclassid = 'pg_proc'::regclass
              and d.refobjid = fn_oid
         )
    loop
      insert into _recreated_policies
        (schema_name, table_name, policy_name, permissive, cmd, roles, using_expr, check_expr)
      values
        (pol.schema_name, pol.table_name, pol.policy_name, pol.permissive, pol.cmd,
         pol.roles, pol.using_expr, pol.check_expr);
      execute format('drop policy %I on %I.%I', pol.policy_name, pol.schema_name, pol.table_name);
    end loop;
    execute 'drop function public.set_superuser_status(uuid, boolean)';
  end if;
end;
$guards$;

-- 2) Superuser setter: sync user_roles (superuser group) and auth metadata,
-- and any existing profile flag column, while preserving live storage.
create or replace function public.set_superuser_status(
  _target_user_id uuid,
  _status boolean
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  has_profile_flag boolean := false;
begin
  if auth.uid() is null or not public.current_is_superuser(auth.uid()) then
    raise exception 'Only superusers can change superuser status'
      using errcode = '42501';
  end if;

  if _target_user_id = auth.uid() and coalesce(_status, false) = false then
    raise exception 'You cannot remove your own superuser status'
      using errcode = '42501';
  end if;

  if coalesce(_status, false) then
    insert into public.user_roles (user_id, role)
    values (_target_user_id, 'superuser'::public.app_role)
    on conflict (user_id, role) do nothing;
  else
    delete from public.user_roles
     where user_id = _target_user_id and role::text = 'superuser';
  end if;

  update auth.users
     set raw_app_meta_data = jsonb_set(
           coalesce(raw_app_meta_data, '{}'::jsonb),
           '{is_superuser}',
           to_jsonb(coalesce(_status, false)),
           true
         ),
         updated_at = now()
   where id = _target_user_id;

  if not found then
    raise exception 'User not found';
  end if;

  -- Sync live profile flag storages when they exist.
  begin
    select exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'profiles'
         and column_name = 'is_superuser'
    ) into has_profile_flag;
    if has_profile_flag then
      execute 'update public.profiles set is_superuser = $1 where id = $2'
        using coalesce(_status, false), _target_user_id;
    end if;
  exception when others then
    null;
  end;

  if to_regclass('public.superusers') is not null then
    begin
      if coalesce(_status, false) then
        execute 'insert into public.superusers (user_id) values ($1) on conflict do nothing'
          using _target_user_id;
      else
        execute 'delete from public.superusers where user_id = $1' using _target_user_id;
      end if;
    exception when others then
      null;
    end;
  end if;

  return coalesce(_status, false);
end;
$$;

-- 3) Workbook data store -----------------------------------------------------
create table if not exists public.workbook_imports (
  id bigint generated by default as identity primary key,
  file_name text not null default 'workbook',
  imported_by uuid references auth.users(id) on delete set null,
  imported_at timestamptz not null default now(),
  sheet_count int not null default 0,
  row_count int not null default 0,
  summary jsonb not null default '{}'::jsonb
);

create table if not exists public.workbook_import_rows (
  id bigint generated by default as identity primary key,
  import_id bigint not null references public.workbook_imports(id) on delete cascade,
  sheet_name text not null,
  provider text not null default 'workbook',
  dataset text not null default 'raw',
  row_index int not null default 0,
  row_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists workbook_import_rows_sheet_idx
  on public.workbook_import_rows (sheet_name);
create index if not exists workbook_import_rows_import_idx
  on public.workbook_import_rows (import_id);
create index if not exists workbook_import_rows_provider_idx
  on public.workbook_import_rows (provider, dataset);

grant select on public.workbook_imports to authenticated;
grant select on public.workbook_import_rows to authenticated;
grant all on public.workbook_imports to service_role;
grant all on public.workbook_import_rows to service_role;

alter table public.workbook_imports enable row level security;
alter table public.workbook_import_rows enable row level security;

drop policy if exists "Team members with a role can read" on public.workbook_imports;
create policy "Team members with a role can read" on public.workbook_imports
  for select to authenticated
  using (public.has_any_role(auth.uid(), array['admin','manager','analyst','viewer']::public.app_role[]));

drop policy if exists "Team members with a role can read" on public.workbook_import_rows;
create policy "Team members with a role can read" on public.workbook_import_rows
  for select to authenticated
  using (public.has_any_role(auth.uid(), array['admin','manager','analyst','viewer']::public.app_role[]));

-- 4) Safe reset: TRUNCATE instead of DELETE --------------------------------
drop function if exists public.reset_all_data_to_zero();
create or replace function public.reset_all_data_to_zero()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  targets text[] := array[
    'workbook_import_rows',
    'workbook_imports',
    'campaign_status_history',
    'team_task_updates',
    'team_tasks',
    'team_monthly_kpis',
    'team_members',
    'lead_activities',
    'leads',
    'social_posts',
    'social_account_daily',
    'social_accounts',
    'channel_daily_metrics',
    'web_daily_metrics',
    'web_pages',
    'expenses',
    'expense_monthly',
    'seo_keyword_history',
    'seo_keywords',
    'seo_search_daily',
    'seo_workbook_metrics',
    'seo_brand_terms',
    'seo_backlink_daily',
    'seo_backlinks',
    'seo_audit_issues',
    'seo_site_audits',
    'seo_sync_logs',
    'seo_locations',
    'content_items',
    'competitor_activities',
    'competitor_monthly',
    'competitors',
    'ai_insights',
    'reports',
    'campaigns'
  ];
  existing text[] := array[]::text[];
  item text;
begin
  if auth.uid() is null or not public.current_is_superuser(auth.uid()) then
    raise exception 'Only superusers can reset all data'
      using errcode = '42501';
  end if;

  foreach item in array targets loop
    if to_regclass(format('public.%I', item)) is not null then
      existing := array_append(existing, format('public.%I', item));
    end if;
  end loop;

  if array_length(existing, 1) is not null then
    execute 'truncate table ' || array_to_string(existing, ', ') || ' restart identity cascade';
  end if;
end;
$$;

revoke all on function public.reset_all_data_to_zero() from public;
grant execute on function public.reset_all_data_to_zero() to authenticated, service_role;
revoke all on function public.set_superuser_status(uuid, boolean) from public;
grant execute on function public.set_superuser_status(uuid, boolean) to authenticated, service_role;

-- Recreate the policies that were dropped with an old function, now bound to
-- the new function definition.
do $policies$
declare
  pol record;
begin
  if to_regclass('_recreated_policies') is not null then
    for pol in select * from _recreated_policies loop
      execute format(
        'create policy %I on %I.%I as %s for %s to %s%s%s',
        pol.policy_name,
        pol.schema_name,
        pol.table_name,
        pol.permissive,
        pol.cmd,
        pol.roles,
        case when pol.using_expr is not null
             then ' using (' || pol.using_expr || ')' else '' end,
        case when pol.check_expr is not null
             then ' with check (' || pol.check_expr || ')' else '' end
      );
    end loop;
    drop table _recreated_policies;
  end if;
end;
$policies$;

notify pgrst, 'reload schema';
