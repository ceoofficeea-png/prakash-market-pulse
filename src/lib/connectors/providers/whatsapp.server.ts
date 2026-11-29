/**
 * WhatsApp Business (Cloud API) connector: conversation analytics into
 * `channel_daily_metrics`, and inquiries from the site's lead feed into `leads`.
 */
import type { ConnectorConfig, ConnectorTestResult } from "@/lib/connectors/types";
import { fetchJson, requireField } from "@/lib/connectors/http.server";
import { readTelemetryFeed } from "@/lib/connectors/feed.server";
import {
  dayOf,
  describeError,
  failTest,
  numberOr,
  okTest,
  stringOr,
  type ProviderSyncResult,
  type SyncContext,
} from "@/lib/connectors/shared.server";
import {
  insertLeads,
  pickCountry,
  replaceChannelDaily,
  resolveCampaign,
  type ChannelDay,
  type LeadCandidate,
} from "@/lib/connectors/write.server";

const GRAPH = "https://graph.facebook.com/v21.0";
const PLATFORM = "whatsapp";

interface PhoneNode {
  id?: string;
  display_phone_number?: string;
  verified_name?: string;
  quality_rating?: string;
  status?: string;
}

interface BusinessNode {
  id?: string;
  name?: string;
  currency?: string;
  message_template_namespace?: string;
}

interface AnalyticsPayload {
  conversation_analytics?: {
    data?: {
      data_points?: {
        start?: number;
        conversation?: number;
        conversation_type?: string;
        conversation_category?: string;
      }[];
    }[];
  };
  error?: { message?: string };
}

function headers(config: ConnectorConfig): Record<string, string> {
  return {
    authorization: `Bearer ${requireField(config, "accessToken", "WhatsApp access token")}`,
  };
}

export async function test(config: ConnectorConfig): Promise<ConnectorTestResult> {
  try {
    const phoneId = requireField(config, "phoneNumberId", "WhatsApp phone number ID");
    const businessId = requireField(config, "businessAccountId", "WhatsApp Business Account ID");
    const requestHeaders = headers(config);

    const phone = await fetchJson<PhoneNode>(
      `${GRAPH}/${encodeURIComponent(phoneId)}?fields=id,display_phone_number,verified_name,quality_rating,status`,
      { headers: requestHeaders },
    );
    const business = await fetchJson<BusinessNode>(
      `${GRAPH}/${encodeURIComponent(businessId)}?fields=id,name,currency`,
      { headers: requestHeaders },
    );

    return okTest("WhatsApp Cloud API credentials verified.", {
      checks: [
        {
          label: "Phone number",
          ok: Boolean(phone.id),
          detail: phone.verified_name ?? phone.id ?? "—",
        },
        {
          label: "Business account",
          ok: Boolean(business.id),
          detail: business.name ?? business.id ?? "—",
        },
        {
          label: "Inquiry feed",
          ok: Boolean(config.feedUrl),
          detail: config.feedUrl
            ? "Configured"
            : "Optional — inquiries arrive through your webhook feed",
        },
      ],
      details: [
        { label: "Display number", value: phone.display_phone_number ?? "—" },
        { label: "Verified name", value: phone.verified_name ?? "—" },
        { label: "Quality rating", value: phone.quality_rating ?? "—" },
        { label: "Business account", value: business.name ?? "—" },
        { label: "Currency", value: business.currency ?? "—" },
      ],
      warnings: [
        "The Cloud API cannot read inbound chats; pump inquiries are ingested from the inquiry feed your webhook writes.",
      ],
    });
  } catch (err) {
    return failTest(describeError(err, "WhatsApp test failed."));
  }
}

export async function sync(
  config: ConnectorConfig,
  context: SyncContext,
): Promise<ProviderSyncResult> {
  const requestHeaders = headers(config);
  const businessId = requireField(config, "businessAccountId", "WhatsApp Business Account ID");
  const notes: string[] = [];
  const rows: ChannelDay[] = [];

  const analytics = await fetchJson<AnalyticsPayload>(
    `${GRAPH}/${encodeURIComponent(businessId)}?fields=conversation_analytics.start(${context.from}).end(${context.to}).granularity(DAILY)`,
    { headers: requestHeaders },
  ).catch((err: unknown) => {
    context.warnings.push(
      `WhatsApp conversation analytics: ${describeError(err, "analytics request failed")}`,
    );
    return {} as AnalyticsPayload;
  });

  const campaign = resolveCampaign("", "whatsapp", context.campaigns, {
    platforms: ["whatsapp"],
  });
  const country = pickCountry(campaign, context.countryCodes, context.defaultCountry);

  const buckets = new Map<string, ChannelDay>();
  let responses = 0;
  for (const series of analytics.conversation_analytics?.data ?? []) {
    for (const point of series.data_points ?? []) {
      const date = point.start ? dayOf(new Date(point.start * 1000).toISOString()) : null;
      if (!date || !campaign || !country) continue;
      const conversations = numberOr(point.conversation);
      const isInquiry =
        stringOr(point.conversation_type).toUpperCase() === "SERVICE" ||
        stringOr(point.conversation_category).toUpperCase() === "SERVICE";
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
      current.conversions += conversations;
      current.clicks += conversations;
      if (isInquiry) current.leads += conversations;
      buckets.set(key, current);
      responses += 1;
    }
  }

  if (!campaign) {
    context.warnings.push(
      "No campaign exists to attribute WhatsApp conversations to, so conversation metrics were skipped.",
    );
  } else if (!country) {
    context.warnings.push(
      "No market is available to store WhatsApp conversations, so conversation metrics were skipped.",
    );
  } else if (!buckets.size) {
    context.warnings.push("WhatsApp returned no conversation analytics for the last 30 days.");
  } else {
    rows.push(...buckets.values());
    notes.push(
      `${rows.reduce((sum, row) => sum + row.conversions, 0).toLocaleString()} conversation(s) across ${responses} data point(s).`,
    );
    context.warnings.push(
      "The Cloud API does not expose first-response time, so it is reported here instead of being stored as a number.",
    );
  }

  const adRows = await replaceChannelDaily(PLATFORM, context.from, context.to, rows);

  let leads = 0;
  if (config.feedUrl?.trim()) {
    const feed = await readTelemetryFeed(config.feedUrl, config.apiKey, context.warnings);
    const candidates: LeadCandidate[] = [];
    for (const lead of feed.leads) {
      const code = context.countryCodes.has(lead.country) ? lead.country : context.defaultCountry;
      if (!code) continue;
      const matched = lead.campaignName
        ? resolveCampaign("", lead.campaignName, context.campaigns, {
            platforms: ["whatsapp"],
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
        country_code: code,
        industry: lead.industry,
        source: "WhatsApp Business",
        campaign_id: matched?.id ?? null,
        product_id: matched?.product_id ?? null,
        stage: "New",
        score: 60,
        created_at: createdAt,
        last_activity_at: createdAt,
      });
    }
    leads = await insertLeads(candidates);
    if (!leads) notes.push("No new WhatsApp inquiries in the feed.");
  } else {
    context.warnings.push(
      "No inquiry feed URL saved, so WhatsApp inquiries were not ingested. Add the endpoint your webhook writes to.",
    );
  }

  return {
    rows: [
      { table: "channel_daily_metrics", count: adRows },
      { table: "leads", count: leads },
    ],
    accountsLinked: 1,
    warnings: context.warnings,
    notes,
  };
}
