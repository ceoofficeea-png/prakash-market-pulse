-- 0033: Full workbook import and security fixes.
--
-- One comprehensive, idempotent migration. Apply after 0032.
-- It does not run itself against the live database.
--
-- Contents:
--   A. Module-level SELECT RLS (with has_module_access compatibility helper)
--   B. Fail-closed active-session validation + restrictive session policy
--   C. Task approval trigger hardening
--   D. Explicit hardcoded reset_all_data_to_zero()
--   E. Duplicate session function cleanup (canonical uuid signatures kept)
--   F. monthly_master_metrics (27 fields) and workbook_metric_rows
--   G. social_account_daily unique key includes data_source
--
-- Safe to re-run: tables use IF NOT EXISTS, functions use CREATE OR REPLACE,
-- triggers and policies are dropped before creation.

-- B. Fail-closed active-session validation -----------------------------------
-- Missing session_id or a failed session lookup denies access. Service-role
-- operations do not need this function (they bypass RLS and carry no JWT).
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
  if sid is null then
    return false;
  end if;
  begin
    return exists (
      select 1
      from auth.sessions s
      where s.id::text = sid
        and s.user_id = auth.uid()
    );
  exception
    when others then
      return false;
  end;
end;
$$;
revoke all on function public.has_active_auth_session() from public;
revoke all on function public.has_active_auth_session() from anon;
grant execute on function public.has_active_auth_session() to authenticated, service_role;


-- A. Compatibility helper -----------------------------------------------------
-- The original requirement names has_module_access(). It reuses the existing
-- authoritative logic in user_has_module() and adds the active-session gate.
create or replace function public.has_module_access(_module text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.has_active_auth_session()
    and (
      public.current_is_superuser(auth.uid())
      or public.user_has_module(_module)
    );
$$;
revoke all on function public.has_module_access(text) from public;
revoke all on function public.has_module_access(text) from anon;
grant execute on function public.has_module_access(text) to authenticated, service_role;


-- A (continued). Module-scoped SELECT policies for all workbook modules --------
do $$
declare
  pair record;
  policy_name text;
  module_tables text[] := array[
    'social_accounts','social_account_daily','social_posts',
    'competitors','competitor_monthly','competitor_activities',
    'web_pages','web_daily_metrics','seo_keywords','seo_keyword_history',
    'seo_search_daily','seo_workbook_metrics','seo_locations','seo_site_audits',
    'seo_audit_issues','seo_backlinks','seo_backlink_daily','seo_brand_terms'
  ];
begin
  for pair in
    select t as table_name,
           case
             when t in ('social_accounts','social_account_daily','social_posts') then 'social'
             when t in ('competitors','competitor_monthly','competitor_activities') then 'competitors'
             else 'web'
           end as module_id
    from unnest(module_tables) as t
  loop
    if to_regclass(format('public.%I', pair.table_name)) is null then
      continue;
    end if;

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
      'and public.has_module_access(%L))',
      pair.table_name,
      pair.module_id
    );
  end loop;
end $$;

-- B (continued). Restrictive active-session requirement on sensitive tables ---
do $$
declare
  t text;
  sensitive text[] := array[
    'leads','lead_activities','reports','expenses','expense_monthly',
    'team_members','team_tasks','team_task_updates','team_monthly_kpis',
    'api_connections','api_credentials','campaigns','channel_daily_metrics',
    'content_items','ai_insights','workbook_imports','workbook_import_rows',
    'monthly_master_metrics','workbook_metric_rows',
    'social_accounts','social_account_daily','social_posts',
    'competitors','competitor_monthly','competitor_activities',
    'web_pages','web_daily_metrics','seo_keywords','seo_keyword_history',
    'seo_search_daily','seo_workbook_metrics','seo_locations','seo_site_audits',
    'seo_audit_issues','seo_backlinks','seo_backlink_daily','seo_brand_terms'
  ];
begin
  foreach t in array sensitive loop
    if to_regclass(format('public.%I', t)) is null then
      continue;
    end if;
    execute format('drop policy if exists "Active session required" on public.%I', t);
    execute format(
      'create policy "Active session required" on public.%I as restrictive '
      'for select to authenticated using (public.has_active_auth_session())',
      t
    );
  end loop;
end $$;

-- C. Task approval triggers ---------------------------------------------------
-- Non-managers cannot approve their own tasks, directly set Done, or change
-- approval fields. A direct manager may decide (approval_by = caller) through
-- the existing direct-manager RLS policy. Server functions use the service
-- role and bypass these triggers' auth.uid() checks, while still writing the
-- required status / approval_status values.
create or replace function public.guard_task_self_update()
returns trigger
language plpgsql
security invoker
set search_path to 'public'
as $function$
declare
  is_direct_manager boolean := false;
