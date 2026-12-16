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
const teamFunctions = readFileSync("src/lib/team.functions.ts", "utf8");
const connectorWrites = readFileSync("src/lib/connectors/write.server.ts", "utf8");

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
});