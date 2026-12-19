import { supabase } from "@/integrations/supabase/client";

/** Browser key that holds the current tab's active-session token. */
export const SESSION_TOKEN_KEY = "pmp_session_token";

export const SESSION_LOCKED_MESSAGE =
  "This account is currently active on another device or browser. Simultaneous logins are disabled. Please sign out from your active device or wait 5 minutes.";

export const SESSION_ENDED_MESSAGE =
  "Your session has ended or was terminated by an administrator.";

export function getSessionToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(SESSION_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setSessionToken(token: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SESSION_TOKEN_KEY, token);
  } catch {
    // Storage can be blocked; the session still works for this page load.
  }
}

export function clearSessionToken(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {
    // Nothing to clear.
  }
}

function newSessionToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  // Fallback for browsers without randomUUID.
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Reads the lock answer from `check_user_active_session`. The RPC returns a
 * boolean in this repo's migration; an object or a one-row table with
 * `is_locked` is accepted too, so an older function shape cannot slip through.
 */
export function isLockedResult(data: unknown): boolean {
  if (typeof data === "boolean") return data;
  if (Array.isArray(data)) return isLockedResult(data[0]);
  if (data && typeof data === "object" && "is_locked" in data) {
    return (data as { is_locked?: unknown }).is_locked === true;
  }
  return false;
}

export type StartSessionResult =
  | { ok: true; token: string }
  | { ok: false; reason: "locked" }
  | { ok: false; reason: "error"; message: string };

/**
 * Called right after a password sign-in. Blocks a second concurrent sign-in,
 * otherwise records this browser's session and stores its token.
 */
export async function startActiveSession(userId: string): Promise<StartSessionResult> {
  const token = newSessionToken();
  const { data, error } = await supabase.rpc("check_user_active_session", { _user_id: userId });
  if (error) return { ok: false, reason: "error", message: error.message };
  if (isLockedResult(data)) {
    clearSessionToken();
    return { ok: false, reason: "locked" };
  }

  const userAgent = typeof navigator !== "undefined" ? navigator.userAgent : null;
  const { error: insertError } = await supabase.from("user_active_sessions").insert({
    user_id: userId,
    session_token: token,
    user_agent: userAgent,
    is_active: true,
    last_active_at: new Date().toISOString(),
  });
  if (insertError) {
    clearSessionToken();
    return { ok: false, reason: "error", message: insertError.message };
  }

  setSessionToken(token);
  return { ok: true, token };
}

/**
 * Heartbeat for the authenticated layout. Returns false only when the server
 * says the session is no longer active; a missing token or a network error
 * keeps the user signed in.
 */
export async function heartbeatActiveSession(): Promise<boolean> {
  const token = getSessionToken();
  if (!token) return true;
  const { data, error } = await supabase.rpc("heartbeat_user_session", {
    _session_token: token,
  });
  if (error) return true;
  return data !== false;
}

/** Free the account on sign-out: deactivate the row, then drop the token. */
export async function endActiveSession(): Promise<void> {
  const token = getSessionToken();
  if (!token) return;
  try {
    await supabase.rpc("deactivate_user_session", { _session_token: token });
  } catch {
    // Sign-out must still finish if the release call fails.
  } finally {
    clearSessionToken();
  }
}
