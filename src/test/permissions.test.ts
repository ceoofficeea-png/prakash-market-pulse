import { describe, expect, it } from "vitest";

import {
  can,
  canDecideTaskCompletion,
  canCreateManagedLogin,
  canDeleteManagedLogin,
  primaryRole,
  taskCompletionApproval,
} from "@/lib/permissions";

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

  it("prevents managers from assigning elevated account roles", () => {
    expect(canCreateManagedLogin(["manager"], "viewer")).toBe(true);
    expect(canCreateManagedLogin(["manager"], "admin")).toBe(false);
    expect(canCreateManagedLogin(["manager"], "manager")).toBe(false);
    expect(canCreateManagedLogin(["admin"], "admin")).toBe(true);
  });

  it("limits manager login deletion to direct reports without elevated roles", () => {
    expect(canDeleteManagedLogin(["manager"], true, ["viewer"])).toBe(true);
    expect(canDeleteManagedLogin(["manager"], false, ["viewer"])).toBe(false);
    expect(canDeleteManagedLogin(["manager"], true, ["admin"])).toBe(false);
    expect(canDeleteManagedLogin(["admin"], false, ["manager"])).toBe(true);
  });

  it("never approves a user's own task completion", () => {
    expect(taskCompletionApproval(true, true)).toBe("pending");
    expect(taskCompletionApproval(false, true)).toBe("approved");
    expect(taskCompletionApproval(true, false)).toBe("pending");
  });

  it("never allows a person to review their own task completion", () => {
    expect(canDecideTaskCompletion(["manager"], true, false)).toBe(false);
    expect(canDecideTaskCompletion(["admin"], true, false)).toBe(false);
    expect(canDecideTaskCompletion(["manager"], false, false)).toBe(true);
    expect(canDecideTaskCompletion(["viewer"], false, true)).toBe(true);
  });
});
