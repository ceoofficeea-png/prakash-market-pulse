/**
 * Strict outbound URL guard for connector requests.
 *
 * Only the company's own HTTPS website is allowed:
 *   https://prakashpump.com
 *   https://*.prakashpump.com
 *
 * Every request and every redirect hop is validated with the same shared
 * function. Environment variables cannot add hosts. HTTP, non-443 ports, IP
 * literals, localhost, private/link-local ranges, embedded credentials and
 * lookalike domains are refused. Redirects are handled manually and a redirect
 * to a different origin is rejected before any request is made.
 */

export class OutboundUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OutboundUrlError";
  }
}

const DEFAULT_ALLOWED_HOSTS = ["prakashpump.com"] as const;

/** Only the fixed company allowlist. Environment variables are ignored. */
export function allowedConnectorHosts(): string[] {
  return [...DEFAULT_ALLOWED_HOSTS];
}

const IPV4_LITERAL = /^\d{1,3}(\.\d{1,3}){3}$/;
const PRIVATE_IPV4 =
  /^(0\.|10\.|100\.(6[4-9]|[7-9]\d|1[0-2]\d)\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.0\.0\.|192\.168\.|198\.(1[89])\.|22[4-9]\.|23\d\.|24\d\.|25[0-5]\.)/;

function isIpLiteral(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "");
  return IPV4_LITERAL.test(bare) || bare.includes(":");
}

function isPrivateHost(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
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

/** Exact company domain or one of its subdomains. Lookalikes are rejected. */
function hostMatchesAllowlist(host: string): boolean {
  return DEFAULT_ALLOWED_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/** Validate one outbound URL and return it normalised. */
export function assertAllowedConnectorUrl(input: string): URL {
  const trimmed = typeof input === "string" ? input.trim() : "";
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new OutboundUrlError("The URL is not valid.");
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new OutboundUrlError("The URL is not valid.");
  }
  if (url.protocol !== "https:") {
    throw new OutboundUrlError("The URL must start with https://.");
  }
  if (url.username || url.password) {
    throw new OutboundUrlError("The URL must not contain a username or password.");
  }
  // URL normalises an explicit :443 to an empty port. Any other port is refused.
  if (url.port && url.port !== "443") {
    throw new OutboundUrlError("The URL must use port 443.");
  }
  const rawHost = url.hostname.toLowerCase();
  if (rawHost.startsWith("[") || rawHost.includes(":")) {
    throw new OutboundUrlError("IP addresses are not allowed.");
  }
  const host = rawHost.replace(/\.+$/, "");
  if (!host || host === "localhost" || isPrivateHost(host) || isIpLiteral(host)) {
    throw new OutboundUrlError("The URL host is not allowed.");
  }
  if (!hostMatchesAllowlist(host)) {
    throw new OutboundUrlError(
      `The URL host "${host}" is not allowed. Only https://prakashpump.com and its subdomains may be contacted.`,
    );
  }
  return url;
}

function withoutCredentials(headers: HeadersInit | undefined): Headers {
  const out = new Headers(headers);
  out.delete("authorization");
  out.delete("cookie");
  out.delete("proxy-authorization");
  return out;
}

/** Fetch a URL, validating the start URL and every redirect target. */
export async function fetchGuarded(
  url: string,
  init: RequestInit = {},
  maxRedirects = 3,
): Promise<Response> {
  const start = assertAllowedConnectorUrl(url);
  const allowedOrigin = start.origin;
  let current = start.toString();

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await fetch(current, { ...init, redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        throw new OutboundUrlError("The remote server returned a redirect without a location.");
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, current);
      } catch {
        throw new OutboundUrlError("The remote server returned an invalid redirect location.");
      }
      const next = assertAllowedConnectorUrl(nextUrl.toString());
      if (next.origin !== allowedOrigin) {
        // Never forward credentials or the request to another origin.
        throw new OutboundUrlError("Redirects to a different origin are not allowed.");
      }
      // 303 redirects change the method to GET; drop the body and auth header.
      if (response.status === 303) {
        init = { ...init, method: "GET", body: null, headers: withoutCredentials(init.headers) };
      }
      current = next.toString();
      continue;
    }
    return response;
  }
  throw new OutboundUrlError("The remote server returned too many redirects.");
}
