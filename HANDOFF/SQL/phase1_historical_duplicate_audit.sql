-- phase1_historical_duplicate_audit.sql
-- READ-ONLY. Do not execute any DELETE/TRUNCATE/UPDATE.
-- Run in Lovable SQL Editor. Review results before authorizing cleanup.

-- 1) workbook_imports: duplicate file checksums.
-- This audit runs BEFORE migration 0034, so file_checksum and status do not
-- exist yet. Run docs/phase1_duplicate_prevention_verification.sql after the
-- migration to check for duplicate checksums.
-- (Section left out on purpose to keep this audit runnable before 0034.)

-- 2) workbook_imports: same file name imported multiple times
select 'workbook_imports' as table_name,
       file_name,
       count(*) as import_count,
       array_agg(id order by imported_at) as import_ids
  from public.workbook_imports
 group by file_name
having count(*) > 1;

-- 3) workbook_import_rows: duplicate rows within the same import/sheet
select 'workbook_import_rows' as table_name,
       import_id,
       sheet_name,
       row_index,
       count(*) as duplicate_count
  from public.workbook_import_rows
 group by import_id, sheet_name, row_index
having count(*) > 1;

-- 4) workbook_metric_rows: duplicate (sheet, row_key, source)
select 'workbook_metric_rows' as table_name,
       sheet_name,
       row_key,
       data_source,
       count(*) as duplicate_count,
       array_agg(id) as row_ids
  from public.workbook_metric_rows
 group by sheet_name, row_key, data_source
having count(*) > 1;

-- 5) monthly_master_metrics: duplicate (reporting_year, month_number, source)
select 'monthly_master_metrics' as table_name,
       coalesce(reporting_year, 0) as reporting_year_key,
       month_number,
       max(month_name) as month_name,
       data_source,
       count(*) as duplicate_count,
       array_agg(id) as row_ids
  from public.monthly_master_metrics
 group by coalesce(reporting_year, 0), month_number, data_source
having count(*) > 1;

-- 6) social_account_daily: duplicate (account, date, source)
select 'social_account_daily' as table_name,
       account_id,
       date,
       data_source,
       count(*) as duplicate_count,
       array_agg(id) as row_ids
  from public.social_account_daily
 group by account_id, date, data_source
having count(*) > 1;

-- 7) channel_daily_metrics: duplicate (date, campaign, country, platform, source)
select 'channel_daily_metrics' as table_name,
       date,
       campaign_id,
       country_code,
       platform,
       data_source,
       count(*) as duplicate_count,
       array_agg(id) as row_ids
  from public.channel_daily_metrics
 group by date, campaign_id, country_code, platform, data_source
having count(*) > 1;

-- 8) web_daily_metrics: duplicate (date, country, source, channel_group, source-type)
select 'web_daily_metrics' as table_name,
       date,
       country_code,
       source,
       coalesce(channel_group, '') as channel_group_key,
       data_source,
       count(*) as duplicate_count,
       array_agg(id) as row_ids
  from public.web_daily_metrics
 group by date, country_code, source, coalesce(channel_group, ''), data_source
having count(*) > 1;

-- 9) expenses: duplicate (expense, category, currency, source)
select 'expenses' as table_name,
       expense,
       category,
       currency,
       data_source,
       count(*) as duplicate_count,
       array_agg(id) as row_ids
  from public.expenses
 group by expense, category, currency, data_source
having count(*) > 1;

-- 10) expense_monthly: duplicate (month, source)
select 'expense_monthly' as table_name,
       month,
       data_source,
       count(*) as duplicate_count,
       array_agg(id) as row_ids
  from public.expense_monthly
 group by month, data_source
having count(*) > 1;

-- 11) seo_workbook_metrics: duplicate (dataset, dimension, label, value, source)
select 'seo_workbook_metrics' as table_name,
       dataset,
       dimension,
       label,
       coalesce(value, '') as value_key,
       data_source,
       count(*) as duplicate_count,
       array_agg(id) as row_ids
  from public.seo_workbook_metrics
 group by dataset, dimension, label, coalesce(value, ''), data_source
having count(*) > 1;

-- 12) seo_search_daily: duplicate (date, country, engine, device, source)
select 'seo_search_daily' as table_name,
       date,
       country_code,
       search_engine,
       device,
       data_source,
       count(*) as duplicate_count,
       array_agg(id) as row_ids
  from public.seo_search_daily
 group by date, country_code, search_engine, device, data_source
having count(*) > 1;

-- 13) social_posts: duplicate (account, published_at, content, source) -- possible duplicates
select 'social_posts' as table_name,
       account_id,
       published_at,
       left(content, 80) as content_preview,
       data_source,
       count(*) as duplicate_count,
       array_agg(id) as row_ids
  from public.social_posts
 group by account_id, published_at, content, data_source
having count(*) > 1;

-- 14) seo_keywords: duplicate (keyword, country, engine, device, language, source)
select 'seo_keywords' as table_name,
       keyword,
       country_code,
       search_engine,
       device,
       language,
       data_source,
       count(*) as duplicate_count,
       array_agg(id) as row_ids
  from public.seo_keywords
 group by keyword, country_code, search_engine, device, language, data_source
having count(*) > 1;

-- 15) leads: possible duplicates by (full_name, country, source) -- POTENTIAL only
select 'leads (potential)' as table_name,
       full_name,
       country_code,
       source,
       count(*) as duplicate_count,
       array_agg(id) as row_ids
  from public.leads
 group by full_name, country_code, source
having count(*) > 1;

-- 16) campaigns: duplicate codes
select 'campaigns' as table_name,
       code,
       count(*) as duplicate_count,
       array_agg(id) as row_ids
  from public.campaigns
 group by code
having count(*) > 1;

-- 17) competitors: duplicate names
select 'competitors' as table_name,
       name,
       count(*) as duplicate_count,
       array_agg(id) as row_ids
  from public.competitors
 group by name
having count(*) > 1;

-- 18) competitor_monthly: duplicate (competitor, month)
select 'competitor_monthly' as table_name,
       competitor_id,
       month,
       count(*) as duplicate_count,
       array_agg(id) as row_ids
  from public.competitor_monthly
 group by competitor_id, month
having count(*) > 1;

-- 19) web_pages: duplicate paths
select 'web_pages' as table_name,
       path,
       count(*) as duplicate_count,
       array_agg(id) as row_ids
  from public.web_pages
 group by path
having count(*) > 1;

-- 20) seo_keyword_history: duplicate (keyword, checked_at, source)
select 'seo_keyword_history' as table_name,
       keyword_id,
       checked_at,
       data_source,
       count(*) as duplicate_count,
       array_agg(id) as row_ids
  from public.seo_keyword_history
 group by keyword_id, checked_at, data_source
having count(*) > 1;
