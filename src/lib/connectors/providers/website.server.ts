/**
 * prakashpump.com connector: pulls the site's telemetry JSON into
 * `web_daily_metrics`, `web_pages` and `leads`.
 */
import type { ConnectorConfig, ConnectorTestResult } from "@/lib/connectors/types";
import { ConnectorError } from "@/lib/connectors/http.server";
import { fetchGuarded } from "@/lib/connectors/url-guard.server";
import { readTelemetryFeed } from "@/lib/connectors/feed.server";
import {
  describeError,
  failTest,
  okTest,
  type ProviderSyncResult,
  type SyncContext,
} from "@/lib/connectors/shared.server";
import {
  insertLeads,
  replaceWebDaily,
  resolveCampaign,
  upsertWebPages,
  type LeadCandidate,
  type WebDay,
} from "@/lib/connectors/write.server";

const SOURCE = "Website";
const DEFAULT_SITE = "https://www.prakashpump.com/";

async function readSite(url: string): Promise<{ status: number; title: string | null }> {
  let response: Response;
  try {
    response = await fetchGuarded(url, {
      headers: { accept: "text/html,application/xhtml+xml" },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    throw new ConnectorError(
      `Could not reach ${url} (${err instanceof Error ? err.message : "network error"}).`,
    );
  }
  const html = (await response.text()).slice(0, 200_000);
  const title = /<title[^>]*>([^<]{1,200})<\/title>/i.exec(html)?.[1]?.trim() ?? null;
  return { status: response.status, title };
}

export async function test(config: ConnectorConfig): Promise<ConnectorTestResult> {
  try {
    const site = config.handle?.trim() || DEFAULT_SITE;
    const page = await readSite(site);
    const warnings: string[] = [];
    let feedOk = false;
    let feedCounts = "Not configured";

    if (config.feedUrl?.trim()) {
      const feed = await readTelemetryFeed(config.feedUrl, config.apiKey, warnings);
      feedOk = true;
      feedCounts = `${feed.days.length} day(s) · ${feed.pages.length} page(s) · ${feed.leads.length} lead(s)`;
    } else {
      warnings.push(
        "No telemetry endpoint saved. Add the JSON endpoint your site exposes to ingest traffic and inquiries.",
      );
    }

    return okTest("Website reachable.", {
      checks: [
        {
          label: "Website",
          ok: page.status < 400,
          detail: `HTTP ${page.status}${page.title ? ` · ${page.title}` : ""}`,
        },
        { label: "Telemetry endpoint", ok: feedOk, detail: feedCounts },
      ],
      details: [
        { label: "URL", value: site },
        { label: "Title", value: page.title ?? "—" },
        { label: "Feed", value: config.feedUrl?.trim() || "—" },
      ],
      warnings,
    });
  } catch (err) {
    return failTest(describeError(err, "Website test failed."));
  }
}

export async function sync(
  config: ConnectorConfig,
  context: SyncContext,
): Promise<ProviderSyncResult> {
  if (!config.feedUrl?.trim()) {
    throw new ConnectorError(
      "No telemetry endpoint saved. Add the JSON endpoint that reports your website traffic and inquiries.",
    );
  }

  const feed = await readTelemetryFeed(config.feedUrl, config.apiKey, context.warnings);

  const days = new Map<string, WebDay>();
  for (const day of feed.days) {
    if (day.date < context.from || day.date > context.to) continue;
    const country = context.countryCodes.has(day.country) ? day.country : context.defaultCountry;
    if (!country) {
      context.warnings.push(
        `Website: traffic for ${day.date} could not be stored because no market is available.`,
      );
      continue;
    }
    const key = `${day.date}|${country}`;
    const current =
      days.get(key) ??
      ({
        date: day.date,
        countryCode: country,
        users: 0,
        newUsers: 0,
        sessions: 0,
        pageviews: 0,
        bounceRate: 0,
        avgSessionSec: 0,
        conversions: 0,
      } satisfies WebDay);

    const sessions = day.sessions;
    const previous = current.sessions;
    const total = previous + sessions;
    current.users += day.users;
    current.newUsers += day.newUsers;
    current.sessions = total;
    current.pageviews += day.pageviews;
    current.conversions += day.conversions;
    if (total > 0) {
      current.bounceRate = (current.bounceRate * previous + day.bounceRate * sessions) / total;
      current.avgSessionSec =
        (current.avgSessionSec * previous + day.avgSessionSec * sessions) / total;
    }
    days.set(key, current);
  }

  const rows = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  const daily = await replaceWebDaily(SOURCE, context.from, context.to, rows);
  if (!daily)
    context.warnings.push("The website feed returned no daily traffic inside the sync window.");

  const pages = feed.pages
    .slice()
    .sort((a, b) => b.pageviews - a.pageviews)
    .slice(0, 50)
    .map((page) => ({
      path: page.path,
      title: page.title,
      pageType: page.pageType,
      pageviews: page.pageviews,
      uniqueViews: page.uniqueViews,
      avgTimeSec: page.avgTimeSec,
      bounceRate: page.bounceRate,
      conversions: page.conversions,
    }));
  const pagesWritten = await upsertWebPages(pages);

  const candidates: LeadCandidate[] = [];
  for (const lead of feed.leads) {
    const country = context.countryCodes.has(lead.country) ? lead.country : context.defaultCountry;
    if (!country) continue;
    const matched = lead.campaignName
      ? resolveCampaign("", lead.campaignName, context.campaigns, {
          platforms: ["website", "google_ads"],
          fallback: false,
        })
      : undefined;
    const createdAt =
      lead.createdAt && Number.isFinite(Date.parse(lead.createdAt))
        ? new Date(lead.createdAt).toISOString()
        : new Date().toISOString();
    candidates.push({
      full_name: lead.fullName,
      company: lead.company,
      job_title: lead.jobTitle,
      email: lead.email,
      phone: lead.phone,
      country_code: country,
      industry: lead.industry,
      source: "Website",
      campaign_id: matched?.id ?? null,
      product_id: matched?.product_id ?? null,
      stage: "New",
      score: 65,
      created_at: createdAt,
      last_activity_at: createdAt,
    });
  }
  const leads = await insertLeads(candidates);

  if (!pagesWritten) context.warnings.push("The website feed returned no page rows.");
  if (!feed.leads.length) {
    context.warnings.push(
      "No catalog inquiries in the feed. Make sure the endpoint includes a leads array for contact and quote forms.",
    );
  }

  return {
    rows: [
      { table: "web_daily_metrics", count: daily },
      { table: "web_pages", count: pagesWritten },
      { table: "leads", count: leads },
    ],
    accountsLinked: 1,
    warnings: context.warnings,
    notes: [
      `${rows.reduce((sum, row) => sum + row.sessions, 0).toLocaleString()} sessions · ${pagesWritten} page(s) · ${leads} new inquir${leads === 1 ? "y" : "ies"}.`,
    ],
  };
}