begin
  if auth.uid() is null then
    return new;
  end if;

  if public.has_any_role(auth.uid(), array['admin','manager']::public.app_role[]) then
    return new;
  end if;

  select exists (
    select 1
      from public.team_members m
      join public.team_members me on me.id = m.manager_id
     where m.id = old.member_id
       and me.user_id = auth.uid()
  ) into is_direct_manager;

  if new.member_id <> old.member_id
     or new.title is distinct from old.title
     or new.priority is distinct from old.priority
     or new.due_date is distinct from old.due_date
     or new.campaign_id is distinct from old.campaign_id
     or new.hours_logged is distinct from old.hours_logged then
    raise exception 'You can only change the progress of your own tasks'
      using errcode = '42501';
  end if;

  -- Only an authorized manager or administrator can approve completion.
  if is_direct_manager then
    new.updated_by := auth.uid();
    new.updated_at := now();
    return new;
  end if;

  if new.status = 'Done' and old.status is distinct from 'Done' then
    raise exception 'A manager must approve this task before it can be marked Done'
      using errcode = '42501';
  end if;

  if new.approval_status is distinct from old.approval_status
     or new.approval_by is distinct from old.approval_by
     or new.approval_at is distinct from old.approval_at
     or new.approval_note is distinct from old.approval_note then
    if not (new.approval_status = 'pending' and new.status = 'In Progress')
       or new.approval_by is not null
       or new.approval_at is not null then
      raise exception 'Only an authorized manager or administrator can approve a task'
        using errcode = '42501';
    end if;
  end if;

  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end;
$function$;

drop trigger if exists guard_task_self_update on public.team_tasks;
create trigger guard_task_self_update
  before update on public.team_tasks
  for each row execute function public.guard_task_self_update();

create or replace function public.guard_task_completion()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  is_direct_manager boolean := false;
begin
  if auth.uid() is null then
    return new;
  end if;

  if public.has_any_role(auth.uid(), array['admin','manager']::public.app_role[]) then
    return new;
  end if;

  if new.status = 'Done' then
    if coalesce(new.approval_status, 'none') <> 'approved' then
      raise exception 'A manager must approve this task before it can be marked Done'
        using errcode = '42501';
    end if;
    -- Approval must come from someone else, or from the task's direct manager.
    select exists (
      select 1
        from public.team_members m
        join public.team_members me on me.id = m.manager_id
       where m.id = new.member_id
         and me.user_id = auth.uid()
    ) into is_direct_manager;
    if new.approval_by is null
       or (new.approval_by = auth.uid() and not is_direct_manager) then
      raise exception 'You cannot approve your own task completion'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists guard_task_completion on public.team_tasks;
create trigger guard_task_completion
  before insert or update on public.team_tasks
  for each row execute function public.guard_task_completion();

-- C (continued). Preserve the verified lead score trigger ---------------------
-- The 0023 definition already rejects non-staff inserts/modifications; keep it
-- in place (recreated identically so a database with the trigger missing is
-- repaired by this migration).
create or replace function public.guard_lead_score_write()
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

-- E. Duplicate session functions ---------------------------------------------
-- Keep only the canonical single-argument uuid signatures.
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure::text as sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('heartbeat_user_session', 'deactivate_user_session')
       and pg_get_function_identity_arguments(p.oid) <> 'uuid'
  loop
    execute format('drop function %s', r.sig);
  end loop;
end $$;

