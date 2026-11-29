/**
 * Snapchat connector: Snap Marketing API spend and swipe-ups into
 * `channel_daily_metrics`. Organic story/subscriber metrics need Snapchat's
 * Public Profile API, which is partner-only, so the sync says so rather than
 * inventing numbers.
 */
import type { ConnectorConfig, ConnectorTestResult } from "@/lib/connectors/types";
import { ConnectorError, fetchJson, requireField } from "@/lib/connectors/http.server";
import {
  dayOf,
  describeError,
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

const API = "https://adsapi.snapchat.com/v1";
const PLATFORM = "snapchat";

interface SnapEnvelope {
  request_status?: string;
  debug_message?: string;
  me?: { id?: string; display_name?: string; email?: string }[];
  adaccounts?: { adaccount?: { id?: string; name?: string; currency?: string; status?: string } }[];
  adaccount?: { id?: string; name?: string; currency?: string; status?: string };
  total_stats?: {
    start_time?: string;
    end_time?: string;
    stats?: Record<string, unknown>;
  }[];
}

function authHeaders(config: ConnectorConfig): Record<string, string> {
  const token = requireField(config, "accessToken", "Snapchat access token");
  return { authorization: `Bearer ${token}` };
}

function checkStatus(body: SnapEnvelope, action: string): void {
  const status = body.request_status;
  if (status && status !== "SUCCESS") {
    throw new ConnectorError(`${action}: ${body.debug_message ?? status}`);
  }
}

export async function test(config: ConnectorConfig): Promise<ConnectorTestResult> {
  try {
    const headers = authHeaders(config);
    const me = await fetchJson<SnapEnvelope>(`${API}/me`, { headers });
    checkStatus(me, "Snapchat profile");

    const identity = me.me?.[0];
    const adAccountId = config.adAccountId?.trim();
    const warnings: string[] = [];

    let adAccount: SnapEnvelope["adaccount"] = undefined;
    if (adAccountId) {
      const account = await fetchJson<SnapEnvelope>(
        `${API}/adaccounts/${encodeURIComponent(adAccountId)}`,
        {
          headers,
        },
      );
      checkStatus(account, "Snapchat ad account");
      adAccount = account.adaccount;
    } else {
      warnings.push("No Snapchat ad account ID saved, so ad spend will not be ingested.");
    }

    return okTest("Snapchat credentials verified.", {
      checks: [
        {
          label: "Marketing API token",
          ok: true,
          detail: identity?.display_name ?? "Token accepted",
        },
        {
          label: "Ad account",
          ok: Boolean(adAccount),
          detail: adAccount
            ? `${adAccount.name ?? adAccount.id} · ${adAccount.currency ?? ""}`.trim()
            : "Not configured",
        },
      ],
      details: [
        { label: "Account", value: identity?.display_name ?? "—" },
        { label: "Ad account", value: adAccount?.name ?? adAccountId ?? "—" },
        { label: "Currency", value: adAccount?.currency ?? "—" },
        { label: "Status", value: adAccount?.status ?? "—" },
      ],
      warnings: [
        ...warnings,
        "Organic Story views and subscriber counts need the partner-only Public Profile API; ads data syncs without it.",
      ],
    });
  } catch (err) {
    return failTest(describeError(err, "Snapchat test failed."));
  }
}

/** Snapchat reports money in micro-currency (1/1,000,000). */
const fromMicro = (value: unknown) => numberOr(value) / 1_000_000;

export async function sync(
  config: ConnectorConfig,
  context: SyncContext,
): Promise<ProviderSyncResult> {
  const headers = authHeaders(config);
  const adAccountId = config.adAccountId?.trim();
  const rows: ChannelDay[] = [];
  const notes: string[] = [];

  if (adAccountId) {
    if (!context.campaigns.length) {
      context.warnings.push("No campaigns exist yet, so Snapchat spend could not be attributed.");
    } else {
      const stats = await fetchJson<SnapEnvelope>(
        `${API}/adaccounts/${encodeURIComponent(adAccountId)}/stats?granularity=DAY&start_time=${context.from}&end_time=${context.to}&fields=spend,impressions,swipes`,
        { headers },
      );
      checkStatus(stats, "Snapchat stats");

      const campaign = resolveCampaign("", "snapchat", context.campaigns, {
        platforms: ["snapchat", "snap_ads"],
      });
      const country = pickCountry(campaign, context.countryCodes, context.defaultCountry);
      const buckets = new Map<string, ChannelDay>();
      let skipped = 0;

      for (const point of stats.total_stats ?? []) {
        const date = dayOf(point.start_time);
        if (!date || !campaign) continue;
        if (!country) {
          skipped += 1;
          continue;
        }
        const spend = fromMicro(point.stats?.["spend"]);
        const impressions = numberOr(point.stats?.["impressions"]);
        const swipes = numberOr(point.stats?.["swipes"]);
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
        current.spend += spend;
        current.impressions += impressions;
        current.clicks += swipes;
        current.conversions += swipes;
        current.leads += swipes;
        buckets.set(key, current);
      }

      if (skipped) {
        context.warnings.push(
          `Snapchat: ${skipped} day(s) skipped because no market is available for the campaign.`,
        );
      }

      rows.push(...buckets.values());
      if (!rows.length) {
        context.warnings.push("Snapchat returned no ad statistics for the last 30 days.");
      } else {
        const spend = rows.reduce((sum, row) => sum + row.spend, 0);
        notes.push(
          `Ad spend ${spend.toFixed(2)} across ${new Set(rows.map((row) => row.date)).size} day(s).`,
        );
      }
    }
  } else {
    context.warnings.push("No Snapchat ad account ID saved, so ad spend was skipped.");
  }

  const adRows = await replaceChannelDaily(PLATFORM, context.from, context.to, rows);

  // Organic story views and subscribers are only exposed by Snapchat's
  // partner-only Public Profile API. Writing a zeroed row would look like real
  // data, so the connector reports the limitation instead.
  context.warnings.push(
    "Snapchat organic metrics (story views, subscribers) need partner Public Profile API access and were not ingested.",
  );

  return {
    rows: [{ table: "channel_daily_metrics", count: adRows }],
    accountsLinked: adAccountId ? 1 : 0,
    warnings: context.warnings,
    notes,
  };
}
