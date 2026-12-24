import { beforeEach, describe, expect, it, vi } from "vitest";

type MockState = {
  sessionRoles: string[];
  storedRoles: string[];
  metadata: Record<string, unknown>;
  sessionRpc: boolean | "error";
  adminRpc: boolean | "error";
};

const state: MockState = {
  sessionRoles: [],
  storedRoles: [],
  metadata: {},
  sessionRpc: "error",
  adminRpc: "error",
};

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => ({
      select: () => ({
        eq: () => {
          if (table === "user_roles") {
            return Promise.resolve({
              data: state.storedRoles.map((role) => ({ role })),
              error: null,
            });
          }
          return Promise.resolve({ data: [], error: null });
        },
      }),
    }),
    auth: {
      admin: {
        getUserById: () =>
          Promise.resolve({ data: { user: { app_metadata: state.metadata } }, error: null }),
      },
    },
    rpc: () =>
      Promise.resolve(
        state.adminRpc === "error"
          ? { data: null, error: { message: "permission denied" } }
          : { data: state.adminRpc, error: null },
      ),
  },
}));

import { requireRole } from "@/lib/user-admin.server";

function sessionClient() {
  return {
    from: (table: string) => ({
      select: () => ({
        eq: () => {
          if (table === "user_roles") {
            return Promise.resolve({
              data: state.sessionRoles.map((role) => ({ role })),
              error: null,
            });
          }
          return Promise.resolve({ data: [], error: null });
        },
      }),
    }),
    rpc: () =>
      Promise.resolve(
        state.sessionRpc === "error"
          ? { data: null, error: { message: "permission denied" } }
          : { data: state.sessionRpc, error: null },
      ),
  };
}

const userId = "11111111-1111-4111-8111-111111111111";

describe("requireRole superuser access", () => {
  beforeEach(() => {
    state.sessionRoles = [];
    state.storedRoles = [];
    state.metadata = {};
    state.sessionRpc = "error";
    state.adminRpc = "error";
  });

  it("allows a superuser from the session role row", async () => {
    state.sessionRoles = ["superuser"];
    await expect(
      requireRole(sessionClient() as never, userId, ["admin"], "Only administrators"),
    ).resolves.toBeUndefined();
  });

  it("allows a superuser stored in user_roles when the session read is empty", async () => {
    state.storedRoles = ["superuser"];
    await expect(
      requireRole(sessionClient() as never, userId, ["admin"], "Only administrators"),
    ).resolves.toBeUndefined();
  });

  it("allows a superuser marked in auth metadata when the helpers are unavailable", async () => {
    state.metadata = { is_superuser: true };
    await expect(
      requireRole(sessionClient() as never, userId, ["admin"], "Only administrators"),
    ).resolves.toBeUndefined();
  });

  it("allows a superuser confirmed by the database helper", async () => {
    state.sessionRpc = true;
    await expect(
      requireRole(sessionClient() as never, userId, ["admin"], "Only administrators"),
    ).resolves.toBeUndefined();
  });

  it("still rejects a viewer", async () => {
    state.sessionRoles = ["viewer"];
    state.storedRoles = ["viewer"];
    await expect(
      requireRole(sessionClient() as never, userId, ["admin"], "Only administrators"),
    ).rejects.toThrow("Only administrators");
  });
});
