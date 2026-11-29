/**
 * Google Ads connector: OAuth refresh-token flow against the Google Ads REST
 * API, campaign/day performance written to `channel_daily_metrics`.
 */
import type { ConnectorConfig, ConnectorTestResult } from "@/lib/connectors/types";
import {
  ConnectorError,
  fetchJson,
  googleAccessToken,
  requireField,
} from "@/lib/connectors/http.server";
import {
  failTest,
  numberOr,
  okTest,
  type ProviderSyncResult,
  type SyncContext,
} from "@/lib/connectors/shared.server";
import {
  pickCountry,
  replaceChannelDaily,
  resolveCampaign,
  type ChannelDay,
} from "@/lib/connectors/write.server";

const API_VERSION = "v21";
const API = `https://googleads.googleapis.com/${API_VERSION}`;

export const digitsOnly = (value: string) => value.replace(/\D/g, "");

function customerId(config: ConnectorConfig): string {
  const id = digitsOnly(requireField(config, "customerId", "Google Ads customer ID"));
  if (!id) throw new ConnectorError("Google Ads customer ID must contain digits.");
  return id;
}

async function headers(config: ConnectorConfig): Promise<Record<string, string>> {
  const token = await googleAccessToken(config);
  const developerToken = requireField(config, "developerToken", "Google Ads developer token");
  const result: Record<string, string> = {
    authorization: `Bearer ${token}`,
    "developer-token": developerToken,
  };
  const login = digitsOnly(config.loginCustomerId ?? "");
  if (login) result["login-customer-id"] = login;
  return result;
}

interface AccessibleCustomers {
  resourceNames?: string[];
}

interface CustomerNode {
  customer?: {
    id?: string;
    descriptiveName?: string;
    currencyCode?: string;
    timeZone?: string;
    manager?: boolean;
    status?: string;
  };
}

export async function test(config: ConnectorConfig): Promise<ConnectorTestResult> {
  try {
    const id = customerId(config);
    const requestHeaders = await headers(config);

    const accessible = await fetchJson<AccessibleCustomers>(
      `${API}/customers:listAccessibleCustomers`,
      {
        headers: requestHeaders,
      },
    ).catch((err: unknown) => {
      throw new ConnectorError(
        `${err instanceof Error ? err.message : "Could not list customers"} — check the developer token and OAuth scopes.`,
      );
    });

    const customer = await fetchJson<CustomerNode | CustomerNode[]>(`${API}/customers/${id}`, {
      headers: requestHeaders,
    });

    const node = (Array.isArray(customer) ? customer[0]?.customer : customer.customer) ?? undefined;
    const accessibleIds = (accessible.resourceNames ?? []).map(
      (name) => name.split("/").pop() ?? "",
    );
    const warnings: string[] = [];
    if (accessibleIds.length && !accessibleIds.includes(id) && !node?.manager) {
      warnings.push(
        `Customer ${id} is not in the list of directly accessible accounts; the call succeeded, so access is probably granted through a manager account.`,
      );
    }

    return okTest("Google Ads credentials verified.", {
      checks: [
        {
          label: "Developer token + OAuth",
          ok: true,
          detail: `${accessibleIds.length || "No"} accessible customer(s)`,
        },
        {
          label: "Customer account",
          ok: Boolean(node),
          detail: node
            ? `${node.descriptiveName ?? id} · ${node.currencyCode ?? "currency unknown"}`
            : "Customer not readable",
        },
      ],
      details: [
        { label: "Customer ID", value: id },
        { label: "Account name", value: node?.descriptiveName ?? "—" },
        { label: "Currency", value: node?.currencyCode ?? "—" },
        { label: "Time zone", value: node?.timeZone ?? "—" },
        { label: "Manager account", value: node?.manager ? "Yes" : "No" },
      ],
      warnings,
    });
  } catch (err) {
    return failTest(err instanceof Error ? err.message : "Google Ads test failed.");
  }
}

interface SearchRow {
  campaign?: { id?: string; name?: string; status?: string };
  segments?: { date?: string };
  metrics?: {
    costMicros?: string | number;
    impressions?: string | number;
    clicks?: string | number;
    conversions?: string | number;
  };
}

interface SearchResponse {
  results?: SearchRow[];
  nextPageToken?: string;
}

export async function sync(
  config: ConnectorConfig,
  context: SyncContext,
): Promise<ProviderSyncResult> {
  if (!context.campaigns.length) {
    throw new ConnectorError(
      "No campaigns exist yet, so Google Ads spend cannot be attributed to a campaign.",
    );
  }

  const id = customerId(config);
  const requestHeaders = { ...(await headers(config)), "content-type": "application/json" };
  const query = `
    SELECT campaign.id, campaign.name, campaign.status, segments.date,
           metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions
    FROM campaign
    WHERE segments.date BETWEEN '${context.from}' AND '${context.to}'
      AND campaign.status != 'REMOVED'
  `.trim();

  const results: SearchRow[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const body: Record<string, unknown> = { query, pageSize: 10_000 };
    if (pageToken) body["pageToken"] = pageToken;
    const response = await fetchJson<SearchResponse>(`${API}/customers/${id}/googleAds:search`, {
      method: "POST",
      headers: requestHeaders,
      body,
    });
    results.push(...(response.results ?? []));
    pageToken = response.nextPageToken;
    if (!pageToken) break;
  }

  const buckets = new Map<string, ChannelDay>();
  let skipped = 0;
  for (const row of results) {
    const date = row.segments?.date;
    if (!date) continue;
    const campaign = resolveCampaign(
      String(row.campaign?.id ?? ""),
      row.campaign?.name ?? "",
      context.campaigns,
      { platforms: ["google_ads", "google", "search"] },
    );
    if (!campaign) continue;
    const country = pickCountry(campaign, context.countryCodes, context.defaultCountry);
    if (!country) {
      skipped += 1;
      continue;
    }

    const key = `${campaign.id}|${date}|${country}`;
    const current =
      buckets.get(key) ??
      ({
        campaignId: campaign.id,
        countryCode: country,
        date,
        impressions: 0,
        clicks: 0,
        spend: 0,
        conversions: 0,
        leads: 0,
      } satisfies ChannelDay);
    current.impressions += numberOr(row.metrics?.impressions);
    current.clicks += numberOr(row.metrics?.clicks);
    current.spend += numberOr(row.metrics?.costMicros) / 1_000_000;
    current.conversions += numberOr(row.metrics?.conversions);
    buckets.set(key, current);
  }

  if (skipped) {
    context.warnings.push(
      `Google Ads: ${skipped} row(s) skipped because neither the campaign nor the account has a market in the Markets table.`,
    );
  }

  const rows = [...buckets.values()];
  if (!rows.length) {
    context.warnings.push(
      "Google Ads returned no campaign metrics for the last 30 days. A brand-new account can take a day to report.",
    );
    return {
      rows: [{ table: "channel_daily_metrics", count: 0 }],
      accountsLinked: 1,
      warnings: context.warnings,
      notes: [],
    };
  }

  const written = await replaceChannelDaily("google_ads", context.from, context.to, rows);
  const spend = rows.reduce((sum, row) => sum + row.spend, 0);
  const conversions = rows.reduce((sum, row) => sum + row.conversions, 0);

  return {
    rows: [{ table: "channel_daily_metrics", count: written }],
    accountsLinked: 1,
    warnings: context.warnings,
    notes: [
      `Spend ${spend.toFixed(2)} and ${Math.round(conversions)} conversion(s) across ${new Set(rows.map((row) => row.campaignId)).size} campaign(s).`,
    ],
  };
}
