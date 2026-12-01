import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

import { allowedModules, can, primaryRole } from "@/lib/permissions";

const securityMigration = readFileSync(
  "drizzle/migrations/0012_lock_role_checks_and_account_status.sql",
  "utf8",
);

function migrationFunction(name: string): string {
  const definition = securityMigration.match(
    new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?\\$function\\$;`),
  )?.[0];
  if (!definition) throw new Error(`Missing database function ${name}`);
  return definition;
}

describe("role permissions", () => {
  it("only admins can open Administration and change roles", () => {
    expect(can(["admin"], "admin.access")).toBe(true);
    expect(can(["manager"], "admin.access")).toBe(false);
    expect(can(["analyst"], "roles.edit")).toBe(false);
    expect(can(["viewer"], "connections.edit")).toBe(false);
  });

  it("managers plan campaigns; analysts cannot", () => {
    expect(can(["manager"], "campaigns.edit")).toBe(true);
    expect(can(["analyst"], "campaigns.edit")).toBe(false);
  });

  it("analysts can work leads and content", () => {
    expect(can(["analyst"], "leads.edit")).toBe(true);
    expect(can(["analyst"], "content.edit")).toBe(true);
  });

  it("viewers are read-only", () => {
    expect(can(["viewer"], "leads.edit")).toBe(false);
    expect(can(["viewer"], "content.edit")).toBe(false);
    expect(can([], "leads.edit")).toBe(false);
  });

  it("primary role is the highest one held, defaulting to viewer", () => {
    expect(primaryRole(["viewer", "manager"])).toBe("manager");
    expect(primaryRole([])).toBe("viewer");
  });

  it("keeps content, campaigns, and team screens limited to assigned modules", () => {
    expect(allowedModules(["content"], "analyst")).toEqual(["content"]);
    expect(allowedModules(["campaigns"], "manager")).toEqual(["campaigns"]);
    expect(allowedModules(["team"], "viewer")).toEqual(["team"]);
  });

  it.each(["has_role", "has_any_role"])(
    "%s checks only the signed-in user's role",
    (name) => {
      const definition = migrationFunction(name);
      expect(definition).toContain("_user_id IS DISTINCT FROM (SELECT auth.uid())");
      expect(definition).toContain("THEN false");
      expect(definition).toContain("WHERE ur.user_id = (SELECT auth.uid())");
      expect(securityMigration).toContain(
        `REVOKE EXECUTE ON FUNCTION public.${name}(`,
      );
    },
  );

  it("prevents employees from changing their own account status", () => {
    const definition = migrationFunction("prevent_self_account_status_change");
    expect(definition).toContain("NEW.account_status IS DISTINCT FROM OLD.account_status");
    expect(definition).toContain("auth.uid() = OLD.id");
    expect(definition).toContain("NOT public.has_role(auth.uid(), 'admin'::public.app_role)");
    expect(definition).toContain("USING ERRCODE = '42501'");
  });
});
