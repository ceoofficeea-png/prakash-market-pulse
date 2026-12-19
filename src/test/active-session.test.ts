import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
const insert = vi.fn();

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (...args: unknown[]) => rpc(...args),
    from: () => ({ insert: (...args: unknown[]) => insert(...args) }),
  },
}));

import {
  clearSessionToken,
  endActiveSession,
  getSessionToken,
  heartbeatActiveSession,
  isLockedResult,
  setSessionToken,
  SESSION_TOKEN_KEY,
  startActiveSession,
} from "@/lib/active-session";

describe("active session helpers", () => {
  beforeEach(() => {
    localStorage.clear();
    rpc.mockReset();
    insert.mockReset();
  });
  afterEach(() => {
    clearSessionToken();
    localStorage.clear();
  });

  it("reads the lock answer from a boolean, an object or a one-row table", () => {
    expect(isLockedResult(true)).toBe(true);
    expect(isLockedResult(false)).toBe(false);
    expect(isLockedResult({ is_locked: true })).toBe(true);
    expect(isLockedResult([{ is_locked: false }])).toBe(false);
    expect(isLockedResult(null)).toBe(false);
  });

  it("blocks a second sign-in when the account is active elsewhere", async () => {
    rpc.mockResolvedValue({ data: true, error: null });
    const result = await startActiveSession("user-1");
    expect(result).toEqual({ ok: false, reason: "locked" });
    expect(insert).not.toHaveBeenCalled();
    expect(getSessionToken()).toBeNull();
  });

  it("stores a token and records the active session when unlocked", async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    insert.mockResolvedValue({ error: null });
    const result = await startActiveSession("user-1");
    expect(result.ok).toBe(true);
    expect(insert).toHaveBeenCalledTimes(1);
    const token = getSessionToken();
    expect(token).toBeTruthy();
    expect(localStorage.getItem(SESSION_TOKEN_KEY)).toBe(token);
  });

  it("heartbeat returns false only when the server says the session is inactive", async () => {
    expect(await heartbeatActiveSession()).toBe(true); // no token stored
    setSessionToken("token-1");
    rpc.mockResolvedValue({ data: false, error: null });
    expect(await heartbeatActiveSession()).toBe(false);
    rpc.mockResolvedValue({ data: null, error: { message: "network" } });
    expect(await heartbeatActiveSession()).toBe(true);
  });

  it("sign-out deactivates the session and clears the token", async () => {
    setSessionToken("token-2");
    rpc.mockResolvedValue({ data: true, error: null });
    await endActiveSession();
    expect(rpc).toHaveBeenCalledWith("deactivate_user_session", { _session_token: "token-2" });
    expect(getSessionToken()).toBeNull();
  });
});
