# Phase 1 Implementation Sequence

STEP 1 — REVIEW IMPLEMENTATION
- Review docs/phase1_implementation_report.md.
- Review HANDOFF/FILE_MANIFEST.md.
- Review drizzle/migrations/0033_full_workbook_and_security_fixes.sql.
- Review docs/phase1_database_verification.sql.
- Confirm there are no unresolved migration risks.

STEP 2 — BACKUP AND DATABASE PREPARATION
- Ensure a recovery plan or database backup exists.
- Confirm Lovable SQL Editor is connected to the correct project.
- Review the SQL script before executing it.

STEP 3 — RUN SQL IN LOVABLE FIRST
- Open the correct Lovable project.
- Open its built-in SQL Editor.
- Open migration 0033 from the delivered package (HANDOFF/SQL/0033_full_workbook_and_security_fixes.sql).
- Review the SQL.
- Execute the complete migration.
- Check the execution result.
- Execute the read-only database verification SQL (HANDOFF/SQL/phase1_database_verification.sql).
- Confirm the required database objects exist.

If migration execution fails: STOP. Do not push the updated code to GitHub or synchronize it with Lovable until the migration issue is understood and resolved. Do not repeatedly execute partial migration statements.

STEP 4 — UPDATE LOCAL GIT PROJECT
- Download Prakash_Market_Pulse_Phase1_Changes.zip.
- Extract it.
- Copy the contents into the root of the existing local Git repository.
- Preserve the directory structure.
- Allow modified files to overwrite existing files.
- Review HANDOFF/DELETION_MANIFEST.md.
- Check that migration 0033 is included in the repository.

STEP 5 — PUSH TO GITHUB
- Review changed files.
- Commit the changes.
- Push to the intended GitHub branch.

Suggested commit message:
"Phase 1: Complete workbook imports and security remediation"

Do not push the code yourself (FreeBuff will not push).

STEP 6 — SYNCHRONIZE WITH LOVABLE
- Open the existing Lovable project.
- Synchronize the latest GitHub branch.
- Confirm the new files are visible.
- Confirm the updated code is reflected in the application.

STEP 7 — TEST INSIDE LOVABLE AI
- Open Lovable Preview.
- Use docs/phase1_lovable_validation_prompt.md.
- Upload the original marketing workbook through the application's Excel import interface.
- Test the import, all 46 sheets, the 27 Monthly Master fields, follower totals, existing dashboard functionality, database security, authorization, and runtime errors.

STEP 8 — FINAL VERIFICATION
- Generate the final Phase 1 testing report.
- Do not proceed to Phase 2 until approved.
