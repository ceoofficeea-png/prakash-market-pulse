# Prakash Market Pulse

Marketing command centre for **Prakash Pump**: 13 modules (executive overview, CEO reports,
AI intelligence, social, paid ads, website/SEO, content, campaigns, CRM, markets, competitors,
team performance, administration) reading one shared Supabase database.

This project is connected to [Lovable](https://lovable.dev). Commits pushed to the connected
branch sync back into the editor, so keep the branch in a working state and never rewrite
published history (no force-push, rebase or amend of pushed commits).

---

## 1. Requirements

- Node.js 20+ (or Bun — `bun.lock` is committed)
- A Supabase project (Postgres + Auth). No other paid service is required.
- The Supabase **service role** key on the server only (used by admin user management and
  task-progress writes).

## 2. Install and configure

```sh
git clone <this-repository-url>
cd <repository-name>
npm i          # or: bun install
cp .env.example .env
npm run dev    # or: bun run dev
```

Fill `.env` from **Supabase → Project Settings → API**:

| Variable                        | Where it is read   | Notes                                                |
| ------------------------------- | ------------------ | ---------------------------------------------------- |
| `VITE_SUPABASE_URL`             | browser client     | Project URL                                          |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | browser client     | Publishable / anon key (public by design)            |
| `SUPABASE_URL`                  | server functions   | Same project URL                                     |
| `SUPABASE_PUBLISHABLE_KEY`      | server functions   | Same publishable key                                 |
| `SUPABASE_SERVICE_ROLE_KEY`     | server only        | **Secret.** Bypasses RLS — never prefix with `VITE_` |
| `LOVABLE_DB_MIGRATION_URL`      | `drizzle-kit push` | Optional direct Postgres connection string           |

`.env` is git-ignored. Only `.env.example` (names, no values) is committed.

## 3. Database migrations (manual Supabase step)

Migrations live in `drizzle/migrations/` and must be applied **in order**, once, to the
project's database. Either:

- **SQL editor:** paste and run `0000` … `0017` in filename order, or
- **CLI:** set `LOVABLE_DB_MIGRATION_URL` and run `bun x drizzle-kit push`.

If you would rather paste one file, run **`prakash_market_pulse_complete_migration.sql`**
(repository root, an exact copy of `drizzle/apply_all.sql`) instead: it contains
`0000` … `0017` in order, is safe to re-run (the enum, tables, columns, indexes, triggers and
policies are created only when missing) and only loads the demo seed when `public.countries` is
empty. The per-file migrations below stay the source of truth for review.

If the database already holds rows, run **`drizzle/preflight_checks.sql`** first. It is read-only,
returns one row per check (`BLOCKS`, `WARN`, `OK` or `SKIP`), and lists the duplicate rows and
out-of-range values that would make `apply_all.sql` fail when it creates the unique indexes and
check constraints, with a one-line repair for each finding.

If that run prints `NOTICE: Reference data already present - skipping demo seed.` and you
still want the demo dataset, run **`drizzle/seed_only.sql`**: it empties the seeded tables and
rebuilds them, including the post-seed fixes from `0011`, `0013` and `0014`. Sign-ins, profiles
and roles are untouched. Only use it on a database whose demo rows you are happy to replace.

| File          | What it adds                                                                      |
| ------------- | --------------------------------------------------------------------------------- |
| `0000`–`0007` | Base schema, seed data, profiles/roles, RLS read policies                         |
| `0008`        | First-account admin bootstrap                                                     |
| `0009`–`0010` | Platform id normalisation, role-write and lead-read restrictions                  |
| `0011`        | Social metric columns, `social_account_daily` unique key, `social_breakdown` dims |
| `0012`        | Unique usernames (`profiles.username`), optional `profiles.contact_email`         |
| `0013`        | `team_members.user_id`, task progress columns, `team_task_updates` history + RLS  |
| `0014`        | Task completion approvals (`approval_status`), direct-manager decision policy    |
| `0016`        | Team delete: `team_members` foreign keys get `on delete set null`/`cascade`       |
| `0017`        | Forward-only campaign statuses, `campaign_status_history` audit + guard trigger   |
| `0018`        | Employee ID, department, designation and account status on `profiles`             |
| `0019`        | Delete policies for module tables so removing a connection can clear its data     |

`0012`–`0014` are required for username sign-in, employee task updates and the approval section
in _My Workspace_. Until they run, the app still loads and those areas fail with a clear error.

`0016` is what makes **Remove member** work. Every foreign key pointing at `team_members` was
created without an `ON DELETE` action, so deleting a teammate failed as soon as anything still
referenced them (their manager link, a campaign, a lead, a report). It rebuilds those keys
(`cascade` for their own tasks and KPI rows, `set null` for everything else) and is safe to re-run.

`0017` makes campaign statuses forward-only: **Planned → Active → Pause → Completed**, one step at
a time. A `before insert or update` trigger rejects every other change (including
the legacy `Paused` label, `Completed → anything`, and any skip), so the rule also holds for direct
API calls and SQL, not just the button in the UI. Each accepted change is appended to
`public.campaign_status_history` (previous status, new status, who, when); the table is read-only
for signed-in users. Existing `Paused` rows are converted to `Pause`.

`0018` puts the employee record on `public.profiles`: `employee_id` (unique when set, compared
case-insensitively), `department`, `designation` and `account_status`
(`Active` / `Pending` / `Disabled`). _Administration → Users & roles_ edits them inline, offers
**Deactivate** (bans the sign-in and sets `Disabled`, keeping every task and record) and
**Delete** (removes the sign-in and profile; the roster row is kept but unlinked, so tasks,
  campaigns, leads and reports stay attached to that roster record). Both run through admin-only
  server functions; neither is offered on your own row and the last administrator cannot be
  deleted.

`0019` is what makes **Remove** on _Administration → API connections_ work. Removing a connection
clears the rows of the modules it feeds — unless another connection still feeds that module, which
keeps its rows. Eight module tables (`channel_daily_metrics`, `social_accounts`,
`social_account_daily`, `web_daily_metrics`, `web_pages`, `seo_keywords`, `competitors`,
`competitor_monthly`) had no delete policy, so the browser's delete removed nothing and reported no
error; `0019` adds the same admin/manager delete policy the other module tables already use.

`0011` is safe to re-run and doubles as a repair: if it was never applied, the social
Likes/Comments/Shares chips read zero and the Reach-by-platform chart is empty. Re-run it, then
reload a platform export.

### Supabase dashboard settings you must check yourself

- **Authentication → Providers → Email:** enabled.
- **Authentication → Sign In / Providers → Confirm email:** may stay on. Accounts created from
  _Administration → Add user_ are created pre-confirmed, so staff never need an inbox.
- **Authentication → Emails / SMTP:** optional. Without custom SMTP, Supabase's built-in mailer
  is rate-limited, so emailed password resets are unreliable — reset passwords from
  _Administration → Password_ instead.
- **Storage:** no bucket is provisioned, so task attachments are intentionally not offered.

## 4. First administrator

`0008` makes the **first account created while no admin exists** an administrator; every later
self sign-up becomes a `viewer`.

1. Open `/auth` → **Create account** and register the owner account first.
2. Sign in — _Administration_ is now visible and the account can create everyone else.

If an account already exists without admin rights, promote it once in the SQL editor:

```sql
delete from public.user_roles
 where user_id = (select id from auth.users where email = 'owner@your-domain.com');
insert into public.user_roles (user_id, role)
select id, 'admin' from auth.users where email = 'owner@your-domain.com';
```

## 5. Create the three initial employee accounts

Sign in as the administrator, open **Administration → Users & roles → Add user**, and create
one account per person. Each needs a full name, a **unique username**, a temporary password,
a role and the modules they may open. Email is optional and is never needed to sign in.

Suggested starting point (change names and usernames to the real people):

| Full name             | Username      | Role                | Module access                                                         |
| --------------------- | ------------- | ------------------- | --------------------------------------------------------------------- |
| Marketing Executive 1 | `exec.one`    | Analyst / Executive | Overview, Social Media, Website & SEO, Content, Team Performance      |
| Marketing Executive 2 | `exec.two`    | Analyst / Executive | Overview, Google & Meta Ads, Campaigns, CRM & Leads, Team Performance |
| Marketing Manager     | `manager.one` | Marketing Manager   | Everything except Administration                                      |

Set each password yourself and share it over a secure channel; nobody can read it back later.
After the first sign-in each person can change it from **Administration → Change my password**
(or _Update password_ on their row).

To give an employee a Team Performance profile as well, use **Administration → Users & roles →
Add teammate** and tick _Create a sign-in_: the roster row is linked to the new login, which is
what makes "My tasks" work.

## 6. Signing in

The sign-in field accepts **either**:

- a **username** — `exec.one` → the account's internal address `exec.one@prakashpump.local`, or
- a **work email** — any account created with a real address.

Usernames are 3–32 characters: letters, numbers, dot, dash or underscore, unique
case-insensitively (`profiles_username_key`). Roles are stored only in `public.user_roles`;
module access is stored in the auth user's `app_metadata.modules`, which only the server can
write, so nobody can grant themselves access from the browser.

## 7. Roles and module access

| Role                | May do                                                                |
| ------------------- | --------------------------------------------------------------------- |
| Administrator       | Everything, including users, roles, module access and all tasks       |
| Marketing Manager   | Campaigns, tasks, reports, social, leads; sees every employee's tasks |
| Analyst / Executive | Work leads, content, insights; update their **own** tasks             |
| Viewer              | Read-only dashboards (no leads, no task writes)                       |

Module access is layered on top of the role: it decides **which screens appear**, while the
role decides **what may be done there**. It is enforced in the sidebar, the ⌘K palette, a
router-level guard, and again on the server for every write. Administrators always see every
module; _Administration_ is role-gated and cannot be granted as a module.

## 8. Team performance and tasks

- **Administrator / manager:** _Team Performance_ lists every member with assigned, completed,
  pending, in-progress and overdue counts, completion percentage, KPI achievement and last
  activity. Open a member for their full task history. _Assign task_ creates work; _Add
  teammate_ (now in _Administration → Users & roles_) creates accounts and roster rows; _Update_
  on a task records status, completion %, a remark and the actual completion date.
- **Employee:** the same page shows a **My work** panel for their own roster row — today's
  tasks, pending, in progress, overdue, completed, completion percentage, and a feed of recent
  updates. They can update status, completion percentage, remarks and completion date on their
  own tasks only. Employees cannot open another person's profile.
- Every update writes `team_tasks.updated_by` / `updated_at` and appends an immutable row to
  `team_task_updates` (author, status, percentage, remark, timestamp). Ownership is decided by
  `team_members.user_id` on the server — never by a value sent from the browser — and the
  database trigger `guard_task_self_update` blocks an employee from changing anything except
  progress columns.

### API connections

_Administration → API connections_ manages the `api_connections` table. **Add connection** is
registration only: it records the provider, status, sync frequency and the modules it feeds, but it
does not create or import demo rows. A module changes when real data is loaded (section 9) or a
sync is set up for that source.

**Meta connector.** The Meta card also shows **Configure / Connect** and **Sync Now**. Configure
opens the pre-connection checklist (Business app, the six required permissions, token type and
required IDs) and the credential form. **Test Connection & Discover** verifies the token against
Graph v21, probes each permission with the call it enables, saves the token in `api_credentials`
(admin-only RLS) with `test_status = 'valid'`, marks the connection Connected and lists the Pages,
Instagram Business profiles and ad account it can reach. **Sync Now** pulls the last 30 days into
the shared tables — Facebook/Instagram insights into `social_accounts`, `social_account_daily` and
`social_posts`, Meta Ads daily spend into `channel_daily_metrics` (`platform = 'meta_ads'`), and
Instant Form leads into `leads` — then stamps `last_sync_at` and `accounts_linked`. Each Instagram
account is read with the token of the Page it belongs to. The token is used only inside server
functions and is never returned to the browser.

`api_credentials` is expected to have `provider`, `access_token`, `ad_account_id`, `page_id`,
`instagram_account_id`, `sync_frequency`, `test_status`, `test_message`, `last_tested_at`,
`last_sync_at` and `metadata` (JSONB). Optional columns that are absent are dropped and named in
the dialog; a missing required column is reported as an error instead of a silent partial save.
Migration `0020_connector_credentials_metadata.sql` adds `metadata` and registers the connector
cards.

**Other connectors.** The same Configure / Sync Now pair is available on Google Ads, Google
Analytics 4, YouTube (organic), Snapchat, X (Twitter), TikTok, WhatsApp Business and Prakash Pump
Website. Each dialog has its own pre-connection checklist and scopes, masks every secret with a
show/hide toggle, and tests against the provider's own endpoint before saving. Settings live in one
`api_credentials` row per provider: `access_token` holds the primary secret, `ad_account_id` and
`page_id` mirror the main ids, and `metadata` keeps the full field set. All connector code runs in
server functions — the browser never holds a secret.

| Connector | Test call | Destination tables |
| --- | --- | --- |
| Google Ads | `customers:listAccessibleCustomers` + customer read | `channel_daily_metrics` (`google_ads`) |
| GA4 | `runReport` for yesterday | `web_daily_metrics` (`GA4`), `web_pages` |
| YouTube | `channels` + optional Analytics API | `social_accounts`, `social_account_daily`, `social_posts` (`youtube`) |
| Snapchat | `/me` + ad account | `channel_daily_metrics` (`snapchat`) |
| X | `users/by/username` | `social_accounts`, `social_account_daily`, `social_posts` (`x`) |
| TikTok | `user/info` (server-side) | `social_accounts`, `social_account_daily`, `social_posts` (`tiktok`) |
| WhatsApp | phone number + WABA read | `channel_daily_metrics` (`whatsapp`), `leads` |
| Website | site fetch + telemetry JSON | `web_daily_metrics` (`Website`), `web_pages`, `leads` |

TikTok blocks `tiktok.com` and `tiktokcdn.com` on Indian ISPs, so every TikTok request runs on the
server and avatars are re-served as data URLs; the browser never contacts TikTok. Website and
WhatsApp inquiries come from a telemetry JSON feed you host (`days`, `pages`, `leads` arrays);
WhatsApp's Cloud API cannot read inbound chats, and Snapchat's organic profile metrics need
partner-only API access, so those two report the limitation in the sync result instead of storing
invented numbers. Every sync replaces its own 30-day window (leads are de-duplicated by email), so
pressing Sync Now twice never duplicates a row.

**Remove** deletes the connection, then clears the table data of every module it fed. The saved
connections are re-read from the database immediately before anything is cleared, so a stale screen
cannot take another connection's modules with it. A module that another connection still feeds is
kept, and the toast reports exactly which modules were cleared, how many rows went, and which were
kept. To bring the seeded demo data back, run `drizzle/seed_only.sql`.

## 9. Loading real platform data

`artifacts/data-loading-guide.pdf` (source: `artifacts/data-loading-guide.html`) documents the
exact table and column order, per-platform mapping, validation queries and the `/social` read
path (`social_breakdown` RPC). Apply `0011` before loading social metrics.

## 10. Checks

```sh
bun x tsc --noEmit   # types
bun run lint         # eslint
bun run test         # vitest (where tests exist)
bun run build        # client + SSR + Nitro production build
```

## 11. Project layout

```
src/routes/                 file-based routes; /auth is public, everything else is gated
src/routes/_authenticated/  all app modules (client-only auth gate + module guard)
src/components/app/         shared UI: KpiCard, DataTable, charts, dialogs, task progress
src/components/ui/          shadcn/ui primitives
src/lib/permissions.ts      roles, permission matrix, module catalogue
src/lib/api.ts              React Query hooks over Supabase
src/lib/*.functions.ts      server functions (admin users, team, tasks)
src/lib/*.server.ts         server-only helpers (service-role clients)
src/integrations/supabase/  browser + server clients, auth middleware, generated types
drizzle/migrations/         ordered SQL migrations
```

## 12. Publishing

Commit locally, review, then push the branch (GitHub Desktop works). Pushing to the connected
branch updates Lovable. Do not force-push or rewrite history that has already been pushed.
