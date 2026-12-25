// Server-only helpers for auth-user administration.
// Account creation and role/module writes always run with the service-role
// client after the caller's own role has been checked, so they work even on a
// database that has not had every admin RPC migration applied yet.
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/integrations/supabase/types";
import { isValidUsername, normaliseUsername, signInEmail } from "@/lib/login-identifier";
import type { AppRole } from "@/lib/permissions";

type Client = SupabaseClient<Database>;

async function adminClient() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

/** Roles the signed-in caller holds, read through their own RLS-scoped session. */
export async function callerRoles(supabase: Client, userId: string): Promise<AppRole[]> {
  const { data, error } = await supabase.from("user_roles").select("role").eq("user_id", userId);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => r.role as AppRole);
}

export async function requireRole(
  supabase: Client,
  userId: string,
  roles: AppRole[],
  message: string,
): Promise<void> {
  const adminAllowed = roles.includes("admin") || roles.includes("superuser");

  // Fast path: read the caller's own roles through their session.
  try {
    const held = await callerRoles(supabase, userId);
    if (held.includes("superuser")) return;
    if (held.some((r) => roles.includes(r))) return;
  } catch (err) {
    if (!adminAllowed) throw err;
  }

  if (!adminAllowed) throw new Error(message);

  // A superuser always holds administrator-level access. Read live storage with
  // the service role so a missing RLS policy or function grant cannot hide it.
  const admin = await adminClient();

  const { data: rows } = await admin
    .from("user_roles")
    .select("role")
    .eq("user_id", userId);
  const stored = (rows ?? []).map((r) => r.role as AppRole);
  if (stored.includes("superuser") || stored.some((r) => roles.includes(r))) return;

  const { data: authUser } = await admin.auth.admin.getUserById(userId);
  const meta = authUser.user?.app_metadata ?? {};
  if (meta["is_superuser"] === true || meta["superuser"] === true) return;

  // Ask the database helper too, through the session first (the signed-in role
  // has execute) and then the service role. Ignore errors on older databases.
  for (const client of [supabase, admin]) {
    try {
      const { data, error } = await client.rpc("current_is_superuser", {
        _user_id: userId,
      });
      if (!error && data === true) return;
    } catch {
      // Function is not installed yet; keep checking the other storage places.
    }
  }

  throw new Error(message);
}

/** True when the account holds superuser status in any of the live storages. */
export async function isSuperuserUser(userId: string): Promise<boolean> {
  const admin = await adminClient();
  const { data: rows } = await admin.from("user_roles").select("role").eq("user_id", userId);
  const stored = (rows ?? []).map((r) => r.role as string);
  if (stored.includes("superuser")) return true;

  const { data: authUser } = await admin.auth.admin.getUserById(userId);
  const meta = authUser.user?.app_metadata ?? {};
  if (meta["is_superuser"] === true || meta["superuser"] === true) return true;

  try {
    const { data } = await admin.rpc("current_is_superuser", { _user_id: userId });
    if (data === true) return true;
  } catch {
    // Helper not installed on this database; the checks above still apply.
  }
  return false;
}

/** Replace a user's role, refusing to leave the workspace without an admin. */
export async function setUserRole(userId: string, role: AppRole): Promise<void> {
  const admin = await adminClient();
  const { data: current, error: readErr } = await admin
    .from("user_roles")
    .select("role")
    .eq("user_id", userId);
  if (readErr) throw new Error(readErr.message);

  const wasSuperuser = (current ?? []).some((r) => r.role === "superuser");
  if (wasSuperuser && role !== "superuser") {
    const { count, error } = await admin
      .from("user_roles")
      .select("user_id", { count: "exact", head: true })
      .eq("role", "superuser")
      .neq("user_id", userId);
    if (error) throw new Error(error.message);
    if (!count) throw new Error("The last superuser cannot be demoted.");
  }

  if (role !== "admin" && role !== "superuser" && (current ?? []).some((r) => r.role === "admin")) {
    const { count, error } = await admin
      .from("user_roles")
      .select("user_id", { count: "exact", head: true })
      .eq("role", "admin")
      .neq("user_id", userId);
    if (error) throw new Error(error.message);
    if (!count) throw new Error("The last administrator cannot be demoted.");
  }

  const { error: delErr } = await admin.from("user_roles").delete().eq("user_id", userId);
  if (delErr) throw new Error(delErr.message);
  const { error: insErr } = await admin.from("user_roles").insert({ user_id: userId, role });
  if (insErr) throw new Error(insErr.message);

  // Keep live superuser storage in step with the selected role.
  const { data: authUser } = await admin.auth.admin.getUserById(userId);
  const prevMeta = authUser.user?.app_metadata ?? {};
  await admin.auth.admin.updateUserById(userId, {
    app_metadata: { ...prevMeta, is_superuser: role === "superuser" },
  });
}

/**
 * Create a confirmed sign-in account with a unique username, a role and module
 * access. The email address is optional: the auth record uses the deterministic
 * `<username>@prakashpump.local` address, so people sign in with the username
 * they were given and never need an inbox.
 */
