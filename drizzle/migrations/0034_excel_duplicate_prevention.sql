-- 0034: Excel duplicate prevention and import history hardening.
--
-- Adds file-level checksum tracking, import status, timing and counts to
-- workbook_imports, plus row-level idempotency support and concurrency
-- protection. Does not modify migration 0033 and does not delete data.
--
-- Unique index creation is guarded: if historical duplicates exist the index is
-- skipped with a NOTICE (never an error) so the migration still completes and
-- the read-only historical duplicate audit can report them. Re-run after cleanup.

-- 1) Extend workbook_imports with checksum / status / counts -----------------
alter table public.workbook_imports
  add column if not exists file_checksum text,
  add column if not exists file_size_bytes bigint,
  add column if not exists status text not null default 'completed',
  add column if not exists started_at timestamptz not null default now(),
  add column if not exists completed_at timestamptz,
  add column if not exists error_details text,
  add column if not exists inserted_count int not null default 0,
  add column if not exists updated_count int not null default 0,
  add column if not exists unchanged_count int not null default 0,
  add column if not exists skipped_count int not null default 0,
  add column if not exists duplicates_prevented int not null default 0;

-- Backfill completed_at for existing rows.
update public.workbook_imports
   set completed_at = coalesce(completed_at, imported_at),
       started_at = coalesce(started_at, imported_at),
       status = coalesce(nullif(status, ''), 'completed')
 where completed_at is null;

-- Status check constraint (idempotent via drop+add guarded).
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'workbook_imports_status_check'
       and conrelid = 'public.workbook_imports'::regclass
  ) then
    alter table public.workbook_imports
      add constraint workbook_imports_status_check
      check (status in ('processing','completed','completed_with_warnings','failed'));
  end if;
end;
$$;

-- Unique partial index: only one completed import per checksum (guarded).
do $$
begin
  create unique index if not exists workbook_imports_checksum_completed_uidx
    on public.workbook_imports (file_checksum)
    where file_checksum is not null and status in ('completed','completed_with_warnings');
exception
  when unique_violation then
    raise notice 'Skipped workbook_imports_checksum_completed_uidx: existing duplicate completed checksums. Run historical duplicate audit.';
  when others then
    raise notice 'Skipped workbook_imports_checksum_completed_uidx: %', SQLERRM;
end;
$$;

create index if not exists workbook_imports_checksum_idx
  on public.workbook_imports (file_checksum);
create index if not exists workbook_imports_status_idx
  on public.workbook_imports (status, imported_at desc);

-- 2) Row-level idempotency support for source audit rows --------------------
alter table public.workbook_import_rows
  add column if not exists row_checksum text;

create index if not exists workbook_import_rows_import_sheet_idx
  on public.workbook_import_rows (import_id, sheet_name);

-- 3) Concurrency protection: advisory lock helper --------------------------
create or replace function public.try_acquire_workbook_import_lock(_checksum text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if _checksum is null or length(_checksum) = 0 then
    return true;
  end if;
  return pg_try_advisory_lock(hashtext(_checksum));
end;
$$;

create or replace function public.release_workbook_import_lock(_checksum text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if _checksum is null or length(_checksum) = 0 then
    return true;
  end if;
  return pg_advisory_unlock(hashtext(_checksum));
end;
$$;

grant execute on function public.try_acquire_workbook_import_lock(text) to service_role;
grant execute on function public.release_workbook_import_lock(text) to service_role;

-- 4) Ensure data_source exists on every structured table that uses it -------
alter table public.monthly_master_metrics
  add column if not exists data_source text not null default 'excel';
alter table public.workbook_metric_rows
  add column if not exists data_source text not null default 'excel';
alter table public.social_account_daily
  add column if not exists data_source text not null default 'excel';
alter table public.channel_daily_metrics
  add column if not exists data_source text not null default 'excel';
alter table public.web_daily_metrics
  add column if not exists data_source text not null default 'excel';
alter table public.expenses
  add column if not exists data_source text not null default 'excel';
alter table public.expense_monthly
  add column if not exists data_source text not null default 'excel';
alter table public.seo_workbook_metrics
  add column if not exists data_source text not null default 'excel';
alter table public.seo_search_daily
  add column if not exists data_source text not null default 'excel';
alter table public.social_posts
  add column if not exists data_source text not null default 'excel';

-- 5) Row-level unique guards on structured tables (guarded) -----------------
do $$ begin
  create unique index if not exists monthly_master_metrics_key
    on public.monthly_master_metrics (coalesce(reporting_year, 0), month_number, data_source);
