-- 0025: superuser status, superuser management and emergency data reset.
--
-- Safe for an existing live database:
--  * Existing `set_superuser_status(uuid, boolean)` and
--    `reset_all_data_to_zero()` functions are kept as they are (not replaced),
--    so the live deployment keeps using its current superuser storage.
--  * `current_is_superuser(uuid)` reads the common existing storage places:
--    auth app metadata keys, a profiles flag column, a superusers table, and a
--    `superuser` row in user_roles. It does not assume one new flag.
--  * `current_user_is_superuser()` is the client-safe reader for the signed-in
--    account. `superuser_user_ids()` supports the admin user list.
--  * Missing functions are created for a fresh database and default to
--    auth.users.raw_app_meta_data.is_superuser.

create or replace function public.current_is_superuser(_user_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  meta jsonb;
  is_found boolean := false;
begin
  if _user_id is null then
    return false;
  end if;

  -- 1. Auth app metadata keys used by existing deployments.
  begin
    select u.raw_app_meta_data into meta from auth.users u where u.id = _user_id;
  exception
    when others then
      meta := null;
  end;

  if meta is not null then
    if coalesce(meta -> 'is_superuser', 'false'::jsonb) = 'true'::jsonb
       or coalesce(meta -> 'superuser', 'false'::jsonb) = 'true'::jsonb
       or coalesce(meta -> 'isSuperuser', 'false'::jsonb) = 'true'::jsonb
       or lower(coalesce(meta ->> 'role', '')) = 'superuser'
       or lower(coalesce(meta ->> 'user_role', '')) = 'superuser'
    then
      return true;
    end if;
  end if;

  -- 2. A flag column on public.profiles.
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'profiles'
       and column_name in ('is_superuser', 'superuser')
  ) then
    begin
      if exists (
        select 1 from information_schema.columns
         where table_schema = 'public' and table_name = 'profiles'
           and column_name = 'is_superuser'
      ) then
        execute 'select coalesce(is_superuser, false) from public.profiles where id = $1'
          into is_found using _user_id;
      else
        execute 'select coalesce(superuser, false) from public.profiles where id = $1'
          into is_found using _user_id;
      end if;
      if is_found then
        return true;
      end if;
    exception
      when others then
        is_found := false;
    end;
  end if;

  -- 3. A dedicated superuser table.
  if to_regclass('public.superusers') is not null then
    begin
      execute 'select exists(select 1 from public.superusers where user_id = $1)'
        into is_found using _user_id;
      if is_found then
        return true;
      end if;
    exception
      when others then
        is_found := false;
    end;
  end if;

  if to_regclass('public.user_superusers') is not null then
    begin
      execute 'select exists(select 1 from public.user_superusers where user_id = $1)'
        into is_found using _user_id;
      if is_found then
        return true;
      end if;
    exception
      when others then
        is_found := false;
    end;
  end if;

  -- 4. A superuser value in user_roles (only when the live enum allows it).
  begin
    execute 'select exists(select 1 from public.user_roles where user_id = $1 and role::text = ''superuser'')'
      into is_found using _user_id;
    if is_found then
      return true;
    end if;
  exception
    when others then
      is_found := false;
  end;

  return false;
end;
$$;

revoke all on function public.current_is_superuser(uuid) from public;
grant execute on function public.current_is_superuser(uuid) to authenticated, service_role;

create or replace function public.current_user_is_superuser()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.current_is_superuser(auth.uid());
$$;

revoke all on function public.current_user_is_superuser() from public;
grant execute on function public.current_user_is_superuser() to authenticated, service_role;

create or replace function public.superuser_user_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select u.id
    from auth.users u
   where public.current_is_superuser(u.id);
$$;

revoke all on function public.superuser_user_ids() from public;
grant execute on function public.superuser_user_ids() to authenticated;
grant execute on function public.superuser_user_ids() to service_role;

-- Keep the live functions when they already exist; create them on fresh DBs.
do $do$
begin
  if to_regprocedure('public.set_superuser_status(uuid, boolean)') is null then
    execute $fn$
      create function public.set_superuser_status(
        _target_user_id uuid,
        _status boolean
      )
      returns boolean
      language plpgsql
      security definer
      set search_path = public
      as $body$
      begin
        if auth.uid() is null or not public.current_is_superuser(auth.uid()) then
          raise exception 'Only superusers can change superuser status'
            using errcode = '42501';
        end if;

        if _target_user_id = auth.uid() and coalesce(_status, false) = false then
          raise exception 'You cannot remove your own superuser status'
            using errcode = '42501';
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

        return coalesce(_status, false);
      end;
      $body$;
    $fn$;
  end if;

  if to_regprocedure('public.reset_all_data_to_zero()') is null then
    execute $fn$
      create function public.reset_all_data_to_zero()
      returns void
      language plpgsql
      security definer
      set search_path = public
      as $body$
      declare
        targets text[] := array[
          'campaign_status_history',
          'team_task_updates',
          'lead_activities',
          'social_posts',
          'social_account_daily',
          'social_accounts',
          'channel_daily_metrics',
          'web_daily_metrics',
          'web_pages',
          'seo_keyword_history',
          'seo_keywords',
          'seo_search_daily',
          'seo_brand_terms',
          'seo_backlink_daily',
          'seo_backlinks',
          'seo_audit_issues',
          'seo_site_audits',
          'seo_sync_logs',
          'seo_locations',
          'content_items',
          'leads',
          'competitor_activities',
          'competitor_monthly',
          'competitors',
          'team_tasks',
          'team_monthly_kpis',
          'team_members',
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
      $body$;
    $fn$;
  end if;
end;
$do$;

do $grants$
begin
  if to_regprocedure('public.set_superuser_status(uuid, boolean)') is not null then
    execute 'revoke all on function public.set_superuser_status(uuid, boolean) from public';
    execute 'grant execute on function public.set_superuser_status(uuid, boolean) to authenticated, service_role';
  end if;
  if to_regprocedure('public.reset_all_data_to_zero()') is not null then
    execute 'revoke all on function public.reset_all_data_to_zero() from public';
    execute 'grant execute on function public.reset_all_data_to_zero() to authenticated, service_role';
  end if;
end;
$grants$;

notify pgrst, 'reload schema';
