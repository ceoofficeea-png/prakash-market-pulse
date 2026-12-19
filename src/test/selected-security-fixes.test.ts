import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  "drizzle/migrations/0015_reports_access_and_signup_role_safety.sql",
  "utf8",
);
const moduleScopedReadsMigration = readFileSync(
  "drizzle/migrations/0016_scope_leads_social_reads.sql",
  "utf8",
);
const selectedAccessMigration = readFileSync(
  "drizzle/migrations/0011_selected_security_access_guards.sql",
  "utf8",
);
const teamFunctions = readFileSync("src/lib/team.functions.ts", "utf8");
const connectorWrites = readFileSync("src/lib/connectors/write.server.ts", "utf8");
const metaSync = readFileSync("src/lib/meta-sync.server.ts", "utf8");
const userAdmin = readFileSync("src/lib/user-admin.server.ts", "utf8");
const adminUsers = readFileSync("src/lib/admin-users.functions.ts", "utf8");
const excelImport = readFileSync("src/lib/excel-import.server.ts", "utf8");

describe("selected security fixes", () => {
  it("restricts report reads to accounts granted the reports module", () => {
    const policy = migration.match(
      /CREATE POLICY "Team members with a role can read" ON public\.reports[\s\S]*?;/,
    )?.[0];

    expect(policy).toContain("has_module_access('reports')");
    expect(policy).toContain("has_any_role");
  });

  it("restricts customer lead reads to accounts granted the CRM module", () => {
    const policy = moduleScopedReadsMigration.match(
      /CREATE POLICY "Staff roles can read leads" ON public\.leads[\s\S]*?;/,
    )?.[0];

    expect(policy).toContain("has_module_access('crm')");
    expect(policy).toContain("has_any_role");
  });

  it("restricts social post reads to accounts granted the Social module", () => {
    const policy = moduleScopedReadsMigration.match(
      /CREATE POLICY "Team members with a role can read" ON public\.social_posts[\s\S]*?;/,
    )?.[0];

    expect(policy).toContain("has_module_access('social')");
    expect(policy).toContain("has_any_role");
  });

  it("never promotes a new public signup to administrator", () => {
    const signup = migration.match(
      /CREATE OR REPLACE FUNCTION public\.handle_new_user\(\)[\s\S]*?\$function\$;/,
    )?.[0];

    expect(signup).toContain("VALUES (new.id, 'viewer')");
    expect(signup).not.toContain("'admin'");
  });

  it("keeps internal migration paths out of task approval errors", () => {
    expect(teamFunctions).not.toContain("drizzle/migrations/");
    expect(teamFunctions).toContain(
      "Task approvals are unavailable. Please contact an administrator.",
    );
  });

  it("does not return internal table names or database errors for account metrics", () => {
    const replaceAccountDaily = connectorWrites.match(
      /export async function replaceAccountDaily\([\s\S]*?\n}/,
    )?.[0];

    expect(replaceAccountDaily).toContain("Could not save account activity data.");
    expect(replaceAccountDaily).not.toContain("social_account_daily:");
    expect(replaceAccountDaily).not.toContain("deleteError.message");
    expect(replaceAccountDaily).not.toContain("error.message");
  });

  it("returns generic errors when connector reference data cannot be loaded", () => {
    expect(connectorWrites).toContain(
      "Connector setup could not be completed. Please try again later.",
    );
    expect(connectorWrites).not.toContain("campaigns.error.message");
    expect(connectorWrites).not.toContain("countries.error.message");
  });

  it("persists every module change in the database access table", () => {
    const setter = userAdmin.match(/export async function setUserModules[\s\S]*?\n}/)?.[0];
    expect(setter).toContain('.from("user_module_access").upsert(');
    expect(setter).toContain("modules,");
    expect(adminUsers).toContain('.from("user_module_access").select("user_id, modules, can_upload_excel")');
  });

  it("scopes AI insight reads to the AI module grant", () => {
    const policy = selectedAccessMigration.match(
      /CREATE POLICY "Team members with a role can read" ON public\.ai_insights[\s\S]*?;/,
    )?.[0];
    expect(policy).toContain("has_module_access('ai')");
    expect(policy).toContain("has_any_role");
  });

  it("prevents analysts from changing stored lead scores", () => {
    expect(selectedAccessMigration).toContain("CREATE OR REPLACE FUNCTION public.guard_lead_score_change()");
    expect(selectedAccessMigration).toContain("NEW.score IS DISTINCT FROM OLD.score");
    expect(selectedAccessMigration).toContain("ARRAY['admin','manager']::public.app_role[]");
  });

  it("keeps task owners out of their own approval path", () => {
    expect(teamFunctions).toContain("taskCompletionApproval(mine?.id === task.member_id, isStaff)");
    expect(teamFunctions).toContain(
      "canDecideTaskCompletion(roles, myMember?.id === task.member_id, isTheirManager)",
    );
  });

  it("limits session inspection and sign-out to the account owner", () => {
    expect(selectedAccessMigration).toContain("_user_id IS DISTINCT FROM v_actor");
    expect(selectedAccessMigration).toContain("AND user_id = v_actor");
    expect(selectedAccessMigration).toContain("REVOKE UPDATE ON TABLE public.user_active_sessions FROM authenticated");
    expect(selectedAccessMigration).toContain("pg_advisory_xact_lock");
  });

  it("keeps connector, import, and Meta database errors generic", () => {
    const metaContext = metaSync.match(/async function loadContext\(\)[\s\S]*?\n}/)?.[0];
    const metaState = metaSync.match(
      /export async function getMetaConnectionStateInternal[\s\S]*?\n}/,
    )?.[0];
    expect(connectorWrites).not.toContain("campaigns.error.message");
    expect(metaContext).not.toContain("campaigns.error.message");
    expect(metaState).not.toContain("err.message");
    expect(excelImport).not.toContain("error.message");
    expect(teamFunctions).not.toContain("drizzle/migrations/");
  });
});