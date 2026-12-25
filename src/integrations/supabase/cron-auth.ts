/**
 * Scheduled-sync authentication.
 *
 * The endpoint requires the shared secret in the dedicated `x-sync-secret`
 * header. The secret comes from SYNC_CRON_SECRET. Comparison is constant-time
 * and the secret is never logged or returned in a response.
 */

export const SYNC_SECRET_HEADER = "x-sync-secret";

type EnvScope = { process?: { env?: Record<string, string | undefined> } };

function syncSecret(): string {
  const scope = globalThis as EnvScope;
  return (scope.process?.env?.["SYNC_CRON_SECRET"] ?? "").trim();
}

export async function authenticateCronRequest(request: Request): Promise<Response | null> {
  const expected = syncSecret();
  if (!expected) {
    return new Response("Server configuration error", { status: 500 });
  }

  const provided = (request.headers.get(SYNC_SECRET_HEADER) ?? "").trim();
  if (!provided) {
    return new Response("Unauthorized", { status: 401 });
  }

  const { createHash, timingSafeEqual } = await import("node:crypto");
  const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
  const matches = timingSafeEqual(digest(provided), digest(expected));
  if (!matches) {
    return new Response("Unauthorized", { status: 401 });
  }

  return null;
}
