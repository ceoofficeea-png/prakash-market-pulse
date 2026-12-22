/**
 * HTTP helpers for every connector: one timeout, one error shape, and the
 * Google OAuth refresh used by Ads, GA4 and YouTube analytics.
 */
import type { ConnectorConfig } from "@/lib/connectors/types";
import { fetchGuarded, OutboundUrlError } from "@/lib/connectors/url-guard.server";

export class ConnectorError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "ConnectorError";
    this.status = status;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nestedMessage(body: unknown): string | null {
  if (!isRecord(body)) return null;
  const error = body["error"];
  if (isRecord(error)) {
    for (const key of ["error_user_msg", "message", "description", "detail"]) {
      const value = error[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    const errors = error["errors"];
    if (Array.isArray(errors) && errors.length) {
      const first = errors[0];
      if (isRecord(first) && typeof first["message"] === "string") return first["message"];
    }
  }
  if (typeof body["debug_message"] === "string" && body["debug_message"].trim()) {
    return body["debug_message"].trim();
  }
  for (const key of ["message", "error_description", "detail"]) {
    const value = body[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

export function describeApiError(body: unknown, status: number, host: string): string {
  const message = nestedMessage(body);
  if (message) return message;
  if (typeof body === "string" && body.trim()) return body.trim().slice(0, 400);
  return `${host} returned HTTP ${status}.`;
}

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  /** Apply the outbound host allowlist and validate each redirect hop. */
  guarded?: boolean;
}

export async function fetchJson<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const host = new URL(url).host;
  const headers: Record<string, string> = { accept: "application/json", ...options.headers };
  let payload: string | undefined;
  if (options.body !== undefined) {
    headers["content-type"] = headers["content-type"] ?? "application/json";
    payload = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
  }

  let response: Response;
  try {
    const init: RequestInit = {
      method: options.method ?? "GET",
      headers,
      ...(payload === undefined ? {} : { body: payload }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
    };
    response = options.guarded ? await fetchGuarded(url, init) : await fetch(url, init);
  } catch (err) {
    if (err instanceof OutboundUrlError) throw new ConnectorError(err.message);
    throw new ConnectorError(
      `Could not reach ${host} (${
        err instanceof Error ? err.message : "network error"
      }). The server could not complete the request.`,
    );
  }

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!response.ok) {
    throw new ConnectorError(describeApiError(parsed, response.status, host), response.status);
  }
  return parsed as T;
}

/** Fetch an image server-side and re-serve it as a data URL (TikTok avatars). */
export async function imageAsDataUrl(url: string, maxBytes = 400_000): Promise<string | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return null;
    const type = response.headers.get("content-type") ?? "image/jpeg";
    if (!type.startsWith("image/")) return null;
    const buffer = await response.arrayBuffer();
    if (!buffer.byteLength || buffer.byteLength > maxBytes) return null;
    return `data:${type};base64,${Buffer.from(buffer).toString("base64")}`;
  } catch {
    return null;
  }
}

export function requireField(
  config: ConnectorConfig,
  key: keyof ConnectorConfig,
  label: string,
): string {
  const value = config[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new ConnectorError(`${label} is required.`);
  }
  return value.trim();
}

/** Exchange a Google refresh token for a short-lived access token. */
export async function googleAccessToken(config: ConnectorConfig): Promise<string> {
  const clientId = requireField(config, "clientId", "Google OAuth client ID");
  const clientSecret = requireField(config, "clientSecret", "Google OAuth client secret");
  const refreshToken = requireField(config, "refreshToken", "Google refresh token");

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(20_000),
  });

  const body = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    throw new ConnectorError(describeApiError(body, response.status, "Google OAuth"));
  }
  const token = isRecord(body) ? body["access_token"] : null;
  if (typeof token !== "string" || !token) {
    throw new ConnectorError("Google OAuth returned no access token.");
  }
  return token;
}
