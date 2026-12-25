# Phase 1 Deletion Manifest

No tracked files need to be removed for Phase 1.

Phase 2 artifacts (sync.ts, schedule.server.ts, sync-route.test.ts, workbook-metrics.tsx, web.workbook.tsx) were never tracked in this repository and are not part of the Phase 1 change set. They are not included in this package.

If your local repository contains any of those files from a prior experiment, remove them manually before applying this package:
- src/routes/api/public/sync.ts
- src/lib/connectors/schedule.server.ts
- src/test/sync-route.test.ts
- src/components/app/workbook-metrics.tsx
- src/routes/_authenticated/web.workbook.tsx
