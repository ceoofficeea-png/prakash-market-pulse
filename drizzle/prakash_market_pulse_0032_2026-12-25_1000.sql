-- prakash_market_pulse_0032_2026-12-25_1000.sql
-- Standalone copy of drizzle/migrations/0032_hide_superusers_from_non_superusers.sql

-- 0032: hide superuser accounts from non-superusers at the database layer.
--
-- * public.profiles: a non-superuser administrator sees and updates only
--   accounts that are not superusers. Superusers still see every profile;
--   every user still sees their own profile.
-- * public.user_roles: a non-superuser administrator sees only role rows of
--   accounts that are not superusers.
-- * Superuser helper functions can no longer be used by signed-in or anonymous
--   callers to list or probe superuser accounts.
-- * admin_set_user_role uses the same superuser detection as the app, so a
--   superuser stored only in auth metadata is protected too.

-- 1) Shared superuser check (user_roles + auth app metadata) ----------------
create or replace function public.is_superuser_account(_user_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  found boolean := false;
begin
  if _user_id is null then
    return false;
  end if;

  begin
    select exists (
      select 1 from public.user_roles
       where user_id = _user_id and role::text = 'superuser'
    ) into found;
    if found then
      return true;
    end if;
  exception when others then
    found := false;
  end;

  begin
    select exists (
      select 1 from auth.users u
       where u.id = _user_id
         and (
           lower(coalesce(u.raw_app_meta_data ->> 'is_superuser', '')) in ('true', 't', 'yes', '1')
           or lower(coalesce(u.raw_app_meta_data ->> 'superuser', '')) in ('true', 't', 'yes', '1')
         )
    ) into found;
    if found then
      return true;
    end if;
  exception when others then
    found := false;
  end;

  return false;
end;
$$;

revoke all on function public.is_superuser_account(uuid) from public;
revoke all on function public.is_superuser_account(uuid) from anon;
grant execute on function public.is_superuser_account(uuid) to authenticated, service_role;

-- 2) Internal detection helper (the full live-storage scan) ------------------
create or replace function public.superuser_detect(_user_id uuid)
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

  -- 4. A superuser value in user_roles.
  if public.is_superuser_account(_user_id) then
    return true;
  end if;

  return false;
end;
$$;

revoke all on function public.superuser_detect(uuid) from public;
revoke all on function public.superuser_detect(uuid) from anon;
revoke all on function public.superuser_detect(uuid) from authenticated;

-- 3) current_is_superuser: a caller may check only itself unless it is a
--    superuser. Service-role calls (auth.uid() is null) are not restricted.
create or replace function public.current_is_superuser(_user_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if _user_id is null then
    return false;
  end if;

  if auth.uid() is not null
     and _user_id <> auth.uid()
     and not public.superuser_detect(auth.uid()) then
    return false;
  end if;

  return public.superuser_detect(_user_id);
end;
$$;

revoke all on function public.current_is_superuser(uuid) from public;
revoke all on function public.current_is_superuser(uuid) from anon;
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
revoke all on function public.current_user_is_superuser() from anon;
grant execute on function public.current_user_is_superuser() to authenticated, service_role;

-- 4) superuser_user_ids: service role only (the application server uses it).
do $$
begin
  if to_regprocedure('public.superuser_user_ids()') is not null then
    execute 'revoke all on function public.superuser_user_ids() from public';
    execute 'revoke all on function public.superuser_user_ids() from anon';
    execute 'revoke all on function public.superuser_user_ids() from authenticated';
    execute 'grant execute on function public.superuser_user_ids() to service_role';
  end if;
end;
$$;

-- 5) profiles: hide superuser rows from non-superuser administrators ---------
drop policy if exists "Users view own profile, admins view all" on public.profiles;
create policy "Users view own profile, admins view all" on public.profiles
  for select to authenticated
  using (
    auth.uid() = id
    or (
      public.has_role(auth.uid(), 'admin')
      and (
        public.is_superuser_account(auth.uid())
        or not public.is_superuser_account(id)
      )
    )
  );

drop policy if exists "Signed-in users can view profiles" on public.profiles;

drop policy if exists "Admins update any profile" on public.profiles;
create policy "Admins update any profile" on public.profiles
  for update to authenticated
  using (
    public.has_role(auth.uid(), 'admin')
    and (
      public.is_superuser_account(auth.uid())
      or not public.is_superuser_account(id)
    )
  )
  with check (
    public.has_role(auth.uid(), 'admin')
    and (
      public.is_superuser_account(auth.uid())
      or not public.is_superuser_account(id)
    )
  );

drop policy if exists "Users update own profile" on public.profiles;
create policy "Users update own profile" on public.profiles
  for update to authenticated
  using (
    auth.uid() = id
    and (public.is_superuser_account(auth.uid()) or not public.is_superuser_account(id))
  )
  with check (
    auth.uid() = id
    and (public.is_superuser_account(auth.uid()) or not public.is_superuser_account(id))
  );

-- 6) user_roles: hide superuser role rows from non-superuser administrators --
drop policy if exists "Users view own roles, admins view all" on public.user_roles;
create policy "Users view own roles, admins view all" on public.user_roles
  for select to authenticated
  using (
    auth.uid() = user_id
    or (
      public.has_role(auth.uid(), 'admin')
      and (
        public.is_superuser_account(auth.uid())
        or not public.is_superuser_account(user_id)
      )
    )
  );

-- 7) admin_set_user_role: protect superusers stored in user_roles or metadata -
create or replace function public.admin_set_user_role(_user_id uuid, _role public.app_role)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  target_is_superuser boolean := false;
  caller_is_superuser boolean := false;
begin
  if auth.uid() is null or not public.has_role(auth.uid(), 'admin') then
    raise exception 'Only administrators can change roles' using errcode = '42501';
  end if;

  if _user_id is null then
    raise exception 'A user id is required' using errcode = '22004';
  end if;

  if not exists (select 1 from auth.users where id = _user_id) then
    raise exception 'Unknown user %', _user_id using errcode = '23503';
  end if;

  select public.is_superuser_account(_user_id) into target_is_superuser;
  select public.superuser_detect(auth.uid()) into caller_is_superuser;

  -- Only superusers may grant or revoke the superuser role, or touch a
  -- superuser account's role at all.
  if _role::text = 'superuser' or target_is_superuser then
    if not caller_is_superuser then
      raise exception 'Only superusers can change a superuser role' using errcode = '42501';
    end if;
  end if;

  -- Never leave the workspace without a superuser.
  if target_is_superuser and _role::text <> 'superuser' then
    if not exists (
      select 1 from public.user_roles where role::text = 'superuser' and user_id <> _user_id
    ) then
      raise exception 'The last superuser cannot be demoted' using errcode = '42501';
    end if;
  end if;

  -- Never leave the workspace without an administrator.
  if _role <> 'admin'
     and exists (select 1 from public.user_roles where user_id = _user_id and role = 'admin')
     and not exists (select 1 from public.user_roles where role = 'admin' and user_id <> _user_id) then
    raise exception 'The last administrator cannot be demoted' using errcode = '42501';
  end if;

  delete from public.user_roles where user_id = _user_id;
  insert into public.user_roles (user_id, role) values (_user_id, _role)
  on conflict (user_id, role) do nothing;
end;
$$;

revoke all on function public.admin_set_user_role(uuid, public.app_role) from public;
revoke all on function public.admin_set_user_role(uuid, public.app_role) from anon;
grant execute on function public.admin_set_user_role(uuid, public.app_role) to authenticated, service_role;

notify pgrst, 'reload schema';
