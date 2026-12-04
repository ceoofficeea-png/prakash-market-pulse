import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { sanitizeConnectorConfig } from "@/lib/connectors/registry";

const accessMigration = readFileSync(
  "drizzle/migrations/0013_active_account_task_access.sql",
  "utf8",
);
const userAdminSource = readFileSync("src/lib/user-admin.server.ts", "utf8");
const teamFunctionsSource = readFileSync("src/lib/team.functions.ts", "utf8");

function policyDefinition(name: string): string {
  const definition = accessMigration.match(
    new RegExp(`CREATE POLICY "${name}"[\\s\\S]*?;`),
  )?.[0];
  if (!definition) throw new Error(`Missing policy ${name}`);
  return definition;
}

const activeAccountClause = "lower(coalesce(p.account_status, '')) = 'active'";

describe("selected security remediations", () => {
  it("only keeps settings defined for the selected connector", () => {
    expect(
      sanitizeConnectorConfig("website", {
        feedUrl: "https://www.prakashpump.com/api/marketing/telemetry",
        handle: "https://www.prakashpump.com/",
        apiKey: "feed-secret",
        syncFrequency: "Daily",
        customerId: "not-a-website-setting",
        arbitraryOption: "must-not-be-saved",
      }),
    ).toEqual({
      feedUrl: "https://www.prakashpump.com/api/marketing/telemetry",
      handle: "https://www.prakashpump.com/",
      apiKey: "feed-secret",
      syncFrequency: "Daily",
    });
  });

  it("requires active accounts to read task history", () => {
    expect(policyDefinition("Staff and owners read task updates")).toContain(
      activeAccountClause,
    );
  });

  it("requires active accounts to update assigned tasks and approve reports", () => {
    expect(policyDefinition("Members update their own tasks")).toContain(activeAccountClause);
    expect(policyDefinition("Direct managers decide task approvals")).toContain(
      activeAccountClause,
    );
  });

  it("requires active accounts to append task history", () => {
    expect(policyDefinition("Authors append their own task updates")).toContain(
      activeAccountClause,
    );
  });

  it("checks account status before granting admin roles or task actions", () => {
    const requireRole = userAdminSource.match(
      /export async function requireRole[\s\S]*?\n}/,
    )?.[0];
    expect(requireRole).toBeDefined();
    expect(requireRole?.indexOf("requireActiveAccount")).toBeLessThan(
      requireRole?.indexOf("callerRoles") ?? -1,
    );
    expect(teamFunctionsSource.match(/updateMyTask[\s\S]*?requireActiveAccount/)?.[0]).toBeTruthy();
    expect(
      teamFunctionsSource.match(/decideTaskApproval[\s\S]*?requireActiveAccount/)?.[0],
    ).toBeTruthy();
  });

  it("rejects authenticated task writes from disabled accounts in the database trigger", () => {
    const trigger = accessMigration.match(
      /CREATE OR REPLACE FUNCTION public\.guard_task_self_update\([\s\S]*?\$function\$;/,
    )?.[0];
    expect(trigger).toContain(activeAccountClause);
  });
});