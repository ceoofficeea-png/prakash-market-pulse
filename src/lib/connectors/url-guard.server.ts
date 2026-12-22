/**
 * Outbound URL guard for connector settings that an administrator can type
 * (website URL and telemetry/inquiry feed URL).
 *
 * The server must never fetch an arbitrary address supplied by a form. Only
 * the company's own website domains are allowed by default; set
 * CONNECTOR_ALLOWED_HOSTS (comma-separated domains) to add more. Private,
 * loopback and link-local hosts are always refused, and every redirect hop is
 * checked again so a public URL cannot bounce the server to an internal one.
 */

export class OutboundUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OutboundUrlError";
  }
}

const DEFAULT_ALLOWED_HOSTS = ["prakashpump.com"];

function envAllowedHosts(): string[] {
  const globalScope = globalThis as {
    process?: { env?: Record<string, string | undefined> };
  };
  const raw = globalScope.process?.env?.["CONNECTOR_ALLOWED_HOSTS"] ?? "";
  return raw
    .split(",")
    .map((host) => host.trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, ""))
    .filter((host) => host.length > 0);
}

export function allowedConnectorHosts(): string[] {
  return [...new Set([...DEFAULT_ALLOWED_HOSTS, ...envAllowedHosts()])];
}

const PRIVATE_IPV4 =
  /^(0\.|10\.|100\.(6[4-9]|[7-9]\d|1[0-2]\d)\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.0\.0\.|192\.168\.|198\.(1[89])\.|22[4-9]\.|23\d\.|24\d\.|25[0-5]\.)/;

function isPrivateHost(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "");
  if (
    bare === "localhost" ||
    bare === "0.0.0.0" ||
    bare === "::1" ||
    bare === "::" ||
    bare.endsWith(".localhost") ||
    bare.endsWith(".local") ||
    bare.endsWith(".internal") ||
    bare.endsWith(".home.arpa")
  ) {
    return true;
  }
  if (PRIVATE_IPV4.test(bare)) return true;
  if (/^f[cd][0-9a-f]{2}:/i.test(bare) || /^fe80:/i.test(bare) || /^::ffff:/i.test(bare)) {
    return true;
  }
  return false;
}

function hostMatchesAllowlist(host: string, allowlist: string[]): boolean {
  return allowlist.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/** Validate one outbound URL and return it normalised. */
export function assertAllowedConnectorUrl(input: string): URL {
  const trimmed = input.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new OutboundUrlError("The URL is not valid.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new OutboundUrlError("The URL must start with https:// or http://.");
  }
  if (url.username || url.password) {
    throw new OutboundUrlError("The URL must not contain a username or password.");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || isPrivateHost(host)) {
    throw new OutboundUrlError("The URL host is not allowed.");
  }
  const allowlist = allowedConnectorHosts();
  if (!hostMatchesAllowlist(host, allowlist)) {
    throw new OutboundUrlError(
      `The URL host "${host}" is not allowed. Only these hosts may be contacted: ${allowlist.join(", ")}.`,
    );
  }
  return url;
}

/** Fetch a URL, validating the start URL and every redirect target. */
export async function fetchGuarded(
  url: string,
  init: RequestInit = {},
  maxRedirects = 3,
): Promise<Response> {
  let current = assertAllowedConnectorUrl(url).toString();
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await fetch(current, { ...init, redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        throw new OutboundUrlError("The remote server returned a redirect without a location.");
      }
      const next = new URL(location, current).toString();
      current = assertAllowedConnectorUrl(next).toString();
      continue;
    }
    return response;
  }
  throw new OutboundUrlError("The remote server returned too many redirects.");
}
