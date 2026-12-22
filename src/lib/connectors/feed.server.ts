/**
 * Reader for the telemetry/inquiry JSON feed used by the website and WhatsApp
 * connectors. The feed is hosted by the site itself, so the dashboard pulls it
 * instead of requiring an inbound webhook endpoint here.
 */
import { ConnectorError, fetchJson, isRecord } from "@/lib/connectors/http.server";
import { numberOr, stringOr } from "@/lib/connectors/shared.server";

export interface FeedLead {
  email: string;
  fullName: string;
  company: string;
  jobTitle: string;
  phone: string | null;
  country: string;
  industry: string;
  campaignName: string;
  message: string;
  createdAt: string | null;
}

export interface FeedDay {
  date: string;
  users: number;
  newUsers: number;
  sessions: number;
  pageviews: number;
  bounceRate: number;
  avgSessionSec: number;
  conversions: number;
  country: string;
  source: string;
}

export interface FeedPage {
  path: string;
  title: string;
  pageType: string;
  pageviews: number;
  uniqueViews: number;
  avgTimeSec: number;
  bounceRate: number;
  conversions: number;
}

export interface TelemetryFeed {
  days: FeedDay[];
  pages: FeedPage[];
  leads: FeedLead[];
}

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export async function readTelemetryFeed(
  url: string | undefined,
  key: string | undefined,
  warnings: string[],
): Promise<TelemetryFeed> {
  if (!url?.trim()) {
    throw new ConnectorError("A telemetry feed URL is required to ingest website data.");
  }
  if (!/^https?:\/\//i.test(url.trim())) {
    throw new ConnectorError("The telemetry feed URL must start with http:// or https://.");
  }

  const headers: Record<string, string> = { accept: "application/json" };
  const token = key?.trim();
  if (token) headers["authorization"] = `Bearer ${token}`;

  const body = await fetchJson<unknown>(url.trim(), {
    headers,
    timeoutMs: 25_000,
    guarded: true,
  });
  if (!isRecord(body)) {
    throw new ConnectorError("The telemetry feed did not return a JSON object.");
  }

  if (
    !Array.isArray(body["days"]) &&
    !Array.isArray(body["pages"]) &&
    !Array.isArray(body["leads"])
  ) {
    warnings.push(
      "The telemetry feed returned JSON but no days, pages or leads arrays; nothing could be ingested.",
    );
  }

  const days: FeedDay[] = [];
  for (const raw of asArray(body["days"]).slice(0, 400)) {
    if (!isRecord(raw)) continue;
    const date = stringOr(raw["date"]).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    days.push({
      date,
      users: numberOr(raw["users"]),
      newUsers: numberOr(raw["newUsers"]),
      sessions: numberOr(raw["sessions"]),
      pageviews: numberOr(raw["pageviews"]),
      bounceRate: numberOr(raw["bounceRate"]),
      avgSessionSec: numberOr(raw["avgSessionSec"]),
      conversions: numberOr(raw["conversions"]),
      country: stringOr(raw["country"], "IN").toUpperCase(),
      source: stringOr(raw["source"], "Website"),
    });
  }

  const pages: FeedPage[] = [];
  for (const raw of asArray(body["pages"]).slice(0, 200)) {
    if (!isRecord(raw)) continue;
    const path = stringOr(raw["path"]);
    if (!path) continue;
    pages.push({
      path,
      title: stringOr(raw["title"], path),
      pageType: stringOr(raw["pageType"], "Landing"),
      pageviews: numberOr(raw["pageviews"]),
      uniqueViews: numberOr(raw["uniqueViews"]),
      avgTimeSec: numberOr(raw["avgTimeSec"]),
      bounceRate: numberOr(raw["bounceRate"]),
      conversions: numberOr(raw["conversions"]),
    });
  }

  const leads: FeedLead[] = [];
  for (const raw of asArray(body["leads"]).slice(0, 500)) {
    if (!isRecord(raw)) continue;
    const email = stringOr(raw["email"]).trim().toLowerCase();
    if (!email || !email.includes("@")) continue;
    leads.push({
      email,
      fullName: stringOr(raw["fullName"], "Unknown"),
      company: stringOr(raw["company"], "Unknown"),
      jobTitle: stringOr(raw["jobTitle"], "Not provided"),
      phone: stringOr(raw["phone"]) || null,
      country: stringOr(raw["country"], "IN").toUpperCase(),
      industry: stringOr(raw["industry"], "Pumps"),
      campaignName: stringOr(raw["campaignName"]),
      message: stringOr(raw["message"]),
      createdAt: stringOr(raw["createdAt"]) || null,
    });
  }

  return { days, pages, leads };
}
