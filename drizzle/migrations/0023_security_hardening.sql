-- 0023: security hardening found by the workspace security review.
--
-- 1. Leads: a non-staff insert can no longer choose its own score (the old
--    guard only covered UPDATE OF score). Non-staff inserts are saved with
--    score 0; score changes stay staff-only.
-- 2. Team tasks: a non-staff member cannot persist status = 'Done' until a
--    manager approves the completion request.
-- 3. Sessions: ending a user's session now revokes their Supabase auth session
--    and refresh tokens. RLS read policies also require the JWT's session_id to
--    still exist in auth.sessions, so an old access token stops returning rows.
-- 4. Module access: social, competitor, web and reports reads now require the
--    caller's saved module access in addition to a role.
--
-- Safe to re-run: functions use create or replace, triggers and policies are
-- dropped before creation, and tables are checked with to_regclass.

-- Return-type guard: drop any older function with a different result type before
-- creating the new definition. Policies that depend on the old function are
-- saved here and recreated below against the new function.
do $guards$
declare
  f record;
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
  for f in
    select * from (values
      ('guard_lead_score_write()', 'trigger'),
      ('guard_task_completion()', 'trigger'),
      ('has_active_auth_session()', 'boolean'),
      ('user_has_module(text)', 'boolean')
    ) as v(sig, expected)
  loop
    fn_oid := to_regprocedure('public.' || f.sig);
    if fn_oid is not null
       and pg_get_function_result(fn_oid) <> f.expected then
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
      execute format('drop function public.%s', f.sig);
    end if;
  end loop;
end;
$guards$;

-- 1. Lead score on insert ------------------------------------------------------
create or replace function public.guard_lead_score_write()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  -- Service-role writes (connectors, server functions) carry no end-user JWT.
  if auth.uid() is null then
    return new;
  end if;

  if public.has_any_role(auth.uid(), array['admin', 'manager']::public.app_role[]) then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.score := 0;
    return new;
  end if;

  if new.score is distinct from old.score then
    raise exception 'Only administrators and managers can change a lead score'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_lead_score_write on public.leads;
create trigger guard_lead_score_write
  before insert or update of score on public.leads
  for each row execute function public.guard_lead_score_write();

-- 2. Task completion requires approval ----------------------------------------
create or replace function public.guard_task_completion()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if auth.uid() is null then
    return new;
  end if;

  if public.has_any_role(auth.uid(), array['admin', 'manager']::public.app_role[]) then
    return new;
  end if;

  if new.status = 'Done' and coalesce(new.approval_status, 'none') <> 'approved' then
    raise exception 'A manager must approve this task before it can be marked Done'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_task_completion on public.team_tasks;
create trigger guard_task_completion
  before insert or update on public.team_tasks
  for each row execute function public.guard_task_completion();

-- 3. Session validity and module access helpers --------------------------------
create or replace function public.has_active_auth_session()
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  sid text;
begin
  if auth.uid() is null then
    return false;
  end if;
  sid := nullif(auth.jwt() ->> 'session_id', '');
  -- Older projects without a session_id claim stay compatible.
  if sid is null then
    return true;
  end if;
  begin
    return exists (
      select 1
      from auth.sessions s
      where s.id::text = sid
        and s.user_id = auth.uid()
    );
  exception
    -- If the function owner cannot read auth.sessions, do not break every
    -- read: fall back to the heartbeat sign-out and the revoked refresh token.
    when insufficient_privilege or undefined_table then
      return true;
  end;
end;
$$;
revoke all on function public.has_active_auth_session() from public;
grant execute on function public.has_active_auth_session() to authenticated;

