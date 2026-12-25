-- Phase 1 read-only database verification.
-- Run this AFTER executing 0033_full_workbook_and_security_fixes.sql.
-- These statements only read metadata. They do not change data or objects.

-- 1. Confirm both new tables exist.
select table_schema, table_name
from information_schema.tables
where table_schema = 'public'
  and table_name in ('monthly_master_metrics', 'workbook_metric_rows')
order by table_name;

-- 2. Confirm the 27 Monthly Master columns exist.
select column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and table_name = 'monthly_master_metrics'
order by ordinal_position;

-- 3. Confirm the expected indexes exist.
select indexname, indexdef
from pg_indexes
where schemaname = 'public'
  and tablename in ('monthly_master_metrics', 'workbook_metric_rows', 'social_account_daily')
order by tablename, indexname;

-- 4. Confirm unique constraints / keys.
select conname, contype, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid in (
  'public.monthly_master_metrics'::regclass,
  'public.workbook_metric_rows'::regclass
)
order by conname;

-- 5. Confirm triggers on team_tasks and leads.
select trigger_name, event_manipulation, event_object_table, action_statement
from information_schema.triggers
where trigger_schema = 'public'
  and event_object_table in ('team_tasks', 'leads')
order by event_object_table, trigger_name;

-- 6. Confirm key functions exist.
select n.nspname as schema_name, p.proname as function_name,
       pg_get_function_identity_arguments(p.oid) as arguments
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'has_module_access', 'has_active_auth_session',
    'guard_task_self_update', 'guard_task_completion',
    'guard_lead_score_write', 'reset_all_data_to_zero',
    'heartbeat_user_session', 'deactivate_user_session'
  )
order by p.proname;

-- 7. Confirm function execution grants.
select p.proname as function_name, r.rolname as grantee, array_agg(privilege_type) as privileges
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
left join information_schema.routine_privileges rp
  on rp.routine_name = p.proname and rp.routine_schema = n.nspname
left join pg_roles r on r.rolname = rp.grantee
where n.nspname = 'public'
  and p.proname in ('reset_all_data_to_zero', 'has_active_auth_session', 'has_module_access')
group by p.proname, r.rolname
order by p.proname, r.rolname;

-- 8. Confirm RLS is enabled on protected tables.
select schemaname, tablename, rowsecurity
from pg_tables
where schemaname = 'public'
  and tablename in ('monthly_master_metrics', 'workbook_metric_rows', 'social_accounts', 'leads')
order by tablename;

-- 9. Confirm module SELECT policies exist on the 18 protected tables.
select tablename, policyname, cmd, permissive
from pg_policies
where schemaname = 'public'
  and tablename in (
    'social_accounts','social_account_daily','social_posts',
    'competitors','competitor_monthly','competitor_activities',
    'web_pages','web_daily_metrics','seo_keywords','seo_keyword_history',
    'seo_search_daily','seo_workbook_metrics','seo_locations','seo_site_audits',
    'seo_audit_issues','seo_backlinks','seo_backlink_daily','seo_brand_terms'
  )
order by tablename, policyname;

-- 10. Confirm the reset function has no dynamic SQL / catalog reads.
select 1 as check_reset_static_sql
where not exists (
  select 1 from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'reset_all_data_to_zero'
    and (pg_get_functiondef(p.oid) ilike '%information_schema%'
         or pg_get_functiondef(p.oid) ilike '%execute ''truncate%')
);

-- 11. Confirm monthly_master_metrics row count (after import).
select count(*) as monthly_master_rows from public.monthly_master_metrics;

-- 12. Confirm follower reconciliation (after import).
select
  coalesce(sum(fb_follows), 0) as facebook_followers,
  coalesce(sum(ig_follows), 0) as instagram_followers
from public.monthly_master_metrics
where data_source = 'excel';

-- 13. Confirm no YTD row imported as a month.
select count(*) as ytd_rows
from public.monthly_master_metrics
where month_name ilike 'ytd%';

-- 14. Confirm social_account_daily preserves data_source distinction.
select data_source, count(*) as rows
from public.social_account_daily
group by data_source
order by data_source;
