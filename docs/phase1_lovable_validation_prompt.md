# Lovable AI Validation Prompt — Phase 1

Paste this prompt into Lovable AI after you have executed migration 0033 in the SQL Editor and synchronized the GitHub branch.

---

You are testing Phase 1 of the Prakash Market Pulse application. Phase 1 covers Excel workbook import completion and security remediation. Do not start or test Phase 2 features (scheduled sync, extra dashboards).

For every check below, report exactly one of: PASS, FAIL, PARTIAL, or NOT VERIFIED. Do not mark PASS without evidence. Collect screenshots, query results, and console output as evidence.

## 1. Application loading
- Open the Lovable Preview. Confirm the app loads without runtime errors.
- Confirm the login page renders and the Prakash Pump branding shows.

## 2. Authentication
- Sign in with a valid username and password.
- Confirm redirect to /overview.
- Confirm an invalid login is rejected.

## 3. Role-based authorization
- Sign in as admin, manager, analyst, and viewer.
- Confirm each role sees only the modules allowed by src/lib/permissions.ts.
- Confirm a viewer cannot access admin routes.

## 4. Superuser permissions
- Sign in as a superuser.
- Confirm superuser-only actions (reset data) are gated behind is_superuser.
- Confirm non-superusers cannot call reset_all_data_to_zero().

## 5. Excel import functionality
- Open the Excel import UI.
- Upload Prakash_Pump_Marketing_Master_2026_1_-_Copy-2.xlsx.
- Confirm the import completes and shows a summary per sheet.

## 6. All 46 workbook sheets
- Confirm the import summary lists all 46 sheets.
- For each sheet, confirm Imported / Updated / Skipped counts and an exact reason.

## 7. All 27 Monthly Master fields
- Open the monthly_master_metrics table via the SQL Editor (read-only).
- Confirm all 27 fields are populated for at least one month.
- Fields: Month, Google spend AED, Meta spend AED, Boost INR, Boost AED, Paid spend AED, Total publications, Google impressions, Meta impressions, Google clicks, Meta link clicks, FB views, IG views, YT views, FB follows, IG follows, FB posts, IG posts, IG stories, YT uploads, LinkedIn posts, SEO clicks, SEO impressions, WA campaigns, WA targeted, WA delivered, WA read.

## 8. Facebook and Instagram follower reconciliation
- Run: select coalesce(sum(fb_follows),0), coalesce(sum(ig_follows),0) from monthly_master_metrics where data_source='excel';
- Expected: Facebook 824, Instagram 3773.
- Confirm the YTD total row is not an extra month (11 monthly rows, not 12).

## 9. Import summary
- Confirm total records imported, updated, skipped.
- Confirm Facebook followers imported = 824 and Instagram = 3773.
- Confirm total follower growth and total AED spend.

## 10. Duplicate prevention
- Re-import the same workbook.
- Confirm no duplicate rows are created (counts unchanged).
- Confirm modified source rows update correctly.

## 11. Reporting dates
- Confirm historical rows use the workbook reporting year (2026), not today's date.
- Confirm no row has today's date assigned to a historical record.

## 12. Currency accuracy
- Confirm AED values are 1:1.
- Confirm USD values use 3.6725.
- Confirm Boost INR is retained as reference.
- Confirm financial totals are AED-based and do not mix INR.

## 13. Database tables and columns
- Run docs/phase1_database_verification.sql.
- Confirm monthly_master_metrics and workbook_metric_rows exist with all columns, indexes, unique keys.

## 14. Database RLS policies
- Confirm module-scoped SELECT policies on the 18 protected tables (social, competitors, web/SEO).
- Confirm restrictive active-session policy on sensitive tables.
- Confirm a terminated session cannot read protected records.

## 15. Database triggers
- Confirm guard_task_self_update, guard_task_completion, and guard_lead_score_write triggers exist.
- Confirm task approval rules hold at DB level (try direct update as non-manager; expect failure).

## 16. Task approval functionality
- As an employee, mark a task complete; confirm status stays In Progress and approval_status stays pending.
- As a manager/admin, approve the task; confirm status becomes Done and approval_status becomes approved.
- Confirm isTaskDone counts only approved completed tasks.

## 17. Connector URL security
- Attempt to add a connector URL that is HTTP, non-443, IP literal, localhost, private range, or foreign domain.
- Confirm each is rejected with OutboundUrlError.
- Confirm only https://prakashpump.com and subdomains on port 443 are allowed.

## 18. Meta account validation
- Attempt to save arbitrary ad_account_id / page_id / instagram_account_id values.
- Confirm they are rejected unless discovered through the connected token.

## 19. Lead score restrictions
- As a non-admin/non-manager, insert a lead with an arbitrary score.
- Confirm the score is forced to 0 (or rejected) by the BEFORE INSERT trigger.
- Confirm admins/managers can set scores.

## 20. Session validation
- Confirm has_active_auth_session() returns false when session_id is missing.
- Confirm terminated sessions cannot read protected records (fail closed).

## 21. Reset function restrictions
- As a non-superuser, call reset_all_data_to_zero(); confirm it raises 'Only superusers can reset all data'.
- Confirm the function uses explicit TRUNCATE statements (no dynamic SQL).
- Confirm PUBLIC and anon cannot execute it.

## 22. Existing dashboard functionality
- Confirm overview, ads, social, competitors, web, SEO, expenses, team, admin pages still load and show data.
- Confirm global filters still work.

## 23. Regression testing
- Run the automated test suite in Lovable.
- Report the total number of tests passed / failed.
- Report any regressions in existing modules.

## Final report
Produce a summary table: Check | Result (PASS/FAIL/PARTIAL/NOT VERIFIED) | Evidence.
List all FAIL and PARTIAL items with reproduction steps.
Do not mark the phase complete until all items are PASS or explicitly waived.
