import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { USERNAME_PATTERN } from "@/lib/login-identifier";
import { ALL_MODULE_IDS } from "@/lib/permissions";
import {
  createLoginUser,
  deleteUserAccount,
  isSuperuserUser,
  requireRole,
  setUserActive,
  setUserDetails,
  setUserModules,
  setUserRole,
} from "@/lib/user-admin.server";

const roleEnum = z.enum(["superuser", "admin", "manager", "analyst", "viewer"]);
const moduleEnum = z.enum(ALL_MODULE_IDS as [string, ...string[]]);

const createInput = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, "Full name: enter at least 2 characters.")
    .max(100, "Full name: use 100 characters or fewer."),
  username: z
    .string()
    .trim()
    .min(3, "Username must have 3–32 characters.")
    .max(32, "Username must have 3–32 characters.")
    .regex(
      USERNAME_PATTERN,
      "Username must be 3–32 letters, numbers, dot, dash or underscore, and start with a letter or number. Do not use an email address.",
    ),
  contactEmail: z
    .string()
    .trim()
    .max(255, "Contact email: use 255 characters or fewer.")
    .optional()
    .refine(
      (v) => !v || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v),
      "Contact email: enter a valid email address, for example name@company.com.",
    ),
  password: z
    .string()
    .min(8, "Password is not valid: it must have at least 8 characters.")
    .max(72, "Password is not valid: it must have 72 characters or fewer."),
  role: roleEnum,
  modules: z
    .array(moduleEnum)
    .min(1, "Module access: choose at least one module.")
    .max(ALL_MODULE_IDS.length),
});

const roleInput = z.object({
  userId: z.string().uuid(),
  role: roleEnum,
});

const modulesInput = z.object({
  userId: z.string().uuid(),
  modules: z.array(moduleEnum).min(1).max(ALL_MODULE_IDS.length),
  canUploadExcel: z.boolean().optional(),
});

const passwordInput = z.object({
  userId: z.string().uuid(),
  password: z.string().min(8).max(72),
});

const userInput = z.object({ userId: z.string().uuid() });

const activeInput = z.object({
  userId: z.string().uuid(),
  active: z.boolean(),
});

const detailsInput = z.object({
  userId: z.string().uuid(),
  employeeId: z.string().trim().max(40),
  department: z.string().trim().max(80),
  designation: z.string().trim().max(80),
  accountStatus: z.enum(["Active", "Pending", "Disabled"]),
});

/**
 * Only superusers may see or change another superuser account. Refuse an admin
 * request that targets a superuser before any write runs.
 */
async function assertNotSuperuserTarget(
  callerId: string,
  targetId: string,
  action: string,
): Promise<void> {
  if (await isSuperuserUser(callerId)) return;
  if (await isSuperuserUser(targetId)) {
    throw new Error(`Only superusers can ${action} a superuser account.`);
  }
}

/** Admin-only: create a confirmed sign-in account with a role and module access. */
export const createTeamUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => createInput.parse(data))
  .handler(async ({ data, context }) => {
    await requireRole(
      context.supabase,
      context.userId,
      ["admin"],
      "Only administrators can create users.",
    );

    if (data.role === "superuser") {
      const callerIsSuperuser = await isSuperuserUser(context.userId);
      if (!callerIsSuperuser) {
        throw new Error("Only superusers can assign the Superuser role.");
      }
    }

    const created = await createLoginUser({
      username: data.username,
      password: data.password,
      fullName: data.fullName,
      role: data.role,
      modules: data.modules,
      contactEmail: data.contactEmail,
    });

    return { userId: created.userId, username: created.username, role: data.role };
  });

/** Admin-only: change an existing account's role. */
export const updateTeamUserRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => roleInput.parse(data))
  .handler(async ({ data, context }) => {
    await requireRole(
      context.supabase,
      context.userId,
      ["admin"],
      "Only administrators can change roles.",
    );

    const targetIsSuperuser = await isSuperuserUser(data.userId);
    if (data.role === "superuser" || targetIsSuperuser) {
      const callerIsSuperuser = await isSuperuserUser(context.userId);
      if (!callerIsSuperuser) {
        throw new Error("Only superusers can change a superuser's role.");
      }
    }

    await setUserRole(data.userId, data.role);
    return { userId: data.userId, role: data.role };
  });

/** Admin-only: choose which modules an account can open. */
export const updateTeamUserModules = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => modulesInput.parse(data))
  .handler(async ({ data, context }) => {
    await requireRole(
      context.supabase,
      context.userId,
      ["admin"],
      "Only administrators can change module access.",
    );
    await assertNotSuperuserTarget(context.userId, data.userId, "change module access for");
    await setUserModules(data.userId, data.modules, data.canUploadExcel);
    return {
      userId: data.userId,
      modules: data.modules,
      canUploadExcel: data.canUploadExcel,
    };
  });

