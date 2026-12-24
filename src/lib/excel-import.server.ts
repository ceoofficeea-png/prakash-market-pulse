// Server-only: writes mapped Excel rows into the shared tables in batches.
// Runs with the service-role client after the caller's upload right is checked
// in `excel-import.functions.ts`.
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Json } from "@/integrations/supabase/types";
import {
  aggregateDate,
  campaignCodeForName,
  classifySheet,
  mapBusinessProfileRows,
  mapCampaignRows,
  mapChannelRows,
  mapCompetitorRows,
  mapExpenseRows,
  mapLeadRows,
  mapSeoAppearanceRows,
  mapSeoCountryRows,
  mapSeoDailyRows,
  mapSeoDeviceRows,
  mapSeoFilterRows,
  mapSeoPageRows,
  mapSeoQueryRows,
  mapSocialRows,
  mapWebPageRows,
  mapWebRows,
  isExpenseSheet,
  normalizeWorkbookRow,
  seoSheetKind,
  workbookMeta,
  type ImportCounts,
  type ImportResult,
  type RawSheet,
} from "@/lib/excel-import";
import { upsertSocialAccount, upsertWebPages } from "@/lib/connectors/write.server";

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

export async function importMarketingWorkbook(
  sheets: RawSheet[],
  options: { fileName?: string | undefined; importedBy?: string | undefined } = {},
): Promise<ImportResult> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const admin = supabaseAdmin as Client;

  // Map every sheet once with the same rules the browser inspector used.
  const campaignRows = [];
  const channelRows = [];
  const socialRows = [];
  const webRows = [];
  const webPageRows: ReturnType<typeof mapWebPageRows>["rows"] = [];
  const leadRows = [];
  const competitorRows: ReturnType<typeof mapCompetitorRows>["rows"] = [];
  const businessProfileRows: ReturnType<typeof mapBusinessProfileRows>["rows"] = [];
  const seoQueries = [];
  const seoDaily = [];
  const seoMetrics: ReturnType<typeof mapSeoPageRows>["rows"] = [];
  const expenseRows: ReturnType<typeof mapExpenseRows>["rows"] = [];
  const workbookRows: {
    sheet_name: string;
    provider: string;
    dataset: string;
    row_index: number;
    row_data: Json;
  }[] = [];
  const skipped: ImportCounts = {
    campaigns: 0,
    channel_daily_metrics: 0,
    social_posts: 0,
    web_daily_metrics: 0,
    web_pages: 0,
    leads: 0,
    seo_keywords: 0,
    seo_metrics: 0,
    expenses: 0,
    competitors: 0,
    business_profiles: 0,
    workbook_rows: 0,
  };
  const warnings: string[] = [];
  const sheetSummary: { sheet: string; category: string; rows: number; provider: string }[] = [];

  for (const sheet of sheets) {
    const category = classifySheet(sheet.name);
    const meta = workbookMeta(sheet.name);
    let rawCount = 0;
    sheet.rows.forEach((row, index) => {
      const hasValue = Object.values(row).some(
        (v) => v !== null && v !== undefined && String(v).trim() !== "",
      );
      if (!hasValue) return;
      rawCount += 1;
      workbookRows.push({
        sheet_name: sheet.name,
        provider: meta.provider,
        dataset: meta.dataset,
        row_index: index,
        row_data: normalizeWorkbookRow(row) as Json,
      });
    });
    sheetSummary.push({
      sheet: sheet.name,
      category,
      rows: rawCount,
      provider: meta.provider,
    });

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
      const mapped = mapWebRows(sheet.rows, sheet.name);
      webRows.push(...mapped.rows);
      skipped.web_daily_metrics += mapped.skipped;
      if (/landing/i.test(sheet.name)) {
        const pages = mapWebPageRows(sheet.rows);
        webPageRows.push(...pages.rows);
        skipped.web_pages += pages.skipped;
      }
    } else if (category === "leads") {
      const mapped = mapLeadRows(sheet.rows);
      leadRows.push(...mapped.rows);
      skipped.leads += mapped.skipped;
      if (/business\s*profile/i.test(sheet.name)) {
        const profiles = mapBusinessProfileRows(sheet.rows);
        businessProfileRows.push(...profiles.rows);
        skipped.business_profiles += profiles.skipped;
      }
      if (/whatsapp\s*campaign/i.test(sheet.name)) {
        const campaigns = mapCampaignRows(sheet.rows, sheet.name);
        campaignRows.push(...campaigns.rows);
        skipped.campaigns += campaigns.skipped;
      }
    } else if (category === "keywords") {
      const kind = seoSheetKind(sheet.name);
      if (kind === "queries") {
        const mapped = mapSeoQueryRows(sheet.rows);
        seoQueries.push(...mapped.rows);
        skipped.seo_keywords += mapped.skipped;
      } else if (kind === "chart") {
        const mapped = mapSeoDailyRows(sheet.rows);
        seoDaily.push(...mapped.rows);
      } else if (kind === "pages") {
        const mapped = mapSeoPageRows(sheet.rows);
        seoMetrics.push(...mapped.rows);
        skipped.seo_metrics += mapped.skipped;
      } else if (kind === "countries") {
        const mapped = mapSeoCountryRows(sheet.rows);
        seoMetrics.push(...mapped.rows);
        skipped.seo_metrics += mapped.skipped;
      } else if (kind === "devices") {
        const mapped = mapSeoDeviceRows(sheet.rows);
        seoMetrics.push(...mapped.rows);
        skipped.seo_metrics += mapped.skipped;
      } else if (kind === "appearance") {
        const mapped = mapSeoAppearanceRows(sheet.rows);
        seoMetrics.push(...mapped.rows);
        skipped.seo_metrics += mapped.skipped;
      } else if (kind === "filters") {
        const mapped = mapSeoFilterRows(sheet.rows);
        seoMetrics.push(...mapped.rows);
        skipped.seo_metrics += mapped.skipped;
      }
    } else if (category === "summary") {
      if (isExpenseSheet(sheet.name)) {
        const mapped = mapExpenseRows(sheet.rows);
        expenseRows.push(...mapped.rows);
        skipped.expenses += mapped.skipped;
      }
    } else if (category === "competitors") {
      const mapped = mapCompetitorRows(sheet.rows);
      competitorRows.push(...mapped.rows);
      skipped.competitors += mapped.skipped;
    } else if (category === "unknown" && rawCount > 0) {
      warnings.push(`Sheet "${sheet.name}" was stored in the workbook dataset only.`);
    }
  }

  // Store every workbook row, so all sheets are available in the portal.
  const { data: importRecord, error: importErr } = await admin
    .from("workbook_imports")
    .insert({
      file_name: options.fileName ?? "workbook",
      imported_by: options.importedBy ?? null,
      sheet_count: sheets.length,
      row_count: workbookRows.length,
      summary: {
        sheets: sheetSummary,
        categories: sheetSummary.reduce<Record<string, number>>((acc, s) => {
          acc[s.category] = (acc[s.category] ?? 0) + s.rows;
          return acc;
        }, {}),
      } as Json,
    })
    .select("id")
    .single();
  if (importErr) throw new Error(`workbook_imports: ${importErr.message}`);
  const importId = Number(importRecord.id);

  for (const part of chunk(workbookRows)) {
    const { error } = await admin
      .from("workbook_import_rows")
      .insert(part.map((row) => ({ ...row, import_id: importId })));
    if (error) throw new Error(`workbook_import_rows: ${error.message}`);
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
    web_pages: 0,
    leads: 0,
    seo_keywords: 0,
    seo_metrics: 0,
    expenses: 0,
    competitors: 0,
    business_profiles: 0,
    workbook_rows: workbookRows.length,
  };

  // Campaigns upsert on their unique code, so a re-import updates them.
  const uniqueCampaigns = new Map<string, (typeof campaignRows)[number]>();
  for (const row of campaignRows) uniqueCampaigns.set(row.code, row);
  const campaignUpserts = [...uniqueCampaigns.values()];
  for (const part of chunk(campaignUpserts)) {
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
      `${channelRows.length - validChannels.length} ad rows were not mapped: unknown campaign code or country.`,
    );
  }

  const validSocial = [];
  for (const row of socialRows) {
    let accountId = accountIdByPlatform.get(row.platform);
    if (!accountId) {
      const { data: created, error } = await admin
        .from("social_accounts")
        .insert({
          platform: row.platform,
          name: `${row.platform} (Excel import)`,
          handle: `@excel_${row.platform}`,
          followers: 0,
        })
        .select("id")
        .single();
      if (error) throw new Error(`social_accounts: ${error.message}`);
      accountId = Number(created.id);
      accountIdByPlatform.set(row.platform, accountId);
    }
    const country =
      row.country_code && countryCodes.has(row.country_code) ? row.country_code : null;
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

  const validWeb = webRows
    .filter((row) => countryCodes.has(row.country_code.toUpperCase()))
    .map((row) => ({ ...row, country_code: row.country_code.toUpperCase() }));
  await insertChunks(admin, "web_daily_metrics", validWeb);
  counts.web_daily_metrics = validWeb.length;

  if (webPageRows.length > 0) {
    const written = await upsertWebPages(
      webPageRows.map((row) => ({
        path: row.path,
        title: row.title,
        pageType: "Landing",
        pageviews: row.pageviews,
        uniqueViews: row.unique_views,
        avgTimeSec: row.avg_time_sec,
        bounceRate: 0,
        conversions: row.conversions,
      })),
    );
    counts.web_pages = written;
  }
  if (validWeb.length < webRows.length) {
    skipped.web_daily_metrics += webRows.length - validWeb.length;
    warnings.push(
      `${webRows.length - validWeb.length} web rows were not mapped: unknown country code.`,
    );
  }

  const validLeads = leadRows
    .filter((row) => countryCodes.has(row.country_code.toUpperCase()))
    .map((row) => ({ ...row, country_code: row.country_code.toUpperCase() }));
  await insertChunks(admin, "leads", validLeads);
  counts.leads = validLeads.length;
  if (validLeads.length < leadRows.length) {
    skipped.leads += leadRows.length - validLeads.length;
  }

  // LinkedIn competitors -> competitors + competitor_monthly.
  if (competitorRows.length > 0) {
    const { data: existingComps } = await admin.from("competitors").select("id, name");
    const idByName = new Map<string, number>();
    for (const c of existingComps ?? []) idByName.set(String(c.name).toLowerCase(), Number(c.id));
    const monthStart = new Date().toISOString().slice(0, 7) + "-01";
    const monthlyRows: {
      competitor_id: number;
      month: string;
      share_of_voice: number;
      est_ad_spend: number;
      social_followers: number;
      web_visits: number;
      price_index: number;
      new_products: number;
    }[] = [];
    for (const row of competitorRows) {
      let id = idByName.get(row.name.toLowerCase());
      if (!id) {
        const isSelf = row.name.toLowerCase() === "prakash pump";
        const { data: created, error } = await admin
          .from("competitors")
          .insert({
            name: row.name,
            is_self: isSelf,
            hq_country: "AE",
            website: "",
            market_share: 0,
            threat_level: "Medium",
            focus_segments: [],
            strengths: null,
            weaknesses: null,
          })
          .select("id")
          .single();
        if (error) throw new Error(`competitors: ${error.message}`);
        id = Number(created.id);
        idByName.set(row.name.toLowerCase(), id);
      }
      monthlyRows.push({
        competitor_id: id,
        month: monthStart,
        share_of_voice: 0,
        est_ad_spend: 0,
        social_followers: row.followers,
        web_visits: row.reactions,
        price_index: 100,
        new_products: row.posts,
      });
    }
    const competitorIds = [...new Set(monthlyRows.map((r) => r.competitor_id))];
    await admin
      .from("competitor_monthly")
      .delete()
      .in("competitor_id", competitorIds)
      .eq("month", monthStart);
    for (const part of chunk(monthlyRows)) {
      const { error } = await admin.from("competitor_monthly").insert(part);
      if (error) throw new Error(`competitor_monthly: ${error.message}`);
    }
    counts.competitors = competitorRows.length;
  }

  // Business profiles -> social_accounts + social_account_daily.
  if (businessProfileRows.length > 0) {
    const date = aggregateDate();
    let written = 0;
    for (const row of businessProfileRows) {
      const handle = `@bp_${row.name.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 24)}`;
      const accountId = await upsertSocialAccount({
        platform: "google_business_profile",
        name: row.name,
        handle,
        followers: 0,
        countryCode: "AE",
      });
      const impressions =
        row.profile_views + row.search_views + row.maps_views;
      const engagements = row.calls + row.directions + row.website_clicks;
      await admin
        .from("social_account_daily")
        .delete()
        .eq("account_id", accountId)
        .eq("date", date);
      await admin.from("social_account_daily").insert({
        account_id: accountId,
        date,
        followers: 0,
        new_followers: 0,
        impressions,
        engagements,
      });
      written += 1;
    }
    counts.business_profiles = written;
  }

  // SEO queries -> seo_keywords + history; SEO Chart -> seo_search_daily.
  const today = new Date().toISOString().slice(0, 10);
  if (seoQueries.length > 0) {
    await admin.from("seo_keyword_history").delete().eq("data_source", "excel");
    await admin.from("seo_keywords").delete().eq("data_source", "excel");
    for (const part of chunk(seoQueries)) {
      const { error } = await admin.from("seo_keywords").insert(
        part.map((row) => ({
          keyword: row.keyword,
          country_code: "AE",
          position: row.position,
          prev_position: row.position,
          search_volume: 0,
          difficulty: 0,
          clicks: row.clicks,
          impressions: row.impressions,
          url: row.url,
          search_engine: "google",
          device: "desktop",
          language: "en",
          data_source: "excel",
          checked_at: today,
        })),
      );
      if (error) throw new Error(`seo_keywords: ${error.message}`);
    }
    const { data: freshKeywords, error: keywordErr } = await admin
      .from("seo_keywords")
      .select("id, keyword")
      .eq("data_source", "excel");
    if (keywordErr) throw new Error(`seo_keywords: ${keywordErr.message}`);
    const keywordIds = new Map<string, number>();
    for (const k of freshKeywords ?? []) keywordIds.set(k.keyword, Number(k.id));
    const historyRows = seoQueries
      .map((row) => {
        const keywordId = keywordIds.get(row.keyword);
        if (!keywordId) return null;
        return {
          keyword_id: keywordId,
          country_code: "AE",
          search_engine: "google",
          device: "desktop",
          language: "en",
          position: row.position,
          prev_position: row.position,
          clicks: row.clicks,
          impressions: row.impressions,
          url: row.url,
          data_source: "excel",
          checked_at: today,
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
    for (const part of chunk(historyRows)) {
      const { error } = await admin.from("seo_keyword_history").insert(part);
      if (error) throw new Error(`seo_keyword_history: ${error.message}`);
    }
    counts.seo_keywords = seoQueries.length;
  }
  if (seoDaily.length > 0) {
    await admin.from("seo_search_daily").delete().eq("data_source", "excel");
    for (const part of chunk(seoDaily)) {
      const { error } = await admin.from("seo_search_daily").insert(
        part.map((row) => ({
          date: row.date,
          country_code: "AE",
          search_engine: "google",
          device: "all",
          clicks: row.clicks,
          impressions: row.impressions,
          position_sum: row.position * row.impressions,
          queries: 1,
          data_source: "excel",
        })),
      );
      if (error) throw new Error(`seo_search_daily: ${error.message}`);
    }
  }
  if (seoMetrics.length > 0) {
    // SEO Pages, Countries, Devices, Search appearance and Filters.
    await admin.from("seo_workbook_metrics").delete().eq("data_source", "excel");
    const unique = new Map<string, (typeof seoMetrics)[number]>();
    for (const row of seoMetrics) {
      const key = [row.dataset, row.dimension, row.label, row.value ?? ""].join("|");
      unique.set(key, row);
    }
    const metricRows = Array.from(unique.values()).map((row) => ({
      ...row,
      data_source: "excel",
      imported_at: new Date().toISOString(),
    }));
    for (const part of chunk(metricRows)) {
      const { error } = await admin.from("seo_workbook_metrics").insert(part);
      if (error) throw new Error(`seo_workbook_metrics: ${error.message}`);
    }
    counts.seo_metrics = metricRows.length;
  }

  if (expenseRows.length > 0) {
    // Expenses -> expenses (one row per expense line).
    await admin.from("expenses").delete().eq("data_source", "excel");
    const unique = new Map<string, (typeof expenseRows)[number]>();
    for (const row of expenseRows) {
      unique.set([row.expense, row.category, row.currency].join("|"), row);
    }
    const rowsToWrite = Array.from(unique.values()).map((row) => ({
      ...row,
      data_source: "excel",
      imported_at: new Date().toISOString(),
    }));
    for (const part of chunk(rowsToWrite)) {
      const { error } = await admin.from("expenses").insert(part);
      if (error) throw new Error(`expenses: ${error.message}`);
    }
    counts.expenses = rowsToWrite.length;
  }

  return { counts, skipped, warnings };
}
