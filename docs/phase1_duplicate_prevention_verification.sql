-- phase1_duplicate_prevention_verification.sql
-- READ-ONLY. Run after migration 0034.

-- 1) workbook_imports new columns
select column_name, data_type
  from information_schema.columns
 where table_schema = 'public' and table_name = 'workbook_imports'
   and column_name in ('file_checksum','file_size_bytes','status','started_at','completed_at','error_details','inserted_count','updated_count','unchanged_count','skipped_count','duplicates_prevented')
 order by column_name;

-- 2) status check constraint
select conname, pg_get_constraintdef(oid)
  from pg_constraint
 where conrelid = 'public.workbook_imports'::regclass
   and conname = 'workbook_imports_status_check';

-- 3) checksum unique index
select indexname, indexdef
  from pg_indexes
 where schemaname = 'public' and tablename = 'workbook_imports'
   and indexname = 'workbook_imports_checksum_completed_uidx';

-- 4) advisory lock functions
select proname from pg_proc
 where pronamespace = 'public'::regnamespace
   and proname in ('try_acquire_workbook_import_lock','release_workbook_import_lock');

-- 5) row-level unique index status: 'created' or 'SKIPPED'.
-- Run this statement alone and paste the result. A skipped index means
-- historical duplicates exist for that table; see the historical duplicate
-- audit for the exact keys.
with expected(name) as (
  values
    ('monthly_master_metrics_key'),
    ('workbook_metric_rows_key'),
    ('social_account_daily_source_key'),
    ('channel_daily_metrics_source_key'),
    ('web_daily_metrics_source_key'),
    ('expenses_source_key'),
    ('expense_monthly_source_key'),
    ('seo_workbook_metrics_source_key'),
    ('seo_search_daily_source_key'),
    ('social_posts_source_key')
),
present as (
  select indexname from pg_indexes where schemaname = 'public'
)
select e.name as index_name,
       case when p.indexname is null then 'SKIPPED' else 'created' end as status
  from expected e
  left join present p on p.indexname = e.name
 order by status, e.name;

-- 6) workbook_import_rows row_checksum column
select column_name, data_type
  from information_schema.columns
 where table_schema = 'public' and table_name = 'workbook_import_rows'
   and column_name = 'row_checksum';

-- 7) sample import history
select id, file_name, file_checksum, status, started_at, completed_at,
       inserted_count, updated_count, skipped_count, duplicates_prevented
  from public.workbook_imports
 order by imported_at desc
 limit 5;