-- True when the caller is an admin, has no saved module restriction, or has
-- this module id in their admin-only app_metadata.modules list.
-- A missing auth user row is denied (coalesce to false), never treated as
-- "no restriction".
create or replace function public.user_has_module(_module text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    when auth.uid() is null then false
    when public.has_role(auth.uid(), 'admin'::public.app_role) then true
    else coalesce(
      (
        select case
          when u.raw_app_meta_data -> 'modules' is null then true
          when jsonb_typeof(u.raw_app_meta_data -> 'modules') <> 'array' then true
          else exists (
            select 1
            from jsonb_array_elements_text(u.raw_app_meta_data -> 'modules') v
            where v = _module
          )
        end
        from auth.users u
        where u.id = auth.uid()
      ),
      false
    )
  end;
$$;
revoke all on function public.user_has_module(text) from public;
grant execute on function public.user_has_module(text) to authenticated;

-- Corrected helpers from 0022 (has_role arguments were reversed) and session
-- termination that also revokes the auth session and refresh tokens.
create or replace function public.check_user_active_session(_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if auth.uid() <> _user_id and not public.has_role(auth.uid(), 'admin'::public.app_role) then
    raise exception 'Not allowed to check this session';
  end if;
  return exists (
    select 1
    from public.user_active_sessions s
    where s.user_id = _user_id
      and s.is_active = true
      and s.last_active_at > now() - interval '5 minutes'
  );
end;
$$;

create or replace function public.can_user_upload_excel()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and (
    public.has_role(auth.uid(), 'admin'::public.app_role)
    or exists (
      select 1
      from public.user_module_access a
      where a.user_id = auth.uid()
        and a.can_upload_excel = true
    )
  );
$$;

create or replace function public.admin_terminate_user_session(_target_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  ended integer;
begin
  if auth.uid() is null or not public.has_role(auth.uid(), 'admin'::public.app_role) then
    raise exception 'Only administrators can end sessions';
  end if;

  update public.user_active_sessions
     set is_active = false,
         last_active_at = now()
   where user_id = _target_user_id
     and is_active = true;
  get diagnostics ended = row_count;

  -- Revoke every server session and refresh token, so the already-issued
  -- access token fails has_active_auth_session() and cannot be refreshed.
  -- If the function owner lacks DELETE on the auth tables, keep the session
  -- row update above and report a warning instead of failing the call. In
  -- that case the heartbeat sign-out still takes effect on the next minute.
  begin
    delete from auth.refresh_tokens where user_id = _target_user_id::text;
  exception
    when insufficient_privilege then
      raise warning 'Could not revoke refresh tokens for %: function owner lacks DELETE on auth.refresh_tokens', _target_user_id;
    when undefined_table then
      raise warning 'auth.refresh_tokens is not available for %', _target_user_id;
  end;

  begin
    delete from auth.sessions where user_id = _target_user_id;
  exception
    when insufficient_privilege then
      raise warning 'Could not revoke auth sessions for %: function owner lacks DELETE on auth.sessions', _target_user_id;
    when undefined_table then
      raise warning 'auth.sessions is not available for %', _target_user_id;
  end;

  return ended;
end;
$$;

grant execute on function public.check_user_active_session(uuid) to authenticated;
grant execute on function public.can_user_upload_excel() to authenticated;
grant execute on function public.admin_terminate_user_session(uuid) to authenticated;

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

-- 4. Module-scoped and session-scoped read policies ---------------------------
do $$
declare
  pair record;
  policy_name text;
begin
  for pair in
    select * from (values
      ('social', 'social_accounts'),
      ('social', 'social_account_daily'),
      ('social', 'social_posts'),
      ('competitors', 'competitors'),
      ('competitors', 'competitor_monthly'),
      ('competitors', 'competitor_activities'),
      ('web', 'web_pages'),
      ('web', 'seo_keywords'),
      ('web', 'web_daily_metrics'),
      ('reports', 'reports')
    ) as v(module_id, table_name)
  loop
    if to_regclass(format('public.%I', pair.table_name)) is null then
      continue;
    end if;

    -- Replace every existing SELECT policy on these tables (names differ
    -- between deployments) with the module + active-session rule.
    for policy_name in
      select p.policyname
        from pg_policies p
       where p.schemaname = 'public'
         and p.tablename = pair.table_name
         and p.cmd = 'SELECT'
    loop
      execute format('drop policy %I on public.%I', policy_name, pair.table_name);
    end loop;

    execute format(
      'create policy "Module and active session can read" on public.%I '
      'for select to authenticated using ('
      'public.has_any_role(auth.uid(), array[''admin'',''manager'',''analyst'',''viewer'']::public.app_role[]) '
      'and public.has_active_auth_session() '
      'and public.user_has_module(%L))',
      pair.table_name,
      pair.module_id
    );
  end loop;
end $$;

notify pgrst, 'reload schema';