export async function createLoginUser(input: {
  username: string;
  password: string;
  fullName: string;
  role: AppRole;
  modules: string[];
  contactEmail?: string | undefined;
}): Promise<{ userId: string; username: string }> {
  const username = normaliseUsername(input.username);
  if (!isValidUsername(username)) {
    throw new Error("Usernames need 3–32 characters: letters, numbers, dot, dash or underscore.");
  }

  const admin = await adminClient();
  const { data: taken, error: takenErr } = await admin
    .from("profiles")
    .select("id")
    .eq("username", username)
    .maybeSingle();
  if (takenErr) throw new Error(takenErr.message);
  if (taken) throw new Error(`The username "${username}" is already taken.`);

  const email = signInEmail(username);
  const { data: created, error } = await admin.auth.admin.createUser({
    email,
    password: input.password,
    email_confirm: true,
    user_metadata: { full_name: input.fullName, username },
    app_metadata: { modules: input.modules },
  });
  if (error || !created.user) throw new Error(error?.message ?? "Could not create the login");

  const userId = created.user.id;
  const contactEmail = input.contactEmail?.trim() || "";

  // The signup trigger normally creates the profile; upsert covers a database
  // where that trigger is missing and keeps the name and handle in sync.
  const { error: profileErr } = await admin
    .from("profiles")
    .upsert({ id: userId, full_name: input.fullName, email: contactEmail || email, username });
  if (profileErr) throw new Error(profileErr.message);

  await setUserRole(userId, input.role);
  return { userId, username };
}

/** Block or restore a sign-in, keeping profiles.account_status in step. */
export async function setUserActive(userId: string, active: boolean): Promise<void> {
  const admin = await adminClient();

  // A ban of ~100 years is Supabase's supported way to disable sign-in without
  // deleting the account; "none" lifts it again.
  const { error } = await admin.auth.admin.updateUserById(userId, {
    ban_duration: active ? "none" : "876000h",
  });
  if (error) throw new Error(error.message);

  const { error: profileErr } = await admin
    .from("profiles")
    .update({ account_status: active ? "Active" : "Disabled" })
    .eq("id", userId);
  if (profileErr) throw new Error(profileErr.message);
}

/** Employee ID, department, designation and account status on the profile. */
export async function setUserDetails(input: {
  userId: string;
  employeeId?: string | undefined;
  department?: string | undefined;
  designation?: string | undefined;
  accountStatus: "Active" | "Pending" | "Disabled";
}): Promise<void> {
  const admin = await adminClient();
  const { data: updated, error } = await admin
    .from("profiles")
    .update({
      employee_id: input.employeeId?.trim() || null,
      department: input.department?.trim() || null,
      designation: input.designation?.trim() || null,
      account_status: input.accountStatus,
    })
    .eq("id", input.userId)
    .select("id");

  if (error) {
    if (error.code === "23505") {
      throw new Error("That employee ID is already used by another account.");
    }
    throw new Error(error.message);
  }
  if (!updated || updated.length === 0) throw new Error("Unknown user");

  // Keep the sign-in ban in step with the status that was just saved, without
  // clobbering a "Pending" label (setUserActive would rewrite it to Active).
  const { error: banErr } = await admin.auth.admin.updateUserById(input.userId, {
    ban_duration: input.accountStatus === "Disabled" ? "876000h" : "none",
  });
  if (banErr) throw new Error(banErr.message);
}

/**
 * Permanently delete a sign-in. The profile and roles cascade, roster rows are
 * unlinked (team_members.user_id is set null) and ownership columns are cleared.
 * The last administrator cannot be removed.
 */
export async function deleteUserAccount(userId: string): Promise<void> {
  const admin = await adminClient();

  const { data: roles, error: rolesErr } = await admin
    .from("user_roles")
    .select("role")
    .eq("user_id", userId);
  if (rolesErr) throw new Error(rolesErr.message);

  if ((roles ?? []).some((r) => r.role === "superuser")) {
    throw new Error("Superusers cannot be deleted.");
  }

  if ((roles ?? []).some((r) => r.role === "admin")) {
    const { count, error } = await admin
      .from("user_roles")
      .select("user_id", { count: "exact", head: true })
      .eq("role", "admin")
      .neq("user_id", userId);
    if (error) throw new Error(error.message);
    if (!count) throw new Error("The last administrator cannot be deleted.");
  }

  const { error } = await admin.auth.admin.deleteUser(userId);
  if (error) throw new Error(error.message);
}

/**
 * Replace the module list on a user's app metadata (admin-only data) and, when
 * given, the ticketed Excel upload right stored on `user_module_access`.
 */
export async function setUserModules(
  userId: string,
  modules: string[],
  canUploadExcel?: boolean | undefined,
): Promise<void> {
  const admin = await adminClient();
  const { data, error } = await admin.auth.admin.getUserById(userId);
  if (error || !data.user) throw new Error(error?.message ?? "Unknown user");
  const { error: updateError } = await admin.auth.admin.updateUserById(userId, {
    app_metadata: { ...data.user.app_metadata, modules },
  });
  if (updateError) throw new Error(updateError.message);

  if (canUploadExcel !== undefined) {
    const { error: accessError } = await admin.from("user_module_access").upsert(
      {
        user_id: userId,
        can_upload_excel: canUploadExcel,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id" },
    );
    if (accessError) throw new Error(accessError.message);
  }
}
