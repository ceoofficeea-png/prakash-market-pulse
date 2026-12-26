# Implementation Sequence - Duplicate Prevention Update

STEP 1 - REVIEW
Review implementation report, migration 0034, audit SQL, verification SQL, file manifest.

STEP 2 - HISTORICAL DUPLICATE CHECK (READ-ONLY)
Execute docs/phase1_historical_duplicate_audit.sql in Lovable SQL Editor.
Review results. Do not delete any records.

STEP 3 - DATABASE BACKUP
Ensure a backup or recovery plan exists.

STEP 4 - EXECUTE MIGRATION 0034
Execute drizzle/migrations/0034_excel_duplicate_prevention.sql in Lovable SQL Editor.
If it fails, STOP.

STEP 5 - DATABASE VERIFICATION
Execute docs/phase1_duplicate_prevention_verification.sql.

STEP 6 - DOWNLOAD ZIP
Download Prakash_Market_Pulse_Duplicate_Prevention_Update.zip.

STEP 7 - UPDATE LOCAL GIT PROJECT
Extract ZIP into repository root. Preserve directory structure.

STEP 8 - PUSH TO GITHUB
Review, commit and push manually.
Suggested commit: "Implement idempotent Excel imports and duplicate prevention"

STEP 9 - SYNCHRONIZE LOVABLE
Sync latest GitHub changes with Lovable.

STEP 10 - TEST IN LOVABLE
Use docs/phase1_lovable_validation_prompt.md.

STEP 11 - FINAL REVIEW
Review complete test report before further development.
