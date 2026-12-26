// Server-only: writes mapped Excel rows into the shared tables in batches.
// Runs with the service-role client after the caller's upload right is checked
// in `excel-import.functions.ts`.
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Json } from "@/integrations/supabase/types";
import {
  campaignCodeForName,
  classifySheet,
  detectReportingEndDate,
  detectReportingYear,
  isCampaignMetricSheet,
  isSocialContentSheet,
  isUnknownDate,
  mapBusinessProfileRows,
  mapCampaignRows,
  mapChannelRows,
  mapCompetitorRows,
  mapExpenseMonthlyRows,
  mapExpenseRows,
  mapLeadRows,
  mapLinkedInMonthlyRows,
  mapMonthlyMasterRows,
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
  mapWorkbookMetricRows,
  inferCsvSheetName,
  isMonthlyMasterSheet,
  isExpenseSheet,
  normalizeWorkbookRow,
  seoSheetKind,
  workbookMeta,
  type ImportCounts,
  type ImportResult,
  type ImportSummaryRow,
  type MonthlyMasterImport,
  type RawSheet,
  type WorkbookMetricImport,
} from "@/lib/excel-import";
import { upsertWebPages } from "@/lib/connectors/write.server";

import { createHash } from "node:crypto";

type Client = SupabaseClient<Database>;
const BATCH = 500;

