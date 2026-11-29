/**
 * GA4 connector: Data API reports into `web_daily_metrics` and `web_pages`.
 */
import type { ConnectorConfig, ConnectorTestResult } from "@/lib/connectors/types";
import {
  ConnectorError,
  fetchJson,
  googleAccessToken,
  requireField,
} from "@/lib/connectors/http.server";
import {
  describeError,
  failTest,
  numberOr,
  okTest,
  stringOr,
  type ProviderSyncResult,
  type SyncContext,
} from "@/lib/connectors/shared.server";
import {
  replaceWebDaily,
  type WebDay,
  type WebPageInput,
  upsertWebPages,
} from "@/lib/connectors/write.server";

const DATA_API = "https://analyticsdata.googleapis.com/v1beta";
export const GA4_SOURCE = "GA4";

function propertyId(config: ConnectorConfig): string {
  const id = requireField(config, "propertyId", "GA4 property ID").replace(/\D/g, "");
  if (!id)
    throw new ConnectorError("GA4 property ID is the numeric property, not the G- measurement ID.");
  return id;
}

interface ReportRow {
  dimensionValues?: { value?: string }[];
  metricValues?: { value?: string }[];
}

interface ReportResponse {
  rows?: ReportRow[];
  dimensionHeaders?: { name?: string }[];
  metricHeaders?: { name?: string }[];
}

const met = (row: ReportRow, index: number) => numberOr(row.metricValues?.[index]?.value);

async function runReport(
  config: ConnectorConfig,
  property: string,
  body: Record<string, unknown>,
): Promise<ReportResponse> {
  const token = await googleAccessToken(config);
  return fetchJson<ReportResponse>(`${DATA_API}/properties/${property}:runReport`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body,
  });
}

export async function test(config: ConnectorConfig): Promise<ConnectorTestResult> {
  try {
    const property = propertyId(config);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const report = await runReport(config, property, {
      dateRanges: [{ startDate: yesterday, endDate: yesterday }],
      metrics: [{ name: "activeUsers" }, { name: "sessions" }],
    });

    const row = report.rows?.[0];
    const activeUsers = met(row ?? {}, 0);
    const sessions = met(row ?? {}, 1);

    return okTest("GA4 credentials verified. Yesterday's report was read.", {
      checks: [
        { label: "OAuth refresh token", ok: true, detail: "Access token issued" },
        { label: "Data API report", ok: true, detail: "runReport answered" },
      ],
      details: [
        { label: "Property", value: property },
        { label: `Active users (${yesterday})`, value: String(activeUsers) },
        { label: `Sessions (${yesterday})`, value: String(sessions) },
      ],
      warnings:
        report.rows && report.rows.length === 0
          ? [
              "Yesterday's report was empty — normal for a property with low traffic or delayed processing.",
            ]
          : [],
    });
  } catch (err) {
    return failTest(describeError(err, "GA4 test failed."));
  }
}

export async function sync(
  config: ConnectorConfig,
  context: SyncContext,
): Promise<ProviderSyncResult> {
  const property = propertyId(config);

  const dailyReport = await runReport(config, property, {
    dateRanges: [{ startDate: context.from, endDate: context.to }],
    dimensions: [{ name: "date" }, { name: "country" }],
    metrics: [
      { name: "activeUsers" },
      { name: "newUsers" },
      { name: "sessions" },
      { name: "screenPageViews" },
      { name: "bounceRate" },
      { name: "averageSessionDuration" },
      { name: "conversions" },
    ],
    limit: "10000",
  });

  const days = new Map<string, WebDay>();
  let skipped = 0;
  for (const row of dailyReport.rows ?? []) {
    const rawDate = stringOr(row.dimensionValues?.[0]?.value);
    const date = /^\d{8}$/.test(rawDate)
      ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
      : null;
    if (!date) continue;

    const iso = stringOr(row.dimensionValues?.[1]?.value).toUpperCase();
    const country = context.countryCodes.has(iso) ? iso : context.defaultCountry;
    if (!country) {
      skipped += 1;
      continue;
    }

    const key = `${date}|${country}`;
    const current =
      days.get(key) ??
      ({
        date,
        countryCode: country,
        users: 0,
        newUsers: 0,
        sessions: 0,
        pageviews: 0,
        bounceRate: 0,
        avgSessionSec: 0,
        conversions: 0,
      } satisfies WebDay);

    // Average metrics are weighted by sessions so two countries on the same day
    // do not produce an average of averages.
    const sessions = met(row, 2);
    const previousSessions = current.sessions;
    current.users += met(row, 0);
    current.newUsers += met(row, 1);
    current.sessions += sessions;
    current.pageviews += met(row, 3);
    current.conversions += met(row, 6);
    const total = previousSessions + sessions;
    if (total > 0) {
      current.bounceRate = (current.bounceRate * previousSessions + met(row, 4) * sessions) / total;
      current.avgSessionSec =
        (current.avgSessionSec * previousSessions + met(row, 5) * sessions) / total;
    }
    days.set(key, current);
  }

  if (skipped) {
    context.warnings.push(
      `GA4: ${skipped} row(s) could not be mapped to a market; add the country under Markets or a default market is used.`,
    );
  }

  const rows = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  const daily = await replaceWebDaily(GA4_SOURCE, context.from, context.to, rows);

  const pagesReport = await runReport(config, property, {
    dateRanges: [{ startDate: context.from, endDate: context.to }],
    dimensions: [{ name: "pagePath" }, { name: "pageTitle" }],
    metrics: [
      { name: "screenPageViews" },
      { name: "totalUsers" },
      { name: "bounceRate" },
      { name: "averageSessionDuration" },
      { name: "conversions" },
    ],
    limit: "50",
  });

  const pages: WebPageInput[] = [];
  for (const row of pagesReport.rows ?? []) {
    const path = stringOr(row.dimensionValues?.[0]?.value);
    if (!path) continue;
    const pageviews = met(row, 0);
    pages.push({
      path: path.slice(0, 500),
      title: stringOr(row.dimensionValues?.[1]?.value) || path,
      pageType: pageTypeFor(path),
      pageviews,
      uniqueViews: met(row, 1),
      avgTimeSec: met(row, 3),
      bounceRate: met(row, 2),
      conversions: met(row, 4),
    });
    if (pages.length >= 50) break;
  }
  const pagesWritten = await upsertWebPages(pages);

  if (!rows.length) {
    context.warnings.push("GA4 returned no traffic for the last 30 days.");
  }

  return {
    rows: [
      { table: "web_daily_metrics", count: daily },
      { table: "web_pages", count: pagesWritten },
    ],
    accountsLinked: 1,
    warnings: context.warnings,
    notes: [
      `${rows.reduce((sum, row) => sum + row.sessions, 0).toLocaleString()} sessions and ${pagesWritten} landing page(s).`,
    ],
  };
}

function pageTypeFor(path: string): string {
  const value = path.toLowerCase();
  if (value === "/" || value.startsWith("/?")) return "Home";
  if (value.includes("product")) return "Product";
  if (value.includes("contact")) return "Contact";
  if (value.includes("blog") || value.includes("news")) return "Blog";
  if (value.includes("catalog") || value.includes("category")) return "Category";
  if (value.includes("thank")) return "Thank you";
  return "Landing";
}
