# Phase 1 File Manifest

## Modified tracked files
drizzle/apply_all.sql
drizzle/migrations/0022_active_sessions_and_excel_import.sql
drizzle/migrations/0023_security_hardening.sql
drizzle/migrations/0025_superuser_controls.sql
drizzle/migrations/0026_workbook_import_and_superuser_role.sql
prakash_market_pulse_complete_migration.sql
src/components/app/add-user-dialog.tsx
src/components/app/app-sidebar.tsx
src/components/app/charts.tsx
src/components/app/excel-import.tsx
src/components/app/filter-bar.tsx
src/components/app/team-actions.tsx
src/integrations/supabase/cron-auth.ts
src/integrations/supabase/types.ts
src/lib/admin-users.functions.ts
src/lib/api.ts
src/lib/connectors/url-guard.server.ts
src/lib/connectors/write.server.ts
src/lib/excel-import.server.ts
src/lib/excel-import.ts
src/lib/filters.tsx
src/lib/format.ts
src/lib/meta-sync.server.ts
src/lib/permissions.ts
src/lib/team.functions.ts
src/lib/user-admin.server.ts
src/routeTree.gen.ts
src/routes/_authenticated/admin.tsx
src/routes/_authenticated/overview.tsx
src/test/excel-import.test.ts

## Newly created (untracked) source files
drizzle/migrations/0027_superuser_user_management_fix.sql
drizzle/migrations/0028_seo_workbook_metrics.sql
drizzle/migrations/0029_expenses.sql
drizzle/migrations/0030_integration_sync_and_expense_periods.sql
drizzle/migrations/0031_superuser_role_restrictions.sql
drizzle/migrations/0032_hide_superusers_from_non_superusers.sql
drizzle/migrations/0033_full_workbook_and_security_fixes.sql
src/lib/form-errors.ts
src/lib/monthly-metrics.ts
src/routes/_authenticated/expenses.tsx
src/test/security-remediation.test.ts
src/test/user-admin.test.ts

## Documentation and handoff files
docs/phase1_database_verification.sql
docs/phase1_implementation_report.md
docs/phase1_lovable_validation_prompt.md
HANDOFF/README.md
HANDOFF/SQL/0033_full_workbook_and_security_fixes.sql
HANDOFF/SQL/phase1_database_verification.sql
HANDOFF/FILE_MANIFEST.md
HANDOFF/DELETION_MANIFEST.md
HANDOFF/IMPLEMENTATION_SEQUENCE.md
HANDOFF/SQL/prakash_market_pulse_complete_phase1.sql
prakash_market_pulse_phase1_complete.sql

## Combined single-file migration (for fresh databases only)
prakash_market_pulse_phase1_complete.sql
HANDOFF/SQL/prakash_market_pulse_complete_phase1.sql

## Duplicate prevention update
src/lib/excel-import.ts
src/lib/excel-import.server.ts
src/lib/excel-import.functions.ts
src/components/app/excel-import.tsx
drizzle/migrations/0034_excel_duplicate_prevention.sql
docs/phase1_historical_duplicate_audit.sql
docs/phase1_duplicate_prevention_verification.sql
docs/phase1_duplicate_prevention_implementation_report.md
docs/phase1_lovable_validation_prompt.md