create or replace function public.heartbeat_user_session(_session_token uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return false;
  end if;
  update public.user_active_sessions
     set last_active_at = now()
   where session_token = _session_token
     and user_id = auth.uid()
     and is_active = true;
  return found;
end;
$$;

create or replace function public.deactivate_user_session(_session_token uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return false;
  end if;
  update public.user_active_sessions
     set is_active = false,
         last_active_at = now()
   where session_token = _session_token
     and user_id = auth.uid()
     and is_active = true;
  return found;
end;
$$;

revoke all on function public.heartbeat_user_session(uuid) from public;
revoke all on function public.heartbeat_user_session(uuid) from anon;
grant execute on function public.heartbeat_user_session(uuid) to authenticated, service_role;
revoke all on function public.deactivate_user_session(uuid) from public;
revoke all on function public.deactivate_user_session(uuid) from anon;
grant execute on function public.deactivate_user_session(uuid) to authenticated, service_role;

-- F. Workbook structured tables ----------------------------------------------
-- Monthly master: all 27 fields. reporting_year/month may be null when the
-- source workbook does not establish a year; the original month name is kept.
create table if not exists public.monthly_master_metrics (
  id bigint generated by default as identity primary key,
  month date,
  reporting_year int,
  month_number int not null,
  month_name text not null,
  google_spend_aed numeric(14,2) not null default 0,
  meta_spend_aed numeric(14,2) not null default 0,
  boost_inr numeric(14,2) not null default 0,
  boost_aed numeric(14,2) not null default 0,
  paid_spend_aed numeric(14,2) not null default 0,
  total_publications int not null default 0,
  google_impressions bigint not null default 0,
  meta_impressions bigint not null default 0,
  google_clicks bigint not null default 0,
  meta_link_clicks bigint not null default 0,
  fb_views bigint not null default 0,
  ig_views bigint not null default 0,
  yt_views bigint not null default 0,
  fb_follows int not null default 0,
  ig_follows int not null default 0,
  fb_posts int not null default 0,
  ig_posts int not null default 0,
  ig_stories int not null default 0,
  yt_uploads int not null default 0,
  linkedin_posts int not null default 0,
  seo_clicks bigint not null default 0,
  seo_impressions bigint not null default 0,
  wa_campaigns int not null default 0,
  wa_targeted int not null default 0,
  wa_delivered int not null default 0,
  wa_read int not null default 0,
  data_source text not null default 'excel',
  imported_at timestamptz not null default now(),
  constraint monthly_master_metrics_month_number_check check (month_number between 1 and 12)
);

create unique index if not exists monthly_master_metrics_key
  on public.monthly_master_metrics (coalesce(reporting_year, 0), month_number, data_source);
create index if not exists monthly_master_metrics_month_idx
  on public.monthly_master_metrics (month);
create index if not exists monthly_master_metrics_year_idx
  on public.monthly_master_metrics (reporting_year, month_number);

grant select, insert, update, delete on public.monthly_master_metrics to authenticated;
grant all on public.monthly_master_metrics to service_role;
grant all on sequence public.monthly_master_metrics_id_seq to service_role;

alter table public.monthly_master_metrics enable row level security;

drop policy if exists "Module and active session can read" on public.monthly_master_metrics;
create policy "Module and active session can read" on public.monthly_master_metrics
  for select to authenticated
  using (
    public.has_any_role(auth.uid(), array['admin','manager','analyst','viewer']::public.app_role[])
    and public.has_active_auth_session()
    and (public.has_module_access('expenses') or public.has_module_access('overview'))
  );

drop policy if exists "Editors write monthly master" on public.monthly_master_metrics;
create policy "Editors write monthly master" on public.monthly_master_metrics
  for insert to authenticated
  with check (public.has_any_role(auth.uid(), array['admin','manager','analyst']::public.app_role[]));

drop policy if exists "Editors update monthly master" on public.monthly_master_metrics;
create policy "Editors update monthly master" on public.monthly_master_metrics
  for update to authenticated
  using (public.has_any_role(auth.uid(), array['admin','manager','analyst']::public.app_role[]))
  with check (public.has_any_role(auth.uid(), array['admin','manager','analyst']::public.app_role[]));

drop policy if exists "Managers delete monthly master" on public.monthly_master_metrics;
create policy "Managers delete monthly master" on public.monthly_master_metrics
  for delete to authenticated
  using (public.has_any_role(auth.uid(), array['admin','manager']::public.app_role[]));

-- Normalised per-sheet rows: one row per source row, with dimensions and
-- metrics separated so arbitrary workbook columns remain queryable.
create table if not exists public.workbook_metric_rows (
  id bigint generated by default as identity primary key,
  sheet_name text not null,
  module text not null default 'reports',
  period_month date,
  reporting_year int,
  row_key text not null,
  dimensions jsonb not null default '{}'::jsonb,
  metrics jsonb not null default '{}'::jsonb,
  source_row jsonb,
  data_source text not null default 'excel',
  import_id bigint references public.workbook_imports(id) on delete set null,
  imported_at timestamptz not null default now()
);

create unique index if not exists workbook_metric_rows_key
  on public.workbook_metric_rows (sheet_name, row_key, data_source);
create index if not exists workbook_metric_rows_sheet_idx
  on public.workbook_metric_rows (sheet_name, module);
create index if not exists workbook_metric_rows_period_idx
  on public.workbook_metric_rows (period_month);

grant select, insert, update, delete on public.workbook_metric_rows to authenticated;
grant all on public.workbook_metric_rows to service_role;
grant all on sequence public.workbook_metric_rows_id_seq to service_role;

alter table public.workbook_metric_rows enable row level security;

drop policy if exists "Module and active session can read" on public.workbook_metric_rows;
create policy "Module and active session can read" on public.workbook_metric_rows
  for select to authenticated
  using (
    public.has_any_role(auth.uid(), array['admin','manager','analyst','viewer']::public.app_role[])
    and public.has_active_auth_session()
    and public.has_module_access(module)
  );

drop policy if exists "Editors write workbook metrics" on public.workbook_metric_rows;
create policy "Editors write workbook metrics" on public.workbook_metric_rows
  for insert to authenticated
  with check (public.has_any_role(auth.uid(), array['admin','manager','analyst']::public.app_role[]));

drop policy if exists "Editors update workbook metrics" on public.workbook_metric_rows;
create policy "Editors update workbook metrics" on public.workbook_metric_rows
  for update to authenticated
  using (public.has_any_role(auth.uid(), array['admin','manager','analyst']::public.app_role[]))
  with check (public.has_any_role(auth.uid(), array['admin','manager','analyst']::public.app_role[]));

drop policy if exists "Managers delete workbook metrics" on public.workbook_metric_rows;
create policy "Managers delete workbook metrics" on public.workbook_metric_rows
  for delete to authenticated
  using (public.has_any_role(auth.uid(), array['admin','manager']::public.app_role[]));

-- G. Distinguish Excel and API social rows ------------------------------------
-- Replaces the old (account_id, date) unique key so workbook follower rows
-- cannot collide with API-sourced metrics for the same date.
drop index if exists public.social_account_daily_key;
create unique index if not exists social_account_daily_source_key
  on public.social_account_daily (account_id, date, data_source);

-- D. Reset function: explicit hardcoded TRUNCATE statements -------------------
-- No dynamic SQL and no table names read from catalogs. Superuser guard kept.
drop function if exists public.reset_all_data_to_zero();
create or replace function public.reset_all_data_to_zero()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.current_is_superuser(auth.uid()) then
    raise exception 'Only superusers can reset all data'
      using errcode = '42501';
  end if;

  truncate table public.workbook_metric_rows restart identity cascade;
  truncate table public.monthly_master_metrics restart identity cascade;
  truncate table public.expense_monthly restart identity cascade;
  truncate table public.expenses restart identity cascade;
  truncate table public.workbook_import_rows restart identity cascade;
  truncate table public.workbook_imports restart identity cascade;
  truncate table public.campaign_status_history restart identity cascade;
  truncate table public.team_task_updates restart identity cascade;
  truncate table public.team_tasks restart identity cascade;
  truncate table public.team_monthly_kpis restart identity cascade;
  truncate table public.team_members restart identity cascade;
  truncate table public.lead_activities restart identity cascade;
  truncate table public.leads restart identity cascade;
  truncate table public.social_posts restart identity cascade;
  truncate table public.social_account_daily restart identity cascade;
  truncate table public.social_accounts restart identity cascade;
  truncate table public.channel_daily_metrics restart identity cascade;
  truncate table public.web_daily_metrics restart identity cascade;
  truncate table public.web_pages restart identity cascade;
  truncate table public.seo_keyword_history restart identity cascade;
  truncate table public.seo_keywords restart identity cascade;
  truncate table public.seo_search_daily restart identity cascade;
  truncate table public.seo_workbook_metrics restart identity cascade;
  truncate table public.seo_brand_terms restart identity cascade;
  truncate table public.seo_backlink_daily restart identity cascade;
  truncate table public.seo_backlinks restart identity cascade;
  truncate table public.seo_audit_issues restart identity cascade;
  truncate table public.seo_site_audits restart identity cascade;
  truncate table public.seo_sync_logs restart identity cascade;
  truncate table public.seo_locations restart identity cascade;
  truncate table public.content_items restart identity cascade;
  truncate table public.competitor_activities restart identity cascade;
  truncate table public.competitor_monthly restart identity cascade;
  truncate table public.competitors restart identity cascade;
  truncate table public.ai_insights restart identity cascade;
  truncate table public.reports restart identity cascade;
  truncate table public.campaigns restart identity cascade;
end;
$$;

revoke all on function public.reset_all_data_to_zero() from public;
revoke all on function public.reset_all_data_to_zero() from anon;
grant execute on function public.reset_all_data_to_zero() to authenticated, service_role;

notify pgrst, 'reload schema';
