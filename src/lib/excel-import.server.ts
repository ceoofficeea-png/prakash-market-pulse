// Server-only: writes mapped Excel rows into the shared tables in batches.
// Runs with the service-role client after the caller's upload right is checked
// in `excel-import.functions.ts`.
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/integrations/supabase/types";
import {
  campaignCodeForName,
  classifySheet,
  mapCampaignRows,
  mapChannelRows,
  mapLeadRows,
  mapSocialRows,
  mapWebRows,
  type ImportCounts,
  type ImportResult,
  type RawSheet,
} from "@/lib/excel-import";

type Client = SupabaseClient<Database>;
const BATCH = 500;

function chunk<T>(rows: T[], size = BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

async function insertChunks<T>(
  client: Client,
  table: "channel_daily_metrics" | "social_posts" | "web_daily_metrics" | "leads",
  rows: T[],
): Promise<void> {
  for (const part of chunk(rows)) {
    const { error } = await client.from(table).insert(part as never);
    if (error) throw new Error(`${table}: ${error.message}`);
  }
}

export async function importMarketingWorkbook(sheets: RawSheet[]): Promise<ImportResult> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const admin = supabaseAdmin as Client;

  // Map every sheet once with the same rules the browser inspector used.
  const campaignRows = [];
  const channelRows = [];
  const socialRows = [];
  const webRows = [];
  const leadRows = [];
  const skipped: ImportCounts = {
    campaigns: 0,
    channel_daily_metrics: 0,
    social_posts: 0,
    web_daily_metrics: 0,
    leads: 0,
  };
  const warnings: string[] = [];

  for (const sheet of sheets) {
    const category = classifySheet(sheet.name);
    if (category === "campaigns") {
      const campaigns = mapCampaignRows(sheet.rows, sheet.name);
      const channels = mapChannelRows(sheet.rows, sheet.name);
      campaignRows.push(...campaigns.rows);
      channelRows.push(...channels.rows);
      skipped.campaigns += campaigns.skipped;
      skipped.channel_daily_metrics += channels.skipped;
    } else if (category === "social") {
      const mapped = mapSocialRows(sheet.rows, sheet.name);
      socialRows.push(...mapped.rows);
      skipped.social_posts += mapped.skipped;
    } else if (category === "web") {
      const mapped = mapWebRows(sheet.rows);
      webRows.push(...mapped.rows);
      skipped.web_daily_metrics += mapped.skipped;
    } else if (category === "leads") {
      const mapped = mapLeadRows(sheet.rows);
      leadRows.push(...mapped.rows);
      skipped.leads += mapped.skipped;
    } else if (category === "keywords") {
      warnings.push(`Sheet "${sheet.name}" (Search Keywords) was not written.`);
    } else {
      warnings.push(`Sheet "${sheet.name}" has an unrecognised format and was skipped.`);
    }
  }

  // Reference keys the rows point at.
  const [countriesRes, campaignsRes, accountsRes] = await Promise.all([
    admin.from("countries").select("code"),
    admin.from("campaigns").select("id, code"),
    admin.from("social_accounts").select("id, platform"),
  ]);
  if (countriesRes.error) throw new Error(countriesRes.error.message);
  if (campaignsRes.error) throw new Error(campaignsRes.error.message);
  if (accountsRes.error) throw new Error(accountsRes.error.message);

  const countryCodes = new Set((countriesRes.data ?? []).map((c) => c.code.toUpperCase()));
  const campaignIdByCode = new Map<string, number>();
  for (const c of campaignsRes.data ?? [])
    campaignIdByCode.set(c.code.trim().toUpperCase(), Number(c.id));

  const accountIdByPlatform = new Map<string, number>();
  for (const a of accountsRes.data ?? []) {
    const key = a.platform.toLowerCase();
    if (!accountIdByPlatform.has(key)) accountIdByPlatform.set(key, Number(a.id));
  }

  const counts: ImportCounts = {
    campaigns: 0,
    channel_daily_metrics: 0,
    social_posts: 0,
    web_daily_metrics: 0,
    leads: 0,
  };

  // Campaigns upsert on their unique code, so a re-import updates them.
  for (const part of chunk(campaignRows)) {
    const { error } = await admin.from("campaigns").upsert(part, { onConflict: "code" });
    if (error) throw new Error(`campaigns: ${error.message}`);
    counts.campaigns += part.length;
  }
  if (counts.campaigns > 0) {
    const { data: fresh, error } = await admin.from("campaigns").select("id, code");
    if (error) throw new Error(error.message);
    for (const c of fresh ?? []) campaignIdByCode.set(c.code.trim().toUpperCase(), Number(c.id));
  }

  const validChannels = [];
  for (const row of channelRows) {
    const rawKey = row.campaign_code.toUpperCase();
    const campaignId =
      campaignIdByCode.get(rawKey) ?? campaignIdByCode.get(campaignCodeForName(row.campaign_code));
    if (!campaignId || !countryCodes.has(row.country_code)) {
      skipped.channel_daily_metrics += 1;
      continue;
    }
    validChannels.push({
      date: row.date,
      campaign_id: campaignId,
      country_code: row.country_code,
      platform: row.platform,
      impressions: row.impressions,
      clicks: row.clicks,
      spend: row.spend,
      conversions: row.conversions,
      leads: row.leads,
      revenue: row.revenue,
    });
  }
  await insertChunks(admin, "channel_daily_metrics", validChannels);
  counts.channel_daily_metrics = validChannels.length;
  if (validChannels.length < channelRows.length) {
    warnings.push(
      `${channelRows.length - validChannels.length} ad daily rows were skipped: unknown campaign code or country.`,
    );
  }

  const validSocial = [];
  for (const row of socialRows) {
    const accountId = accountIdByPlatform.get(row.platform);
    const country =
      row.country_code && countryCodes.has(row.country_code) ? row.country_code : null;
    if (!accountId) {
      skipped.social_posts += 1;
      continue;
    }
    validSocial.push({
      account_id: accountId,
      platform: row.platform,
      country_code: country,
      published_at: row.published_at,
      content: row.content,
      format: row.format,
      status: row.status,
      impressions: row.impressions,
      reach: row.reach,
      engagements: row.engagements,
      likes: row.likes,
      comments: row.comments,
      shares: row.shares,
      clicks: row.clicks,
      video_views: row.video_views,
    });
  }
  await insertChunks(admin, "social_posts", validSocial);
  counts.social_posts = validSocial.length;
  if (validSocial.length < socialRows.length) {
    warnings.push(
      `${socialRows.length - validSocial.length} social rows were skipped: no linked account for that platform.`,
    );
  }

  const validWeb = webRows
    .filter((row) => countryCodes.has(row.country_code.toUpperCase()))
    .map((row) => ({ ...row, country_code: row.country_code.toUpperCase() }));
  await insertChunks(admin, "web_daily_metrics", validWeb);
  counts.web_daily_metrics = validWeb.length;
  if (validWeb.length < webRows.length) {
    skipped.web_daily_metrics += webRows.length - validWeb.length;
    warnings.push(
      `${webRows.length - validWeb.length} web rows were skipped: unknown country code.`,
    );
  }

  const validLeads = leadRows
    .filter((row) => countryCodes.has(row.country_code.toUpperCase()))
    .map((row) => ({ ...row, country_code: row.country_code.toUpperCase() }));
  await insertChunks(admin, "leads", validLeads);
  counts.leads = validLeads.length;
  if (validLeads.length < leadRows.length) {
    skipped.leads += leadRows.length - validLeads.length;
    warnings.push(
      `${leadRows.length - validLeads.length} lead rows were skipped: unknown country code.`,
    );
  }

  return { counts, skipped, warnings };
}