function computeChecksum(
  provided: string | undefined,
  sheets: RawSheet[],
): string {
  if (provided && /^[a-f0-9]{64}$/i.test(provided)) {
    return provided.toLowerCase();
  }
  // Fallback: deterministic hash of the parsed sheet content.
  const canonical = JSON.stringify(
    sheets.map((s) => ({
      name: s.name,
      rows: s.rows,
    })),
  );
  return createHash("sha256").update(canonical).digest("hex");
}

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
  options: {
    fileName?: string | undefined;
    importedBy?: string | undefined;
    fileChecksum?: string | undefined;
    fileSize?: number | undefined;
  } = {},
): Promise<ImportResult> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const admin = supabaseAdmin as Client;

  const checksum = computeChecksum(options.fileChecksum, sheets);

  // Acquire a per-checksum advisory lock to serialise concurrent uploads.
  try {
    await (admin as any).rpc("try_acquire_workbook_import_lock", { _checksum: checksum });
  } catch {
    // Lock helper may not be deployed yet; continue without it.
  }

  // Check for an already-completed import of this exact workbook.
  const { data: existingCompleted } = await (admin as any)
    .from("workbook_imports")
    .select(
      "id, file_name, imported_at, status, row_count, inserted_count, updated_count, unchanged_count, duplicates_prevented",
    )
    .eq("file_checksum", checksum)
    .in("status", ["completed", "completed_with_warnings"])
    .order("imported_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existingCompleted) {
    // Release lock.
    try {
      await (admin as any).rpc("release_workbook_import_lock", { _checksum: checksum });
    } catch {
      /* ignore */
    }
    const emptyCounts: ImportCounts = {
      campaigns: 0,
      channel_daily_metrics: 0,
      social_posts: 0,
      web_daily_metrics: 0,
      web_pages: 0,
      leads: 0,
      seo_keywords: 0,
      seo_metrics: 0,
      expenses: 0,
      expense_monthly: 0,
      insights: 0,
      competitors: 0,
      business_profiles: 0,
      workbook_rows: 0,
      monthly_master_metrics: 0,
      workbook_metric_rows: 0,
    };
    return {
      counts: emptyCounts,
      skipped: emptyCounts,
      warnings: [],
      summary: [],
      totals: {
        imported: 0,
        updated: 0,
        skipped: 0,
        facebookFollowers: 0,
        instagramFollowers: 0,
        totalFollowerGrowth: 0,
        aedSpendIngested: 0,
      },
      reportingYear: null,
      alreadyImported: true,
      fileChecksum: checksum,
      duplicateInfo: {
        fileName: String(existingCompleted.file_name ?? options.fileName ?? "workbook"),
        importedAt: String(existingCompleted.imported_at),
        status: String(existingCompleted.status),
        rowCount: Number(existingCompleted.row_count ?? 0),
        inserted: Number(existingCompleted.inserted_count ?? 0),
        updated: Number(existingCompleted.updated_count ?? 0),
        unchanged: Number(existingCompleted.unchanged_count ?? 0),
        duplicatesPrevented: Number(existingCompleted.duplicates_prevented ?? 0),
      },
    };
  }

  // Map every sheet once with the same rules the browser inspector used.
  const reportingYear = detectReportingYear(sheets);
  const reportingEndDate = detectReportingEndDate(sheets, reportingYear);
  const campaignRows = [];
  const channelRows = [];
  const socialRows = [];
  const socialMonthlyRows: ReturnType<typeof mapLinkedInMonthlyRows>["rows"] = [];
  const webRows = [];
  const webPageRows: ReturnType<typeof mapWebPageRows>["rows"] = [];
  const leadRows = [];
  const competitorRows: ReturnType<typeof mapCompetitorRows>["rows"] = [];
  const businessProfileRows: ReturnType<typeof mapBusinessProfileRows>["rows"] = [];
  const seoQueries = [];
  const seoDaily = [];
  const seoMetrics: ReturnType<typeof mapSeoPageRows>["rows"] = [];
  const expenseRows: ReturnType<typeof mapExpenseRows>["rows"] = [];
  const expenseMonthlyRows: ReturnType<typeof mapExpenseMonthlyRows>["rows"] = [];
  const monthlyMasterRows: MonthlyMasterImport[] = [];
  const workbookMetricRows: WorkbookMetricImport[] = [];
  const sheetSkipReasons = new Map<string, string[]>();
  const addSkipReason = (sheet: string, reason: string) => {
    const list = sheetSkipReasons.get(sheet) ?? [];
    list.push(reason);
    sheetSkipReasons.set(sheet, list);
  };
  let monthlyMasterSkipped = 0;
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
    expense_monthly: 0,
    insights: 0,
    competitors: 0,
    business_profiles: 0,
    workbook_rows: 0,
    monthly_master_metrics: 0,
    workbook_metric_rows: 0,
  };
  const warnings: string[] = [];
  const sheetSummary: { sheet: string; category: string; rows: number; provider: string }[] = [];

  for (const sheet of sheets) {
    let sheetName = sheet.name;
    let category = classifySheet(sheetName);
    // A single-sheet CSV often has a generic sheet name; infer it from headers.
    if (category === "unknown") {
      const inferred = inferCsvSheetName(sheet.rows);
      if (inferred) {
        sheetName = inferred;
        category = classifySheet(sheetName);
      }
    }
    const meta = workbookMeta(sheetName);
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

    // Every sheet keeps a structured row with all dimensions and metrics.
    const wm = mapWorkbookMetricRows(sheetName, sheet.rows, { reportingYear });
    workbookMetricRows.push(...wm.rows);
    for (const reason of wm.skippedReasons ?? []) addSkipReason(sheet.name, reason);

    if (category === "campaigns") {
      // Dimension sheets (ad types, asset groups, gender, age, objectives) are
      // kept in workbook_metric_rows only; they are not forced into campaigns.
      if (isCampaignMetricSheet(sheetName)) {
        const campaigns = mapCampaignRows(sheet.rows, sheetName, reportingYear ?? 2026);
        const channels = mapChannelRows(sheet.rows, sheetName, reportingYear ?? 2026);
        campaignRows.push(...campaigns.rows);
        channelRows.push(...channels.rows);
        skipped.campaigns += campaigns.skipped;
        skipped.channel_daily_metrics += channels.skipped;
      }
    } else if (category === "social") {
      if (isSocialContentSheet(sheetName)) {
        const mapped = mapSocialRows(sheet.rows, sheetName, reportingYear ?? 2026);
        socialRows.push(...mapped.rows);
        skipped.social_posts += mapped.skipped;
      }
      if (/^linkedin monthly$/i.test(sheetName.trim())) {
        const monthly = mapLinkedInMonthlyRows(sheet.rows, reportingYear ?? 2026);
        socialMonthlyRows.push(...monthly.rows);
        skipped.social_posts += monthly.skipped;
      }
    } else if (category === "web") {
      const mapped = mapWebRows(sheet.rows, sheetName, reportingYear ?? 2026);
      webRows.push(...mapped.rows);
      skipped.web_daily_metrics += mapped.skipped;
      if (/landing|pages/i.test(sheetName)) {
        const pages = mapWebPageRows(sheet.rows);
        webPageRows.push(...pages.rows);
        skipped.web_pages += pages.skipped;
      }
    } else if (category === "leads") {
      if (/business\s*profile/i.test(sheetName)) {
        const profiles = mapBusinessProfileRows(sheet.rows);
        businessProfileRows.push(...profiles.rows);
        skipped.business_profiles += profiles.skipped;
      }
      if (/whatsapp\s*campaign/i.test(sheetName)) {
        // Delivery metrics stay in workbook_metric_rows; they are not CRM leads.
        addSkipReason(sheet.name, "WhatsApp delivery metrics stored as campaign metrics, not CRM leads");
      } else if (!/business\s*profile/i.test(sheetName)) {
        const mapped = mapLeadRows(sheet.rows);
        leadRows.push(...mapped.rows);
        skipped.leads += mapped.skipped;
      }
    } else if (category === "keywords") {
      const kind = seoSheetKind(sheetName);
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
      if (isExpenseSheet(sheetName)) {
        const mapped = mapExpenseRows(sheet.rows);
        expenseRows.push(...mapped.rows);
        skipped.expenses += mapped.skipped;
      }
      if (isMonthlyMasterSheet(sheetName)) {
        const mapped = mapMonthlyMasterRows(sheet.rows, { reportingYear });
        monthlyMasterRows.push(...mapped.rows);
        monthlyMasterSkipped = mapped.skipped;
        skipped.monthly_master_metrics += mapped.skipped;
        for (const reason of mapped.skippedReasons ?? []) addSkipReason(sheet.name, reason);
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
  const { data: importRecord, error: importErr } = await (admin as any)
    .from("workbook_imports")
    .insert({
      file_name: options.fileName ?? "workbook",
      imported_by: options.importedBy ?? null,
      sheet_count: sheets.length,
      row_count: workbookRows.length,
      file_checksum: checksum,
      file_size_bytes: options.fileSize ?? null,
      status: "processing",
      started_at: new Date().toISOString(),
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
    expense_monthly: 0,
    insights: 0,
    competitors: 0,
    business_profiles: 0,
    workbook_rows: workbookRows.length,
    monthly_master_metrics: 0,
    workbook_metric_rows: 0,
  };
  const summaryRows: ImportSummaryRow[] = [];
  const metricBySheet = new Map<string, WorkbookMetricImport[]>();
  for (const row of workbookMetricRows) {
    const list = metricBySheet.get(row.sheet_name) ?? [];
    list.push(row);
    metricBySheet.set(row.sheet_name, list);
  }
  for (const [sheetName, rows] of metricBySheet) {
    const existingRes = await admin
      .from("workbook_metric_rows")
      .select("row_key")
      .eq("sheet_name", sheetName)
      .eq("data_source", "excel");
    const existingKeys = new Set((existingRes.data ?? []).map((r) => String(r.row_key ?? "")));
    let imported = 0;
    let updated = 0;
    const rowsToWrite = rows.map((row) => {
      if (existingKeys.has(row.row_key)) updated += 1;
      else imported += 1;
      return {
        sheet_name: row.sheet_name,
        module: row.module,
        period_month: row.period_month,
        reporting_year: row.reporting_year,
        row_key: row.row_key,
        dimensions: row.dimensions as Json,
        metrics: row.metrics as Json,
        source_row: row.source_row as Json,
        data_source: "excel",
        import_id: importId,
        imported_at: new Date().toISOString(),
      };
    });
    for (const part of chunk(rowsToWrite)) {
      const { error } = await admin
        .from("workbook_metric_rows")
        .upsert(part, { onConflict: "sheet_name,row_key,data_source" });
      if (error) throw new Error(`workbook_metric_rows: ${error.message}`);
    }
    counts.workbook_metric_rows += rowsToWrite.length;
    const reasons = sheetSkipReasons.get(sheetName) ?? [];
    summaryRows.push({
      sheet: sheetName,
      imported,
      updated,
      skipped: reasons.length,
      reason: reasons.length
        ? [...new Set(reasons)].join("; ").slice(0, 500)
        : rowsToWrite.length
          ? "All rows imported"
          : "No data rows",
    });
  }

  // Monthly master: all 27 fields, idempotent upsert on (reporting_year, month_number, data_source).
  if (monthlyMasterRows.length > 0) {
    const unique = new Map<string, MonthlyMasterImport>();
    for (const row of monthlyMasterRows) {
      unique.set(`${row.reporting_year ?? 0}-${row.month_number}`, row);
    }
    // Idempotent: replace own Excel rows only (preserves API/manual rows).
    await admin.from("monthly_master_metrics").delete().eq("data_source", "excel");
    const rowsToWrite = [...unique.values()].map((row) => ({
      ...row,
      data_source: "excel",
      imported_at: new Date().toISOString(),
    }));
    for (const part of chunk(rowsToWrite)) {
      const { error } = await admin.from("monthly_master_metrics").insert(part);
      if (error) throw new Error(`monthly_master_metrics: ${error.message}`);
    }
    counts.monthly_master_metrics = rowsToWrite.length;
    // Mirror spend figures into expense_monthly for month/quarter views.
    for (const row of rowsToWrite) {
      if (!row.month) continue;
      expenseMonthlyRows.push({
        month: row.month,
        google_ads_aed: row.google_spend_aed,
        meta_ads_aed: row.meta_spend_aed,
        boost_aed: row.boost_aed,
        paid_spend_aed:
          row.paid_spend_aed ||
          Math.round((row.google_spend_aed + row.meta_spend_aed + row.boost_aed) * 100) / 100,
        total_publications: row.total_publications,
      });
    }
  }
  for (const s of sheetSummary) {
    if (!metricBySheet.has(s.sheet)) {
      summaryRows.push({
        sheet: s.sheet,
        imported: 0,
        updated: 0,
        skipped: sheetSkipReasons.get(s.sheet)?.length ?? 0,
        reason: (sheetSkipReasons.get(s.sheet) ?? []).join("; ").slice(0, 500) || "No data rows",
      });
    }
  }
  summaryRows.sort(
    (a, b) => sheetSummary.findIndex((s) => s.sheet === a.sheet) - sheetSummary.findIndex((s) => s.sheet === b.sheet),
  );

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
    if (isUnknownDate(row.date)) {
      skipped.channel_daily_metrics += 1;
      warnings.push(
        `${row.platform} aggregate row for ${row.campaign_code} has no report date; kept in workbook metrics only.`,
      );
      continue;
    }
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
      data_source: "excel",
    });
  }
  await admin.from("channel_daily_metrics").delete().eq("data_source", "excel");
  await insertChunks(admin, "channel_daily_metrics", validChannels);
  counts.channel_daily_metrics = validChannels.length;
  if (validChannels.length < channelRows.length) {
    warnings.push(
      `${channelRows.length - validChannels.length} ad rows were not mapped: unknown campaign code or country.`,
    );
  }

  const ensureSocialAccount = async (platform: string): Promise<number> => {
    let accountId = accountIdByPlatform.get(platform);
    if (accountId) return accountId;
    const { data: created, error } = await admin
      .from("social_accounts")
      .insert({
        platform,
        name: `${platform} (Excel import)`,
        handle: `@excel_${platform}`,
        followers: 0,
      })
      .select("id")
      .single();
    if (error) throw new Error(`social_accounts: ${error.message}`);
    accountId = Number(created.id);
    accountIdByPlatform.set(platform, accountId);
    return accountId;
  };
  const selfFollowers =
    competitorRows.find((r) => /prakash\s*pump/i.test(r.name))?.followers ?? 0;

  let facebookFollowersImported = 0;
  let instagramFollowersImported = 0;
  const validSocial = [];
  for (const row of socialRows) {
    if (isUnknownDate(row.published_at)) {
      skipped.social_posts += 1;
      warnings.push(`${row.platform} post "${row.content.slice(0, 60)}" has no publish date; kept in workbook metrics only.`);
      continue;
    }
    const accountId = await ensureSocialAccount(row.platform);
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
      saves: row.saves,
      story_views: row.story_views,
      clicks: row.clicks,
      video_views: row.video_views,
      data_source: "excel",
    });
  }
  await admin.from("social_posts").delete().eq("data_source", "excel");
  await insertChunks(admin, "social_posts", validSocial);
  counts.social_posts = validSocial.length;

  // Roll posts up into social_account_daily so the Social screens show data.
  type DailyAgg = {
    account_id: number;
    platform: string;
    date: string;
    followers: number;
    new_followers: number;
    impressions: number;
    reach: number;
    engagements: number;
    likes: number;
    comments: number;
    shares: number;
    saves: number;
    story_views: number;
    video_views: number;
    clicks: number;
  };
  const dailyMap = new Map<string, DailyAgg>();
  const addDaily = (
    accountId: number,
    platform: string,
    date: string,
    patch: Partial<Omit<DailyAgg, "account_id" | "platform" | "date" | "followers">>,
  ) => {
    const key = `${accountId}|${date}`;
    const row = dailyMap.get(key) ?? {
      account_id: accountId,
      platform,
      date,
      followers: platform === "linkedin" ? selfFollowers : 0,
      new_followers: 0,
      impressions: 0,
      reach: 0,
      engagements: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      saves: 0,
      story_views: 0,
      video_views: 0,
      clicks: 0,
    };
    row.new_followers += patch.new_followers ?? 0;
    row.impressions += patch.impressions ?? 0;
    row.reach += patch.reach ?? 0;
    row.engagements += patch.engagements ?? 0;
    row.likes += patch.likes ?? 0;
    row.comments += patch.comments ?? 0;
    row.shares += patch.shares ?? 0;
    row.saves += patch.saves ?? 0;
    row.story_views += patch.story_views ?? 0;
    row.video_views += patch.video_views ?? 0;
    row.clicks += patch.clicks ?? 0;
    dailyMap.set(key, row);
  };
  for (const row of validSocial) {
    addDaily(row.account_id, row.platform, row.published_at.slice(0, 10), {
      impressions: row.impressions,
      reach: row.reach,
      engagements: row.engagements,
      likes: row.likes,
      comments: row.comments,
      shares: row.shares,
      saves: row.saves,
      story_views: row.story_views,
      video_views: row.video_views,
      clicks: row.clicks,
    });
  }
  if (socialMonthlyRows.length > 0) {
    const linkedinAccount = await ensureSocialAccount("linkedin");
    if (selfFollowers > 0) {
      await admin
        .from("social_accounts")
        .update({ followers: selfFollowers })
        .eq("id", linkedinAccount);
    }
    for (const row of socialMonthlyRows) {
      addDaily(linkedinAccount, row.platform, row.date, {
        impressions: row.impressions,
        clicks: row.clicks,
        engagements: row.clicks,
        new_followers: row.new_followers,
      });
    }
  }
  // Monthly master follower growth -> social_account_daily.new_followers.
  // Only real month rows are used; the YTD total row was skipped above.
  if (monthlyMasterRows.length > 0) {
    const fbAccount = await ensureSocialAccount("facebook");
    const igAccount = await ensureSocialAccount("instagram");
    for (const row of monthlyMasterRows) {
      if (row.fb_follows > 0) {
        if (row.month) {
          addDaily(fbAccount, "facebook", row.month, { new_followers: row.fb_follows });
          facebookFollowersImported += row.fb_follows;
        } else {
          warnings.push(`Facebook followers for ${row.month_name} were not dated because no reporting year could be established.`);
        }
      }
      if (row.ig_follows > 0) {
        if (row.month) {
          addDaily(igAccount, "instagram", row.month, { new_followers: row.ig_follows });
          instagramFollowersImported += row.ig_follows;
        } else {
          warnings.push(`Instagram followers for ${row.month_name} were not dated because no reporting year could be established.`);
        }
      }
    }
  }

  const dailyRows = Array.from(dailyMap.values()).map(({ platform: _platform, ...row }) => ({
    ...row,
    data_source: "excel",
  }));
  if (dailyRows.length > 0) {
    await admin.from("social_account_daily").delete().eq("data_source", "excel");
    for (const part of chunk(dailyRows)) {
      const { error } = await admin
        .from("social_account_daily")
        .upsert(part, { onConflict: "account_id,date,data_source" });
      if (error) throw new Error(`social_account_daily: ${error.message}`);
    }
  }

  const validWeb = webRows
    .filter((row) => !isUnknownDate(row.date) && countryCodes.has(row.country_code.toUpperCase()))
    .map((row) => ({
      ...row,
      country_code: row.country_code.toUpperCase(),
      data_source: "excel",
    }));
  await admin.from("web_daily_metrics").delete().eq("data_source", "excel");
  await insertChunks(admin, "web_daily_metrics", validWeb);
  counts.web_daily_metrics = validWeb.length;

  if (webPageRows.length > 0) {
    // GA4 has one row per landing page and date; aggregate by path first so
    // each page is one row and the lookup request stays small.
    const byPath = new Map<
      string,
      {
        path: string;
        title: string;
        pageType: string;
        pageviews: number;
        uniqueViews: number;
        avgTimeSec: number;
        bounceRate: number;
        conversions: number;
      }
    >();
    for (const row of webPageRows) {
      const path = row.path.replace(/\u0000/g, "").slice(0, 300).trim();
      if (!path) continue;
      const current = byPath.get(path);
      if (current) {
        current.pageviews += row.pageviews;
        current.uniqueViews += row.unique_views;
        current.conversions += row.conversions;
        current.avgTimeSec = Math.round((current.avgTimeSec + row.avg_time_sec) / 2);
      } else {
        byPath.set(path, {
          path,
          title: (row.title || path).slice(0, 200),
          pageType: "Landing",
          pageviews: row.pageviews,
          uniqueViews: row.unique_views,
          avgTimeSec: row.avg_time_sec,
          bounceRate: 0,
          conversions: row.conversions,
        });
      }
    }
    const written = await upsertWebPages(Array.from(byPath.values()));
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
    .map((row) => ({
      ...row,
      country_code: row.country_code.toUpperCase(),
      data_source: "excel",
    }));
  await admin.from("leads").delete().eq("data_source", "excel");
  await insertChunks(admin, "leads", validLeads);
  counts.leads = validLeads.length;
  if (validLeads.length < leadRows.length) {
    skipped.leads += leadRows.length - validLeads.length;
  }

  // LinkedIn competitors -> competitors + competitor_monthly. Reactions and
  // post counts are kept in workbook_metric_rows, not forced into web_visits or
  // new_products. The month comes from the workbook period, never today.
  if (competitorRows.length > 0) {
    const { data: existingComps } = await admin.from("competitors").select("id, name");
    const idByName = new Map<string, number>();
    for (const c of existingComps ?? []) idByName.set(String(c.name).toLowerCase(), Number(c.id));
    const latestMonthly = monthlyMasterRows
      .map((r) => r.month)
      .filter((m): m is string => Boolean(m))
      .sort()
      .at(-1);
    const monthStart =
      latestMonthly ??
      (reportingEndDate ? `${reportingEndDate.slice(0, 7)}-01` : null) ??
      (reportingYear ? `${reportingYear}-01-01` : "1970-01-01");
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
        web_visits: 0,
        price_index: 100,
        new_products: 0,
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

  // Business profiles have no date in the workbook. Their metrics are kept in
  // workbook_metric_rows (module social); no fabricated daily row is written.
  if (businessProfileRows.length > 0) {
    counts.business_profiles = businessProfileRows.length;
  }

  // SEO queries -> seo_keywords + history; SEO Chart -> seo_search_daily.
  // Use the workbook reporting end date when available; never today's date.
  const reportingDate = reportingEndDate ?? (reportingYear ? `${reportingYear}-01-01` : null);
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
          ...(reportingDate ? { checked_at: reportingDate } : {}),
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
          ...(reportingDate ? { checked_at: reportingDate } : {}),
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

  if (expenseMonthlyRows.length > 0) {
    // Monthly master -> expense_monthly for month and quarter views.
    await admin.from("expense_monthly").delete().eq("data_source", "excel");
    const unique = new Map<string, (typeof expenseMonthlyRows)[number]>();
    for (const row of expenseMonthlyRows) unique.set(row.month, row);
    const rowsToWrite = Array.from(unique.values()).map((row) => ({
      ...row,
      data_source: "excel",
      imported_at: new Date().toISOString(),
    }));
    for (const part of chunk(rowsToWrite)) {
      const { error } = await admin.from("expense_monthly").insert(part);
      if (error) throw new Error(`expense_monthly: ${error.message}`);
    }
    counts.expense_monthly = rowsToWrite.length;
  }

  // Turn the imported figures into AI insight cards, so the AI screen is not
  // empty after a workbook import. API-generated insights are left alone.
  const insightRows: {
    module: string;
    insight_type: string;
    severity: string;
    title: string;
    summary: string;
    recommendation: string;
    impact_estimate: string | null;
    confidence: number;
    status: string;
    data_source: string;
  }[] = [];
  const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (validChannels.length > 0) {
    const spend = validChannels.reduce((s, r) => s + Number(r.spend || 0), 0);
    const codeById = new Map<number, string>();
    for (const [code, id] of campaignIdByCode) codeById.set(id, code);
    const byCampaign = new Map<string, number>();
    for (const row of validChannels) {
      const code = codeById.get(row.campaign_id);
      const label = campaignRows.find((c) => c.code === code)?.name ?? "Campaign";
      byCampaign.set(label, (byCampaign.get(label) ?? 0) + Number(row.spend || 0));
    }
    const top = [...byCampaign.entries()].sort((a, b) => b[1] - a[1])[0];
    if (spend > 0) {
      insightRows.push({
        module: "Paid Media",
        insight_type: "Spend summary",
        severity: "Medium",
        title: `Paid media spend is AED ${fmt(spend)}`,
        summary: top
          ? `${top[0]} is the top spending campaign with AED ${fmt(top[1])} from the imported workbook.`
          : `The imported workbook has AED ${fmt(spend)} in paid media spend.`,
        recommendation:
          "Review the top spending campaigns and shift budget to campaigns with the lowest cost per lead.",
        impact_estimate: `AED ${fmt(spend)} tracked spend`,
        confidence: 0.9,
        status: "New",
        data_source: "excel",
      });
    }
  }
  if (seoQueries.length > 0) {
    const clicks = seoQueries.reduce((s, r) => s + r.clicks, 0);
    const impressions = seoQueries.reduce((s, r) => s + r.impressions, 0);
    const top = [...seoQueries].sort((a, b) => b.clicks - a.clicks)[0];
    insightRows.push({
      module: "SEO",
      insight_type: "Search opportunity",
      severity: "Info",
      title: `Top query: ${top?.keyword ?? "Search Console"}`,
      summary: `The first ${seoQueries.length} queries bring ${fmt(clicks)} clicks from ${fmt(impressions)} impressions.`,
      recommendation: `Protect the ranking for "${top?.keyword ?? "your top query"}" and add related product pages for queries with high impressions and low clicks.`,
      impact_estimate: `${fmt(impressions)} impressions`,
      confidence: 0.85,
      status: "New",
      data_source: "excel",
    });
  }
  if (validSocial.length > 0) {
    const impressions = validSocial.reduce((s, r) => s + r.impressions, 0);
    const engagements = validSocial.reduce((s, r) => s + r.engagements, 0);
    const byPlatform = new Map<string, number>();
    for (const row of validSocial)
      byPlatform.set(row.platform, (byPlatform.get(row.platform) ?? 0) + row.impressions);
    const top = [...byPlatform.entries()].sort((a, b) => b[1] - a[1])[0];
    insightRows.push({
      module: "Social",
      insight_type: "Engagement summary",
      severity: "Info",
      title: `${top?.[0] ?? "Social"} leads social reach`,
      summary: `${validSocial.length} posts produced ${fmt(impressions)} impressions and ${fmt(engagements)} engagements.`,
      recommendation:
        "Repeat the formats with the highest engagement rate and post them in the best performing market.",
      impact_estimate: `${fmt(engagements)} engagements`,
      confidence: 0.82,
      status: "New",
      data_source: "excel",
    });
  }
  if (validWeb.length > 0) {
    const sessions = validWeb.reduce((s, r) => s + (r.sessions ?? 0), 0);
    const bySource = new Map<string, number>();
    for (const row of validWeb)
      bySource.set(row.source, (bySource.get(row.source) ?? 0) + (row.sessions ?? 0));
    const top = [...bySource.entries()].sort((a, b) => b[1] - a[1])[0];
    if (sessions > 0) {
      insightRows.push({
        module: "Web",
        insight_type: "Traffic summary",
        severity: "Info",
        title: `Top traffic source: ${top?.[0] ?? "Website"}`,
        summary: `The website recorded ${fmt(sessions)} sessions in the imported workbook. ${top?.[0] ?? "The top source"} leads with ${fmt(top?.[1] ?? 0)} sessions.`,
        recommendation:
          "Increase work on the leading traffic source and improve landing pages that convert visitors into leads.",
        impact_estimate: `${fmt(sessions)} sessions`,
        confidence: 0.88,
        status: "New",
        data_source: "excel",
      });
    }
  }
  if (expenseRows.length > 0) {
    const total = expenseRows.reduce((s, r) => s + Number(r.total_aed ?? 0), 0);
    const byCategory = new Map<string, number>();
    for (const row of expenseRows) {
      byCategory.set(
        row.category,
        (byCategory.get(row.category) ?? 0) + Number(row.total_aed ?? 0),
      );
    }
    const top = [...byCategory.entries()].sort((a, b) => b[1] - a[1])[0];
    if (total > 0) {
      insightRows.push({
        module: "Expenses",
        insight_type: "Cost summary",
        severity: "High",
        title: `${top?.[0] ?? "Top category"} is the largest expense`,
        summary: `Recorded expenses total AED ${fmt(total)}. ${top?.[0] ?? "The top category"} accounts for AED ${fmt(top?.[1] ?? 0)}.`,
        recommendation:
          "Check the highest expense line and compare it with the leads and revenue it produced.",
        impact_estimate: `AED ${fmt(total)} recorded`,
        confidence: 0.92,
        status: "New",
        data_source: "excel",
      });
    }
  }
  if (validLeads.length > 0) {
    insightRows.push({
      module: "CRM",
      insight_type: "Lead summary",
      severity: "Info",
      title: `${validLeads.length} CRM records are ready`,
      summary: `The workbook added ${validLeads.length} lead or WhatsApp campaign records to the CRM.`,
      recommendation:
        "Assign owners to the new records and follow up on the campaigns with the highest seen count.",
      impact_estimate: `${validLeads.length} records`,
      confidence: 0.8,
      status: "New",
      data_source: "excel",
    });
  }
  await admin.from("ai_insights").delete().eq("data_source", "excel");
  for (const part of chunk(insightRows)) {
    const { error } = await admin.from("ai_insights").insert(part);
    if (error) throw new Error(`ai_insights: ${error.message}`);
  }
  counts.insights = insightRows.length;

  const totalImported = summaryRows.reduce((s, r) => s + r.imported, 0);
  const totalUpdated = summaryRows.reduce((s, r) => s + r.updated, 0);
  const totalSkipped = summaryRows.reduce((s, r) => s + r.skipped, 0);
  const duplicatesPrevented = 0;
  const aedSpendIngested = monthlyMasterRows.reduce(
    (s, r) =>
      s +
      (r.google_spend_aed + r.meta_spend_aed + r.boost_aed),
    0,
  );

  // Finalise import history record.
  try {
    await (admin as any)
      .from("workbook_imports")
      .update({
        status: warnings.length > 0 ? "completed_with_warnings" : "completed",
        completed_at: new Date().toISOString(),
        inserted_count: totalImported,
        updated_count: totalUpdated,
        unchanged_count: 0,
        skipped_count: totalSkipped,
        duplicates_prevented: duplicatesPrevented,
        error_details: warnings.length > 0 ? warnings.join("; ").slice(0, 2000) : null,
      })
      .eq("id", importId);
  } catch {
    /* ignore */
  }
  try {
    await (admin as any).rpc("release_workbook_import_lock", { _checksum: checksum });
  } catch {
    /* ignore */
  }

  return {
    counts,
    skipped,
    warnings,
    summary: summaryRows,
    totals: {
      imported: totalImported,
      updated: totalUpdated,
      skipped: totalSkipped,
      facebookFollowers: facebookFollowersImported,
      instagramFollowers: instagramFollowersImported,
      totalFollowerGrowth: facebookFollowersImported + instagramFollowersImported,
      aedSpendIngested: Math.round(aedSpendIngested * 100) / 100,
    },
    reportingYear,
    fileChecksum: checksum,
    importId,
  };
}
