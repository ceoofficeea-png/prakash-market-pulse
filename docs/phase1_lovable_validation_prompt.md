# Lovable Validation Prompt - Excel Duplicate Prevention

Run all tests inside Lovable AI only. Report each test as PASS / FAIL / PARTIAL / NOT VERIFIED with evidence.

## Pre-conditions
- Migration 0034 executed successfully.
- Latest code deployed from GitHub.

## Test cases

TEST 1 - Upload the exact same workbook twice.
Expected: second upload returns "already imported" message; zero duplicate records; all totals unchanged.

TEST 2 - Upload the same workbook three times.
Expected: totals identical after first import.

TEST 3 - Upload an updated workbook with the same filename.
Expected: changed records update; new records insert; unchanged records remain.

TEST 4 - Change Facebook monthly follower values.
Expected: existing monthly records update, no duplicate month rows.

TEST 5 - Change Instagram monthly follower values.
Expected: existing monthly records update, no duplicate month rows.

TEST 6 - Upload unchanged financial records.
Expected: expenditure totals unchanged.

TEST 7 - Upload two legitimate transactions with identical amounts.
Expected: both transactions preserved (not merged).

TEST 8 - Retry an incomplete import.
Expected: no duplicate records.

TEST 9 - Upload new reporting months.
Expected: only genuinely new records inserted.

TEST 10 - Upload the same workbook simultaneously through two requests.
Expected: only one effective ingestion.

TEST 11 - Upload a workbook with legitimate identical social post text but different post IDs.
Expected: both posts preserved.

TEST 12 - Upload a workbook that contains changed records but retains most previous records.
Expected: only changed records update; unchanged records remain unchanged.

## Additional checks
- SHA-256 checksum stored in workbook_imports.file_checksum.
- status transitions: processing -> completed/completed_with_warnings.
- Historical duplicate audit SQL returns findings (read-only).
- API-sourced records are not overwritten by Excel import.
- Manually entered records are preserved.
- Facebook followers = 824, Instagram followers = 3,773 after re-import.

## Evidence required
For each PASS, provide the query result or UI screenshot evidence.