exception when unique_violation then
  raise notice 'Skipped monthly_master_metrics_key: existing duplicates. Run historical duplicate audit.';
  when others then raise notice 'Skipped monthly_master_metrics_key: %', SQLERRM;
end; $$;

do $$ begin
  create unique index if not exists workbook_metric_rows_key
    on public.workbook_metric_rows (sheet_name, row_key, data_source);
exception when unique_violation then
  raise notice 'Skipped workbook_metric_rows_key: existing duplicates. Run historical duplicate audit.';
  when others then raise notice 'Skipped workbook_metric_rows_key: %', SQLERRM;
end; $$;

do $$ begin
  create unique index if not exists social_account_daily_source_key
    on public.social_account_daily (account_id, date, data_source);
exception when unique_violation then
  raise notice 'Skipped social_account_daily_source_key: existing duplicates. Run historical duplicate audit.';
  when others then raise notice 'Skipped social_account_daily_source_key: %', SQLERRM;
end; $$;

do $$ begin
  create unique index if not exists channel_daily_metrics_source_key
    on public.channel_daily_metrics (date, campaign_id, country_code, platform, data_source);
exception when unique_violation then
  raise notice 'Skipped channel_daily_metrics_source_key: existing duplicates. Run historical duplicate audit.';
  when others then raise notice 'Skipped channel_daily_metrics_source_key: %', SQLERRM;
end; $$;

do $$ begin
  create unique index if not exists web_daily_metrics_source_key
    on public.web_daily_metrics (date, country_code, source, coalesce(channel_group,''), data_source);
exception when unique_violation then
  raise notice 'Skipped web_daily_metrics_source_key: existing duplicates. Run historical duplicate audit.';
  when others then raise notice 'Skipped web_daily_metrics_source_key: %', SQLERRM;
end; $$;

do $$ begin
  create unique index if not exists expenses_source_key
    on public.expenses (expense, category, currency, data_source);
exception when unique_violation then
  raise notice 'Skipped expenses_source_key: existing duplicates. Run historical duplicate audit.';
  when others then raise notice 'Skipped expenses_source_key: %', SQLERRM;
end; $$;

do $$ begin
  create unique index if not exists expense_monthly_source_key
    on public.expense_monthly (month, data_source);
exception when unique_violation then
  raise notice 'Skipped expense_monthly_source_key: existing duplicates. Run historical duplicate audit.';
  when others then raise notice 'Skipped expense_monthly_source_key: %', SQLERRM;
end; $$;

do $$ begin
  create unique index if not exists seo_workbook_metrics_source_key
    on public.seo_workbook_metrics (dataset, dimension, label, coalesce(value,''), data_source);
exception when unique_violation then
  raise notice 'Skipped seo_workbook_metrics_source_key: existing duplicates. Run historical duplicate audit.';
  when others then raise notice 'Skipped seo_workbook_metrics_source_key: %', SQLERRM;
end; $$;

do $$ begin
  create unique index if not exists seo_search_daily_source_key
    on public.seo_search_daily (date, country_code, search_engine, device, data_source);
exception when unique_violation then
  raise notice 'Skipped seo_search_daily_source_key: existing duplicates. Run historical duplicate audit.';
  when others then raise notice 'Skipped seo_search_daily_source_key: %', SQLERRM;
end; $$;

do $$ begin
  create unique index if not exists social_posts_source_key
    on public.social_posts (account_id, published_at, content, data_source);
exception when unique_violation then
  raise notice 'Skipped social_posts_source_key: existing duplicates. Run historical duplicate audit.';
  when others then raise notice 'Skipped social_posts_source_key: %', SQLERRM;
end; $$;

-- 6) Grants -----------------------------------------------------------------
grant select, insert, update, delete on public.workbook_imports to authenticated;
grant select on public.workbook_imports to anon;
grant all on public.workbook_imports to service_role;
grant select, insert, update, delete on public.workbook_import_rows to authenticated;
grant all on public.workbook_import_rows to service_role;

notify pgrst, 'reload schema';