/** Admin-only: end a user's active session at once (next heartbeat signs them out). */
export const terminateUserSession = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => userInput.parse(data))
  .handler(async ({ data, context }) => {
    await requireRole(
      context.supabase,
      context.userId,
      ["admin"],
      "Only administrators can end sessions.",
    );
    await assertNotSuperuserTarget(context.userId, data.userId, "end a session for");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.rpc("admin_terminate_user_session", {
      _target_user_id: data.userId,
    });
    if (error) throw new Error(error.message);
    return { userId: data.userId };
  });

/**
 * Admin-only: set a new password for an existing account.
 * Runs with the service-role client, so the target user is never required to
 * be signed in — only the caller's admin role is checked.
 */
export const updateTeamUserPassword = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => passwordInput.parse(data))
  .handler(async ({ data, context }) => {
    await requireRole(
      context.supabase,
      context.userId,
      ["admin"],
      "Only administrators can reset passwords.",
    );
    await assertNotSuperuserTarget(context.userId, data.userId, "reset the password of");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.auth.admin.updateUserById(data.userId, {
      password: data.password,
    });
    if (error) throw new Error(error.message);

    return { userId: data.userId };
  });

/** Admin-only: employee ID, department, designation and account status. */
export const updateTeamUserProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => detailsInput.parse(data))
  .handler(async ({ data, context }) => {
    await requireRole(
      context.supabase,
      context.userId,
      ["admin"],
      "Only administrators can edit employee records.",
    );
    await assertNotSuperuserTarget(context.userId, data.userId, "edit");
    await setUserDetails(data);
    return { userId: data.userId, accountStatus: data.accountStatus };
  });

/** Admin-only: deactivate (ban) or reactivate a sign-in. */
export const setTeamUserActive = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => activeInput.parse(data))
  .handler(async ({ data, context }) => {
    await requireRole(
      context.supabase,
      context.userId,
      ["admin"],
      "Only administrators can change account status.",
    );
    await assertNotSuperuserTarget(context.userId, data.userId, "change the status of");
    if (!data.active && data.userId === context.userId) {
      throw new Error("You cannot deactivate your own account.");
    }
    await setUserActive(data.userId, data.active);
    return { userId: data.userId, active: data.active };
  });

/** Admin-only: permanently delete a sign-in and its profile. */
export const deleteTeamUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => userInput.parse(data))
  .handler(async ({ data, context }) => {
    await requireRole(
      context.supabase,
      context.userId,
      ["admin"],
      "Only administrators can delete users.",
    );
    if (data.userId === context.userId) {
      throw new Error("You cannot delete your own account.");
    }
    await deleteUserAccount(data.userId);
    return { userId: data.userId };
  });

/**
 * Admin-only: every account with its saved module access.
 * Module access lives in auth app metadata, which the browser cannot read for
 * other people, so the admin screen gets it from the server.
 */
export const listUserAccess = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireRole(
      context.supabase,
      context.userId,
      ["admin"],
      "Only administrators can list accounts.",
    );

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const since = new Date(Date.now() - 5 * 60_000).toISOString();
    const [usersResult, sessionsResult, accessResult, superuserResult] = await Promise.all([
      supabaseAdmin.auth.admin.listUsers({ perPage: 1000 }),
      supabaseAdmin
        .from("user_active_sessions")
        .select("user_id, user_agent, last_active_at")
        .eq("is_active", true)
        .gte("last_active_at", since),
      supabaseAdmin.from("user_module_access").select("user_id, can_upload_excel"),
      supabaseAdmin.rpc("superuser_user_ids"),
    ]);
    if (usersResult.error) throw new Error(usersResult.error.message);
    const superuserIds = new Set(superuserResult.data ?? []);
    const callerIsSuperuser = await isSuperuserUser(context.userId);
    // Session and access tables are optional on older databases: treat a read
    // error as "no active session / no upload right" instead of failing the list.
    const sessions = new Map(
      (sessionsResult.data ?? []).map((s) => [
        s.user_id,
        { userAgent: s.user_agent, lastActiveAt: s.last_active_at },
      ]),
    );
    const uploadById = new Map(
      (accessResult.data ?? []).map((a) => [a.user_id, a.can_upload_excel === true]),
    );

    const visibleUsers = callerIsSuperuser
      ? usersResult.data.users
      : usersResult.data.users.filter((u) => {
          const isSuperuser =
            superuserIds.has(u.id) ||
            u.app_metadata?.["is_superuser"] === true ||
            u.app_metadata?.["superuser"] === true;
          return !isSuperuser;
        });

    return visibleUsers.map((u) => ({
      id: u.id,
      email: u.email ?? "",
      lastSignInAt: u.last_sign_in_at ?? null,
      modules: Array.isArray(u.app_metadata?.["modules"])
        ? (u.app_metadata["modules"] as string[])
        : null,
      canUploadExcel: uploadById.get(u.id) === true,
      isSuperuser:
        superuserIds.has(u.id) ||
        u.app_metadata?.["is_superuser"] === true ||
        u.app_metadata?.["superuser"] === true,
      activeSession: sessions.get(u.id) ?? null,
    }));
  });
